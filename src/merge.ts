import {
  isRecord,
  mergeContent,
  newId,
  readPalette,
  readShared,
  sameContent,
  type Base,
  type CalendarData,
  type CalendarEvent,
  type Mode,
  type Op,
  type Role,
  type SharedEvent,
} from './data'
import { formatDay } from './dates'

/**
 * Shared modes are kept as two versions: what the server last confirmed (`share.base`)
 * and what is on screen. The difference is what remains to be sent, so there is no queue
 * that could get lost or run twice. Nothing in this file touches the network or the page.
 */

const GAP = 1024

/**
 * Gives every event a key that sorts the way the list is ordered. As many events as
 * possible keep the key they had, so moving one event changes one key.
 */
export function sortKeys(ids: string[], known: Map<string, number>): Map<string, number> {
  const inOrder = (a: string, x: number, b: string, y: number) => x < y || (x === y && a < b)

  // The longest subsequence that is in order already.
  const tails: number[] = []
  const previous: number[] = []
  ids.forEach((id, i) => {
    const key = known.get(id)
    if (key === undefined) return
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      const other = ids[tails[middle]!]!
      if (inOrder(other, known.get(other)!, id, key)) low = middle + 1
      else high = middle
    }
    previous[i] = tails[low - 1] ?? -1
    tails[low] = i
  })
  const kept = new Set<number>()
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]!) kept.add(i)

  const keys = new Map<string, number>()
  for (let i = 0; i < ids.length; i++) {
    if (kept.has(i)) {
      keys.set(ids[i]!, known.get(ids[i]!)!)
      continue
    }
    let end = i
    while (end < ids.length && !kept.has(end)) end++
    const count = end - i
    const above = i > 0 ? keys.get(ids[i - 1]!) : undefined
    const below = end < ids.length ? known.get(ids[end]!) : undefined
    const from = above ?? (below === undefined ? 0 : below - GAP * (count + 1))
    const step = above !== undefined && below !== undefined ? (below - above) / (count + 1) : GAP
    for (let k = 0; k < count; k++) keys.set(ids[i + k]!, from + step * (k + 1))
    i = end - 1
  }

  // Halving the same gap over and over uses it up. Then everything is spaced out again.
  const fits = ids.every(
    (id, i) => i === 0 || inOrder(ids[i - 1]!, keys.get(ids[i - 1]!)!, id, keys.get(id)!),
  )
  return fits ? keys : new Map(ids.map((id, i) => [id, (i + 1) * GAP]))
}

const eventsOf = (data: CalendarData, mode: Mode) => data.events.filter((e) => e.mode === mode.id)
const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((item) => [item.id, item]))
const sortsOf = (events: SharedEvent[]) => new Map(events.map((e) => [e.id, e.sort]))

const samePalette = (a: Pick<Mode, 'palette' | 'customColors'>, b: Pick<Mode, 'palette' | 'customColors'>) =>
  a.palette === b.palette && a.customColors.join() === b.customColors.join()

const wire = (e: SharedEvent) => ({
  id: e.id,
  title: e.title,
  note: e.note ?? '',
  start: formatDay(e.start),
  end: formatDay(e.end),
  color: String(e.color),
  sort: e.sort,
})

/** Everything that was changed here and has not reached the server. */
export function changes(data: CalendarData, mode: Mode): Op[] {
  const { base, role } = mode.share!
  if (role === 'viewer') return []
  const ops: Op[] = []

  const name = mode.name === base.name ? undefined : mode.name
  const palette = samePalette(mode, base)
    ? undefined
    : { palette: mode.palette, customColors: mode.customColors }
  if (role === 'owner' && (name || palette)) {
    ops.push({ op: 'set', ...(name && { name }), ...(palette && { palette }) })
  }

  const events = eventsOf(data, mode)
  const before = byId(base.events)
  const keys = sortKeys(events.map((e) => e.id), sortsOf(base.events))
  for (const event of events) {
    const now = wire({ ...event, sort: keys.get(event.id)! })
    const known = before.get(event.id)
    if (!known) {
      ops.push({ op: 'add', ...now })
      continue
    }
    const was = wire(known)
    const edit: Partial<typeof now> = {}
    if (now.title !== was.title) edit.title = now.title
    if (now.note !== was.note) edit.note = now.note
    if (now.start !== was.start || now.end !== was.end) {
      edit.start = now.start
      edit.end = now.end
    }
    if (now.color !== was.color) edit.color = now.color
    if (now.sort !== was.sort) edit.sort = now.sort
    if (Object.keys(edit).length) ops.push({ op: 'edit', id: event.id, ...edit })
  }
  const here = new Set(events.map((e) => e.id))
  for (const { id } of base.events) if (!here.has(id)) ops.push({ op: 'del', id })
  return ops
}

/** What the base becomes if these changes arrive and nobody else changes anything. */
function withOps(base: Base, ops: Op[]): Base {
  const events = byId(base.events)
  let { name, palette, customColors } = base
  for (const op of ops) {
    if (op.op === 'set') {
      name = op.name ?? name
      if (op.palette) ({ palette, customColors } = op.palette)
    } else if (op.op === 'del') {
      events.delete(op.id)
    } else {
      const known = events.get(op.id)
      const event = readShared({ ...(op.op === 'edit' && known && wire(known)), ...op })
      if (event) events.set(op.id, event)
    }
  }
  return { ...base, name, palette, customColors, events: [...events.values()] }
}

/** The server's answer to sync_calendar. */
export interface State {
  role: Role
  rev: number
  name: string
  palette: unknown
  /** True when `events` is everything there is, not just what is new. */
  full: boolean
  events: unknown[]
  /** The changes were refused, because the link only allows viewing. */
  denied?: boolean
  /** Events we edited that somebody had deleted. */
  lost?: string[]
}

function withState(base: Base, state: State, exclude: Set<string>): Base {
  const events = byId(state.full ? [] : base.events)
  for (const raw of state.events) {
    if (!isRecord(raw) || typeof raw.id !== 'string') continue
    const event = raw.deleted || exclude.has(raw.id) ? null : readShared(raw)
    if (event) events.set(event.id, event)
    else events.delete(raw.id)
  }
  const { palette, customColors } = readPalette(isRecord(state.palette) ? state.palette : {})
  return { rev: state.rev, name: state.name, palette, customColors, events: [...events.values()] }
}

/**
 * Takes in the server's answer. Changes made here that it does not know about yet stay;
 * for everything else, the server is right.
 */
export function integrate(
  data: CalendarData,
  mode: Mode,
  sent: Op[],
  state: State,
): { data: CalendarData; lost: CalendarEvent[] } {
  const share = mode.share!
  const { role } = state
  const readOnly = role === 'viewer'

  // Ids are unique across modes. Only a file brought in earlier, or someone doing it on
  // purpose, can cause a clash: a personal event then gets a new id, a shared one wins.
  const elsewhere = new Set(data.modes.filter((m) => m.share && m.id !== mode.id).map((m) => m.id))
  const taken = new Set(data.events.filter((e) => elsewhere.has(e.mode)).map((e) => e.id))
  const base = withState(share.base, state, taken)
  const theirs = byId(base.events)
  const rest = data.events.map((e) =>
    e.mode !== mode.id && theirs.has(e.id) ? { ...e, id: newId() } : e,
  )

  // Compare with what we sent, not with the old base, or our own changes would look new.
  const sentBase = withOps(share.base, sent)
  const before = byId(sentBase.events)
  const local = eventsOf(data, mode)
  const mine = byId(local)
  const keys = sortKeys(local.map((e) => e.id), sortsOf(sentBase.events))

  const merged: SharedEvent[] = []
  const lost: CalendarEvent[] = []
  for (const event of base.events) {
    const here = mine.get(event.id)
    const was = before.get(event.id)
    if (readOnly || (here && !was) || (!here && !was)) merged.push(event)
    else if (here && was) {
      const key = keys.get(event.id)!
      merged.push({ ...mergeContent(here, was, event), sort: key === was.sort ? event.sort : key })
    }
    // Otherwise it was deleted here, which is still to be sent.
  }
  for (const event of local) {
    if (theirs.has(event.id)) continue
    const was = before.get(event.id)
    if (!was && !readOnly) merged.push({ ...event, sort: keys.get(event.id)! })
    else if (state.lost?.includes(event.id) || (was && !sameContent(event, was))) lost.push(event)
  }

  // Only an owner can have a name or palette that is still to be sent.
  const owns = role === 'owner'
  const paletteFrom = owns && !samePalette(mode, sentBase) ? mode : base
  const { sending: _, ...kept } = share
  const next: Mode = {
    ...mode,
    name: owns && mode.name !== sentBase.name ? mode.name : base.name,
    palette: paletteFrom.palette,
    customColors: paletteFrom.customColors,
    share: { ...kept, role, base },
  }
  return {
    data: {
      modes: data.modes.map((m) => (m.id === mode.id ? next : m)),
      events: arrange(rest, mode.id, merged),
    },
    lost,
  }
}

/** Puts the events of a mode in the order of their keys, moving as few as possible in the list. */
function arrange(events: CalendarEvent[], mode: string, merged: SharedEvent[]): CalendarEvent[] {
  const wanted = merged.toSorted((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : 1))
  const place = new Map(wanted.map((e, i) => [e.id, i]))
  const present = events.filter((e) => e.mode === mode && place.has(e.id)).map((e) => e.id)
  const keys = sortKeys(present, place)
  const stays = new Set(present.filter((id) => keys.get(id) === place.get(id)))

  const next = new Map(
    wanted.map(({ sort: _, ...e }): [string, CalendarEvent] => [e.id, { ...e, mode }]),
  )
  const list = events.flatMap((e) => {
    if (e.mode !== mode) return [e]
    if (!stays.has(e.id)) return []
    const event = next.get(e.id)!
    return [sameContent(e, event) ? e : event]
  })
  let at = 0
  for (const { id } of wanted) {
    if (stays.has(id)) at = list.findIndex((e) => e.id === id) + 1
    else list.splice(at++, 0, next.get(id)!)
  }
  return list
}

/** Turns a shared mode back into a personal one. */
export function endShare(data: CalendarData, mode: Mode): CalendarData {
  const { share: _, ...personal } = mode
  return { ...data, modes: data.modes.map((m) => (m.id === mode.id ? personal : m)) }
}

/**
 * Makes a mode shared, with nothing sent yet. Its events get new ids, because the old
 * ones may be in an exported file, or on the server from the last time it was shared.
 */
export function beginShare(data: CalendarData, mode: Mode, id: string, token: string): CalendarData {
  const { name, palette, customColors } = mode
  const base = { rev: 1, name, palette, customColors, events: [] }
  return {
    modes: data.modes.map((m) =>
      m.id === mode.id ? { ...m, share: { id, role: 'owner', token, base } } : m,
    ),
    events: data.events.map((e) => (e.mode === mode.id ? { ...e, id: newId() } : e)),
  }
}

/** Copies what was written here but never arrived into a personal mode of the same name. */
export function keepUnsent(data: CalendarData, mode: Mode): { data: CalendarData; kept: number } {
  const before = byId(mode.share!.base.events)
  const unsent = eventsOf(data, mode).filter((e) => {
    const was = before.get(e.id)
    return !was || !sameContent(e, was)
  })
  if (!unsent.length) return { data, kept: 0 }
  const { share: _, ...personal } = mode
  const id = newId()
  return {
    data: {
      modes: [...data.modes, { ...personal, id }],
      events: [...data.events, ...unsent.map((e) => ({ ...e, id: newId(), mode: id }))],
    },
    kept: unsent.length,
  }
}

export const removeMode = (data: CalendarData, id: string): CalendarData => ({
  modes: data.modes.filter((m) => m.id !== id),
  events: data.events.filter((e) => e.mode !== id),
})
