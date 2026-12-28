import { newId, type CalendarData, type CalendarEvent, type Mode } from './data'
import {
  changes,
  connect,
  disconnect,
  forward,
  integrate,
  keepPicked,
  keepUnsent,
  removeMode,
  renew,
  upload,
  withhold,
  type Moved,
  type Remote,
  type State,
} from './merge'
import {
  connectSelection,
  integrateSelection,
  selectionChanges,
  uploadSelection,
} from './selections'
import {
  ServerError,
  createCalendar,
  createSelection,
  deleteCalendar,
  exclusively,
  joinLink,
  listCalendars,
  listenToAccount,
  listenToLink,
  syncCalendar,
  syncLink,
  syncSelection,
  type Account,
  type Listed,
} from './server'

export type Status = { state: 'ok' | 'busy' | 'offline' } | { state: 'problem'; message: string }

/** Stands for the account as a whole where statuses are kept by id. */
export const ACCOUNT = 'account'
/** Has a status only when the server cannot keep selections. Everything else goes on. */
export const SELECTIONS = 'selections'
/** The same for events in several modes. */
export const SEVERAL = 'several'

export interface Host {
  get: () => CalendarData
  change: (change: (data: CalendarData) => CalendarData) => void
  onStatus: (id: string, status: Status | null) => void
  /** Events that were edited here after somebody had deleted them. */
  onLost: (events: CalendarEvent[]) => void
  /** Events that have another id now, because another device moved them. */
  onMoved: (moved: Map<string, string>) => void
  onNotice: (text: string) => void
  /** About to bring this device's modes together with those of the account. */
  onConnect: () => void
  /** Modes that have another id now. */
  onRenamed: (renamed: Map<string, string>) => void
}

const BATCH = 500
const OUTDATED = 'The server has to be updated before events that belong to other modes are shared and synced here'
const POLL = 60_000
const BUSY_AFTER = 700
/** When to look again for an event that was moved but has not arrived where it is now. */
const LOOK_AGAIN = 1000

interface Worker {
  request: (delay?: number) => void
  stop: () => void
}

/**
 * Keeps modes in step with the server: our own if `account` is signed in, and those that
 * came with a link. Without either, it does nothing at all.
 */
export function startSync(host: Host, account: Account | null) {
  const workers = new Map<string, Worker>()
  /** Unknown until the server has told. */
  let hasSelections: boolean | undefined
  const isOwn = (mode: Mode) => !!account && mode.sync?.account === account.id
  const find = (id: string): Mode | undefined => host.get().modes.find((m) => m.sync?.id === id)
  const unsent = (id: string) => {
    const mode = find(id)
    return !!mode && (!!mode.sync!.sending || changes(host.get(), mode).length > 0)
  }

  // ---- One mode ----

  /** Changes a mode if it is still the way it was when we looked. */
  function ifUnchanged(id: string, seen: Mode, change: (data: CalendarData, mode: Mode) => CalendarData) {
    host.change((data) => {
      const mode = data.modes.find((m) => m.sync?.id === id)
      const same =
        mode?.sync?.base.rev === seen.sync!.base.rev && mode.sync.sending?.op === seen.sync!.sending?.op
      return mode && same ? change(data, mode) : data
    })
  }

  /** Events that were moved have to arrive in their new calendar before they can leave the old one. */
  function awaitMoved(id: string, missing: Map<string, string>) {
    for (const calendar of new Set(missing.values())) (workers.get(calendar) ?? workers.get(ACCOUNT))?.request()
    workers.get(id)?.request(LOOK_AGAIN)
  }

  /** The mode is gone on the server. What is in others too is there by now, see `moved`. */
  function lose(id: string, moved?: Moved) {
    let text = ''
    let next: ReturnType<typeof forward> | undefined
    host.change((data) => {
      const known = data.modes.find((m) => m.sync?.id === id)
      if (!known) return data
      next = forward(data, known, [], { moved })
      data = next.data
      if (next.missing.size) return data
      const mode = data.modes.find((m) => m.id === known.id)!
      if (!mode.sync!.link) data = keepPicked(data, mode)
      const rescued = keepUnsent(data, mode)
      text = mode.sync!.link
        ? `${mode.name} is no longer shared with you`
        : `${mode.name} was deleted on another device`
      if (rescued.kept) text += '. Your unsent changes were kept.'
      return removeMode(rescued.data, mode.id)
    })
    if (next?.moved.size) host.onMoved(next.moved)
    if (next?.missing.size) awaitMoved(id, next.missing)
    if (text) host.onNotice(text)
  }

  /** Returns whether that was all, or something has to arrive elsewhere first. */
  function receive(id: string, seen: Mode, state: State): boolean {
    let sent = seen.sync!.sending?.ops ?? []
    let lost: CalendarEvent[] = []
    let text = ''
    let next: ReturnType<typeof forward> | undefined
    ifUnchanged(id, seen, (data, known) => {
      next = forward(data, known, sent, state)
      data = next.data
      const mode = data.modes.find((m) => m.id === known.id)!
      ;({ state, sent } = withhold(state, mode.sync!.base, sent, next.missing))
      const denied = state.role === 'viewer' && mode.sync!.role !== 'viewer'
      if (denied || state.refused?.length) {
        const rescued = keepUnsent(data, mode, denied ? undefined : new Set(state.refused))
        data = rescued.data
        if (denied) text = `You can only view ${mode.name} now`
        else if (rescued.kept) text = `A change in ${mode.name} is outside the shared dates now`
        if (rescued.kept) text += '. Your unsent changes were kept.'
      }
      const result = integrate(data, mode, sent, state)
      lost = result.lost
      return result.data
    })
    if (next?.moved.size) host.onMoved(next.moved)
    if (text) host.onNotice(text)
    else if (lost.length) host.onLost(lost)
    if (!next?.missing.size) return true
    awaitMoved(id, next.missing)
    return false
  }

  /** Sends what there is to send and fetches what is new, until both sides agree. */
  async function catchUp(id: string) {
    let rejoined = false
    for (;;) {
      const now = find(id)
      if (!now) return
      if (!now.sync!.sending) {
        const ops = changes(host.get(), now).slice(0, BATCH)
        // Written down before it is sent: if the answer never comes, we know what we sent.
        if (ops.length) {
          const sending = { op: crypto.randomUUID(), ops }
          ifUnchanged(id, now, (data, mode) => ({
            ...data,
            modes: data.modes.map((m) => (m === mode ? { ...m, sync: { ...m.sync!, sending } } : m)),
          }))
        }
      }
      const mode = find(id)
      if (!mode) return
      const { base, sending, link } = mode.sync!

      const fetchState = (withChanges: boolean) => {
        const batch = withChanges && sending ? sending : { op: null, ops: [] }
        return link
          ? syncLink(link.token, id, base.rev, batch.op, batch.ops)
          : syncCalendar(id, base.rev, batch.op, batch.ops)
      }
      let refused: unknown
      const state = await fetchState(true).catch((error: unknown) => {
        if (!sending || !(error instanceof ServerError) || error.offline) throw error
        // These changes will never be accepted. Still get everyone else's.
        refused = error
        return fetchState(false)
      })

      if (!state.access) {
        if (link) {
          if (!rejoined && (await joinLink(link.token))?.link === id) {
            rejoined = true
            continue
          }
          return lose(id)
        }
        // Not ours to use any more. What is on this device stays as it is.
        if (!state.deleted) throw new ServerError('This account can’t use cloud sync any more', false)
        // Being brought back by the account's worker.
        if (host.get().removals[id] !== undefined) return
        return lose(id, state.moved)
      }
      if (refused) {
        ifUnchanged(id, mode, (data, mode) => {
          const { sending: _, ...sync } = mode.sync!
          return { ...data, modes: data.modes.map((m) => (m === mode ? { ...m, sync } : m)) }
        })
        receive(id, find(id)!, state)
        throw refused
      }
      if (!receive(id, mode, state)) return
      const after = find(id)
      if (!after || (!after.sync!.sending && !changes(host.get(), after).length)) return
    }
  }

  // ---- Our own modes as a whole ----

  /** Deletes, creates and picks up calendars until the account and this device have the same. */
  async function catchUpAccount({ id: user }: Account) {
    host.change((data) => disconnect(data, user))
    for (;;) {
      const list = await listCalendars()
      if (!list.allowed) throw new ServerError('This account can’t use cloud sync', false)

      // What was moved out of a calendar goes first: `update` comes back to this then.
      const leaving = new Set(host.get().events.flatMap((e) => e.from?.past.map((p) => p.calendar) ?? []))
      const removals = Object.entries(host.get().removals).filter(([id, gone]) => !gone || !leaving.has(id))
      for (const [id, gone] of removals) {
        await deleteCalendar(id, list.picks ? gone : !!gone)
        host.change((data) => {
          const { [id]: now, ...removals } = data.removals
          return now === gone ? { ...data, removals } : data
        })
      }
      if (removals.length) continue

      host.onStatus(SEVERAL, list.picks ? null : { state: 'problem', message: OUTDATED })
      const known = () => new Set(host.get().modes.map((m) => m.sync?.id))
      const unknown = list.calendars.filter(
        (c) => !c.deleted && !known().has(c.id) && host.get().removals[c.id] === undefined,
      )
      if (unknown.length) {
        const answers = await Promise.all(unknown.map((c) => syncCalendar(c.id, 0, null, [])))
        const calendars = unknown.flatMap(({ id, key }, i): Remote[] => {
          const state = answers[i]!
          return state.access ? [{ id, key, state }] : []
        })
        const news = calendars.some(({ state }) => state.events.length)
        if (news && host.get().modes.some((m) => !m.sync)) host.onConnect()
        let result: ReturnType<typeof connect> | undefined
        host.change((data) => (result = connect(data, user, calendars)).data)
        if (result!.renamed.size) host.onRenamed(result!.renamed)
        if (result!.both) {
          const [events, were] = result!.both === 1 ? ['1 event', 'was'] : [`${result!.both} events`, 'were']
          host.onNotice(`${events} ${were} different on this device. Both versions are here now.`)
        }
      }

      const deleted = new Set(list.calendars.flatMap((c) => (c.deleted ? [c.key] : [])))
      let fresh: ReturnType<typeof renew> | undefined
      host.change((data) => (fresh = renew(data, deleted)).data)
      if (fresh!.renamed.size) host.onRenamed(fresh!.renamed)

      const local = host.get().modes.filter((m) => !m.sync)
      if (!local.length) {
        for (const { id, rev, deleted } of list.calendars) {
          const mode = find(id)
          // The first time after the server learnt about events in several modes, ask for those too.
          const isNew = mode && (rev > mode.sync!.base.rev || (list.picks && !mode.sync!.base.picks))
          if (mode && (deleted || isNew)) workers.get(id)?.request()
        }
        if (await catchUpSelections(user, list.selections)) return
        continue
      }
      // One after another, so that the modes have the same order everywhere.
      let count = list.calendars.length
      for (const mode of local) {
        const id = crypto.randomUUID()
        const { ops, done } = upload(host.get(), mode, user, id, !!list.picks)
        const rev = await createCalendar(id, count++, mode, ops)
        if (rev === null) break // another device was faster, so look again
        host.change((data) =>
          data.modes.some((m) => m.id === mode.id)
            ? done(data, rev)
            : { ...data, removals: { ...data.removals, [id]: true } }, // deleted here in the meantime
        )
      }
    }
  }

  // ---- Selections ----

  /** The same for selections, which come last because they refer to all the others. False: look again. */
  async function catchUpSelections(user: string, listed: Listed[] | undefined): Promise<boolean> {
    hasSelections = !!listed
    host.onStatus(
      SELECTIONS,
      listed ? null : { state: 'problem', message: 'The server has to be updated before chosen events can be shared' },
    )
    if (!listed) return true
    const here = () => host.get().selections
    const lose = (id: string) => {
      const name = here().find((s) => s.sync?.id === id)?.name
      host.change((data) => ({ ...data, selections: data.selections.filter((s) => s.sync?.id !== id) }))
      if (name) host.onNotice(`${name} was deleted on another device`)
    }

    for (const { id, key, rev, deleted } of listed) {
      if (host.get().removals[id] !== undefined) return false
      const known = here().find((s) => s.sync?.id === id)
      if (deleted) {
        if (known) lose(id)
        continue
      }
      for (let first = true; ; first = false) {
        const now = here().find((s) => s.sync?.id === id)
        if (known && !now) break // deleted here in the meantime
        const ops = now ? selectionChanges(host.get(), now).slice(0, BATCH) : []
        const isNew = first && (!now || rev > now.sync!.base.rev)
        if (!ops.length && !isNew) break
        const state = await syncSelection(id, ops)
        if (!state.access) {
          if (state.deleted) lose(id)
          break
        }
        host.change((data) =>
          now ? integrateSelection(data, id, ops, state) : connectSelection(data, user, id, key, state),
        )
        if (!now) break
      }
    }

    // Its id was used by one that is deleted now, or is too long: a file can bring in either.
    const taken = new Set(listed.map((s) => s.key))
    const renamed = new Map(
      here().flatMap((s) => (!s.sync && (taken.has(s.id) || s.id.length > 64) ? [[s.id, newId()]] : [])),
    )
    if (renamed.size) {
      host.change((data) => ({
        ...data,
        selections: data.selections.map((s) => ({ ...s, id: renamed.get(s.id) ?? s.id })),
      }))
      host.onRenamed(renamed)
    }

    let count = listed.length
    for (const selection of here().filter((s) => !s.sync)) {
      const id = crypto.randomUUID()
      const { ops, done } = uploadSelection(host.get(), selection, user, id)
      const rev = await createSelection(id, count++, selection, ops)
      if (rev === null) return false // another device was faster
      host.change((data) =>
        data.selections.some((s) => s.id === selection.id)
          ? done(data, rev)
          : { ...data, removals: { ...data.removals, [id]: true } },
      )
    }
    return true
  }

  const selectionsWaiting = (data: CalendarData) =>
    hasSelections !== false && data.selections.some((s) => !s.sync || selectionChanges(data, s).length > 0)

  // ---- When to do it ----

  function work(
    id: string,
    job: () => Promise<void>,
    subscribe?: (request: () => void, onLive: (live: boolean) => void) => () => void,
  ): Worker {
    let stopped = false
    let running = false
    let again = false
    let failures = 0
    let live = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let unsubscribe: (() => void) | undefined

    const request = (delay = 0) => {
      clearTimeout(timer)
      if (!stopped) timer = setTimeout(run, delay)
    }

    async function run() {
      timer = undefined
      if (running) {
        again = true
        return
      }
      running = true
      again = false
      const busy = setTimeout(() => stopped || host.onStatus(id, { state: 'busy' }), BUSY_AFTER)
      try {
        await exclusively(`calendar.sync.${id}`, job)
        failures = 0
        if (stopped) return
        host.onStatus(id, { state: 'ok' })
        unsubscribe ??= subscribe?.(request, (isLive) => {
          live = isLive
          // Whatever happened before we were listening has to be fetched.
          if (live) request()
        })
      } catch (error) {
        if (stopped) return
        const offline = !(error instanceof ServerError) || error.offline
        host.onStatus(id, offline ? { state: 'offline' } : { state: 'problem', message: error.message })
        if (!again) request(offline ? Math.min(POLL, 2000 * 2 ** failures++) : POLL)
      } finally {
        clearTimeout(busy)
        running = false
      }
      if (again) request()
    }

    const poll = setInterval(() => {
      if (subscribe && !live && document.visibilityState === 'visible') request()
    }, POLL)

    const worker = {
      request,
      stop() {
        stopped = true
        // Something was just changed: do not leave it behind.
        if (timer && !running && unsent(id)) job().catch(() => {})
        clearTimeout(timer)
        clearInterval(poll)
        unsubscribe?.()
        workers.delete(id)
        host.onStatus(id, null)
      },
    }
    workers.set(id, worker)
    return worker
  }

  if (account) {
    work(ACCOUNT, () => catchUpAccount(account), (request, onLive) =>
      listenToAccount(
        account,
        (calendar, rev) => {
          const mode = find(calendar)
          const selection = host.get().selections.find((s) => s.sync?.id === calendar)
          if (selection) {
            if (rev > selection.sync!.base.rev) request()
          } else if (!mode) request()
          else if (rev > mode.sync!.base.rev) workers.get(calendar)?.request()
        },
        onLive,
      ),
    ).request()
  }

  /** To be called with every version of the data. */
  function update(data: CalendarData) {
    const synced = new Map(
      data.modes.flatMap((m) => (m.sync && (m.sync.link || isOwn(m)) ? [[m.sync.id, m] as const] : [])),
    )
    for (const [id, worker] of [...workers]) if (id !== ACCOUNT && !synced.has(id)) worker.stop()
    for (const [id, mode] of synced) {
      const worker = workers.get(id)
      const waiting = !mode.sync!.sending && changes(data, mode).length > 0
      if (worker) {
        if (waiting) worker.request(150)
      } else if (mode.sync!.link) {
        work(id, () => catchUp(id), (request, onLive) =>
          listenToLink(
            id,
            (rev) => {
              if (rev === undefined || rev > (find(id)?.sync!.base.rev ?? 0)) request()
            },
            onLive,
          ),
        ).request()
      } else {
        // The account's worker says when there is something to fetch.
        const own = work(id, () => catchUp(id))
        if (waiting || mode.sync!.sending) own.request()
      }
    }
    if (
      account &&
      (data.modes.some((m) => !m.sync) || Object.keys(data.removals).length || selectionsWaiting(data))
    ) {
      workers.get(ACCOUNT)!.request(150)
    }
  }

  const wake = () => {
    if (document.visibilityState !== 'visible') return
    for (const [id, worker] of workers) {
      if (id === ACCOUNT || find(id)?.sync!.link || unsent(id)) worker.request()
    }
  }
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('online', wake)

  return {
    update,
    stop() {
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
      for (const worker of [...workers.values()]) worker.stop()
    },
  }
}
