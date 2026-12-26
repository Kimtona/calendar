import { type CalendarData, type CalendarEvent, type Mode } from './data'
import { changes, endShare, integrate, keepUnsent, removeMode, type State } from './merge'
import { ServerError, exclusively, joinLink, listen, syncCalendar } from './server'

export type Status = { state: 'ok' | 'offline' } | { state: 'problem'; message: string }

export interface Host {
  get: () => CalendarData
  change: (change: (data: CalendarData) => CalendarData) => void
  onStatus: (calendar: string, status: Status | null) => void
  /** Events that were edited here after somebody had deleted them. */
  onLost: (events: CalendarEvent[]) => void
  onEnd: (text: string) => void
}

const BATCH = 500
const POLL = 60_000

/**
 * Keeps shared modes in step with the server. It is given the whole calendar but looks
 * at nothing except modes with a `share`; without any, it does nothing at all.
 */
export function startSync(host: Host) {
  const calendars = new Map<string, { request: (delay?: number) => void; stop: () => void }>()

  const find = (id: string): Mode | undefined => host.get().modes.find((m) => m.share?.id === id)

  /** Changes a mode if it is still the way it was when we looked. */
  function ifUnchanged(id: string, seen: Mode, change: (data: CalendarData, mode: Mode) => CalendarData) {
    host.change((data) => {
      const mode = data.modes.find((m) => m.share?.id === id)
      const same =
        mode?.share?.base.rev === seen.share!.base.rev && mode.share.sending?.op === seen.share!.sending?.op
      return mode && same ? change(data, mode) : data
    })
  }

  function loseAccess(id: string) {
    let text = ''
    host.change((data) => {
      const mode = data.modes.find((m) => m.share?.id === id)
      if (!mode) return data
      if (mode.share!.role === 'owner') {
        text = `${mode.name} is no longer shared. This device keeps its own copy.`
        return endShare(data, mode)
      }
      const rescued = keepUnsent(data, mode)
      text = `${mode.name} is no longer shared with you`
      if (rescued.kept) text += '. Your unsent changes were kept.'
      return removeMode(rescued.data, mode.id)
    })
    if (text) host.onEnd(text)
  }

  function receive(id: string, seen: Mode, state: State) {
    let lost: CalendarEvent[] = []
    let denied = ''
    ifUnchanged(id, seen, (data, mode) => {
      if (state.role === 'viewer' && mode.share!.role !== 'viewer') {
        const rescued = keepUnsent(data, mode)
        data = rescued.data
        denied = `You can only view ${mode.name} now`
        if (rescued.kept) denied += '. Your unsent changes were kept.'
      }
      const result = integrate(data, mode, seen.share!.sending?.ops ?? [], state)
      lost = result.lost
      return result.data
    })
    if (denied) host.onEnd(denied)
    else if (lost.length) host.onLost(lost)
  }

  /** Sends what there is to send and fetches what is new, until both sides agree. */
  async function catchUp(id: string) {
    for (;;) {
      const now = find(id)
      if (!now) return
      if (!now.share!.sending) {
        const ops = changes(host.get(), now).slice(0, BATCH)
        // Written down before it is sent: if the answer never comes, we know what we sent.
        if (ops.length) {
          const sending = { op: crypto.randomUUID(), ops }
          ifUnchanged(id, now, (data, mode) => ({
            ...data,
            modes: data.modes.map((m) => (m === mode ? { ...m, share: { ...m.share!, sending } } : m)),
          }))
        }
      }
      const mode = find(id)
      if (!mode) return
      const { base, sending, token } = mode.share!

      const fetchState = (withChanges: boolean) =>
        syncCalendar(id, base.rev, (withChanges && sending?.op) || null, (withChanges && sending?.ops) || [])
      let refused: unknown
      const state = await fetchState(true).catch((error: unknown) => {
        if (!sending || !(error instanceof ServerError) || error.offline) throw error
        // These changes will never be accepted. Still get everyone else's.
        refused = error
        return fetchState(false)
      })

      if (!state.access) {
        const joined = await joinLink(token)
        if (joined?.calendar === id) continue
        return loseAccess(id)
      }
      if (refused) {
        ifUnchanged(id, mode, (data, mode) => {
          const { sending: _, ...share } = mode.share!
          return integrate(data, { ...mode, share }, [], state).data
        })
        throw refused
      }
      receive(id, mode, state)
      const after = find(id)
      if (!after || (!after.share!.sending && !changes(host.get(), after).length)) return
    }
  }

  function follow(id: string) {
    let stopped = false
    let running = false
    let again = false
    let failures = 0
    let live = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let unlisten: (() => void) | undefined

    const request = (delay = 0) => {
      clearTimeout(timer)
      if (!stopped) timer = setTimeout(run, delay)
    }

    async function run() {
      if (running) {
        again = true
        return
      }
      running = true
      again = false
      try {
        await exclusively(`calendar.sync.${id}`, () => catchUp(id))
        failures = 0
        if (stopped) return
        host.onStatus(id, { state: 'ok' })
        unlisten ??= listen(
          id,
          (rev) => {
            const known = find(id)?.share!.base.rev ?? 0
            if (rev === undefined || rev > known) request()
          },
          (isLive) => {
            live = isLive
            // Whatever happened before we were listening has to be fetched.
            if (live) request()
          },
        )
      } catch (error) {
        if (stopped) return
        const offline = !(error instanceof ServerError) || error.offline
        host.onStatus(id, offline ? { state: 'offline' } : { state: 'problem', message: error.message })
        if (!again) request(offline ? Math.min(POLL, 2000 * 2 ** failures++) : POLL)
      } finally {
        running = false
      }
      if (again) request()
    }

    const poll = setInterval(() => {
      if (!live && document.visibilityState === 'visible') request()
    }, POLL)

    calendars.set(id, {
      request,
      stop() {
        stopped = true
        clearTimeout(timer)
        clearInterval(poll)
        unlisten?.()
        calendars.delete(id)
        host.onStatus(id, null)
      },
    })
    request()
  }

  /** To be called with every version of the data. */
  function update(data: CalendarData) {
    const shared = new Map(data.modes.flatMap((m) => (m.share ? [[m.share.id, m]] : [])))
    for (const [id, calendar] of [...calendars]) if (!shared.has(id)) calendar.stop()
    for (const [id, mode] of shared) {
      const calendar = calendars.get(id)
      if (!calendar) follow(id)
      else if (!mode.share!.sending && changes(data, mode).length) calendar.request(150)
    }
  }

  const wake = () => {
    if (document.visibilityState === 'visible') for (const calendar of calendars.values()) calendar.request()
  }
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('online', wake)

  return {
    update,
    stop() {
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
      for (const calendar of [...calendars.values()]) calendar.stop()
    },
  }
}
