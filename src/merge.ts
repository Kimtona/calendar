import {
  ME,
  isRecord,
  mapEvents,
  mergeContent,
  mergeNote,
  modesOf,
  moveToMode,
  newId,
  readDays,
  readIds,
  readPalette,
  readShared,
  sameContent,
  setPicks,
  settle,
  type Base,
  type CalendarData,
  type CalendarEvent,
  type Mode,
  type Op,
  type Origin,
  type Role,
  type SharedEvent,
} from './data'
import { parseHex } from './colors'
import { formatDay } from './dates'
import { mergeAnswer, pickChanges, withPicks } from './selections'

/**
 * Modes on the server are kept as two versions: what it last confirmed (`sync.base`)
 * and what is on screen. The difference is what remains to be sent, so there is no queue
 * that could get lost or run twice. Nothing in this file touches the network or the page.
 */

const GAP = 1024

/** The server answers with this many digits, so more would look different on other devices. */
const round = (key: number) => Number(key.toPrecision(15))

const inOrder = (a: string, x: number, b: string, y: number) => x < y || (x === y && a < b)

/** The most ids that are in the order of their keys already. */
function longestInOrder(ids: string[], keys: Map<string, number>): Set<string> {
  const tails: number[] = []
  const previous: number[] = []
  ids.forEach((id, i) => {
    const key = keys.get(id)
    if (key === undefined) return
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      const other = ids[tails[middle]!]!
      if (inOrder(other, keys.get(other)!, id, key)) low = middle + 1
      else high = middle
    }
    previous[i] = tails[low - 1] ?? -1
    tails[low] = i
  })
  const kept = new Set<string>()
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]!) kept.add(ids[i]!)
  return kept
}

/**
 * Gives every event a key that sorts the way the list is ordered. As many events as
 * possible keep the key they had, so moving one event changes one key. Those in `locked`
 * come first in this: they are not ours to change.
 */
export function sortKeys(
  ids: string[],
  known: Map<string, number>,
  locked: Set<string> = new Set(),
): Map<string, number> {
  let candidates = known
  if (locked.size) {
    const pinned = longestInOrder(ids.filter((id) => locked.has(id)), known)
    candidates = new Map()
    let above: string | undefined
    ids.forEach((id, i) => {
      const key = known.get(id)
      if (pinned.has(id)) above = id
      else if (key === undefined || locked.has(id)) return
      else {
        const below = ids.slice(i + 1).find((other) => pinned.has(other))
        if (above !== undefined && !inOrder(above, known.get(above)!, id, key)) return
        if (below !== undefined && !inOrder(id, key, below, known.get(below)!)) return
      }
      if (key !== undefined) candidates.set(id, key)
    })
  }
  const stays = longestInOrder(ids, candidates)
  const kept = { has: (i: number) => stays.has(ids[i]!) }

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
    for (let k = 0; k < count; k++) keys.set(ids[i + k]!, round(from + step * (k + 1)))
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

/** Modes that share one order: all of our own, so that it is the same in All, or one from a link. */
const orderedWith = (data: CalendarData, mode: Mode) =>
  mode.sync!.link ? [mode] : data.modes.filter((m) => m.sync?.account === mode.sync!.account && !m.sync?.link)

const orders = new WeakMap<CalendarData, Map<string, Map<string, number>>>()

/** Sort keys that say what the order on screen is. */
function orderOf(data: CalendarData, mode: Mode): Map<string, number> {
  let known = orders.get(data)
  if (!known) orders.set(data, (known = new Map()))
  const group = mode.sync!.account ?? mode.id
  let keys = known.get(group)
  if (!keys) {
    const modes = orderedWith(data, mode)
    const ids = new Set(modes.map((m) => m.id))
    const events = data.events.filter((e) => ids.has(e.mode))
    keys = sortKeys(
      events.map((e) => e.id),
      new Map([
        ...modes.flatMap((m) => m.sync!.base.events.map((e) => [e.id, e.sort] as const)),
        // One that was moved keeps its place in the list.
        ...events.flatMap((e) => (e.from?.was ? [[e.id, e.from.was.sort] as const] : [])),
      ]),
      new Set(events.flatMap((e) => (e.cut ? [e.id] : []))),
    )
    known.set(group, keys)
  }
  return keys
}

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

type Wire = ReturnType<typeof wire>

/** What is different in `now`. */
function difference(was: Wire, now: Wire): Partial<Wire> {
  const changed: Partial<Wire> = {}
  if (now.title !== was.title) changed.title = now.title
  if (now.note !== was.note) changed.note = now.note
  if (now.start !== was.start || now.end !== was.end) {
    changed.start = now.start
    changed.end = now.end
  }
  if (now.color !== was.color) changed.color = now.color
  if (now.sort !== was.sort) changed.sort = now.sort
  return changed
}

/** Tells the server which event this was, and what is not the same about it any more. */
const origin = ({ past, was }: Origin, now: Wire) => ({
  from: past,
  ...(was && { was: difference(now, wire(was)) }),
})

/** Everything that was changed here and has not reached the server. */
export function changes(data: CalendarData, mode: Mode): Op[] {
  const { base, role, account } = mode.sync!
  // Nothing is fetched yet, so there is nothing to compare with.
  if (role === 'viewer' || !base.rev) return []
  const ops: Op[] = []

  const name = mode.name === base.name ? undefined : mode.name
  const color = mode.color === base.color ? undefined : mode.color
  const palette = samePalette(mode, base)
    ? undefined
    : { palette: mode.palette, customColors: mode.customColors }
  if (role === 'owner' && (name || color || palette)) {
    ops.push({ op: 'set', ...(name && { name }), ...(color && { color }), ...(palette && { palette }) })
  }

  const events = eventsOf(data, mode)
  const before = byId(base.events)
  const keys = orderOf(data, mode)
  // One that was moved while it was on its way to the server has to arrive there first.
  const underway = new Set(
    data.modes
      .filter((m) => m.sync && m.id !== mode.id)
      .flatMap(({ sync }) => sync!.sending?.ops.flatMap((op) => (op.op === 'add' ? [`${sync!.id} ${op.id}`] : [])) ?? []),
  )
  for (const event of events) {
    if (event.from?.past.some((p) => underway.has(`${p.calendar} ${p.id}`))) continue
    const now = wire({ ...event, sort: keys.get(event.id)! })
    const known = before.get(event.id)
    if (!known || event.from) {
      ops.push({ op: 'add', ...now, ...(event.from && origin(event.from, now)) })
      continue
    }
    const { sort, ...edit } = difference(wire(known), now)
    const moved = sort !== undefined && !event.cut
    if (moved || Object.keys(edit).length) ops.push({ op: 'edit', id: event.id, ...edit, ...(moved && { sort }) })
  }
  // One that was moved is deleted here by the server, together with adding it where it is now.
  const here = new Set([...events.map((e) => e.id), ...data.events.flatMap((e) => e.from?.past.map((p) => p.id) ?? [])])
  for (const { id } of base.events) if (!here.has(id)) ops.push({ op: 'del', id })
  return account && base.picks ? [...ops, ...pickChanges(data, account, base.picks, mode.picks, mode.sync!.id)] : ops
}

/** What the base becomes if these changes arrive and nobody else changes anything. */
function withOps(base: Base, ops: Op[]): Base {
  const events = byId(base.events)
  let { name, color, palette, customColors } = base
  for (const op of ops) {
    if (op.op === 'set') {
      name = op.name ?? name
      color = op.color ?? color
      if (op.palette) ({ palette, customColors } = op.palette)
    } else if (op.op === 'del') {
      events.delete(op.id)
    } else if (op.op === 'add' || op.op === 'edit') {
      const known = events.get(op.id)
      const event = readShared({ ...(op.op === 'edit' && known && wire(known)), ...op })
      if (event) events.set(op.id, event)
    }
  }
  const picks = base.picks && withPicks(base.picks, ops)
  return { ...base, name, color, palette, customColors, events: [...events.values()], picks }
}

export type Moved = Record<string, [calendar: string, id: string]>

/** The server's answer to sync_calendar and sync_link. */
export interface State {
  role: Role
  rev: number
  name: string
  color: string
  palette: unknown
  /** Our own calendar: there are links to it. */
  shared?: boolean
  /** The days and whether notes are included, for a link. */
  from?: string | null
  to?: string | null
  notes: boolean
  /** True when `events` is everything there is, not just what is new. */
  full: boolean
  events: unknown[]
  /** Our own calendar: the events of others that are in it too, always all of them. */
  picks?: string[]
  /** The changes were refused, because the link only allows viewing. */
  denied?: boolean
  /** Events we edited that somebody had deleted. */
  lost?: string[]
  /** Our own calendar: events that were moved to another one, and their calendar and id now. */
  moved?: Moved
  /** Events we may not change, or not like that, because of the days that are shared. */
  refused?: string[]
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
  return {
    rev: state.rev,
    name: state.name,
    color: parseHex(state.color) ?? base.color,
    palette,
    customColors,
    events: [...events.values()],
    ...(state.picks && { picks: readIds(state.picks) }),
  }
}

/** Whether the server has still to be told that this event was moved. */
function isMoving(event: CalendarEvent, sent: Op[]): boolean {
  if (!event.from) return false
  const told = sent.find((op) => op.op === 'add' && op.id === event.id)
  return !(told?.op === 'add' && JSON.stringify(told.from) === JSON.stringify(event.from.past))
}

/** Puts new ids in place of old ones wherever they are referred to, here and as the server knows it. */
function repoint(data: CalendarData, ids: Map<string, string>): CalendarData {
  if (!ids.size) return data
  const homes = new Map(data.events.map((e) => [e.id, e.mode]))
  const turn = (picks: string[], id: string) =>
    picks.some((p) => ids.has(p))
      ? [...new Set(picks.map((p) => ids.get(p) ?? p))].filter((p) => homes.get(p) !== id)
      : picks
  return {
    ...data,
    modes: data.modes.map((m) => {
      const base = m.sync?.base
      const sync = base?.picks ? { ...m.sync!, base: { ...base, picks: turn(base.picks, m.id) } } : m.sync
      return { ...m, picks: turn(m.picks, m.id), ...(sync && { sync }) }
    }),
    selections: data.selections.map((s) => ({
      ...s,
      picks: turn(s.picks, s.id),
      ...(s.sync && { sync: { ...s.sync, base: { ...s.sync.base, picks: turn(s.sync.base.picks, s.id) } } }),
    })),
  }
}

/** The server has these changes, so it knows of the moves among them. */
function confirmMoves(data: CalendarData, calendar: string, sent: Op[]): CalendarData {
  const moves = sent.flatMap((op) => (op.op === 'add' && op.from ? [{ id: op.id, past: op.from }] : []))
  if (!moves.length) return data
  const here = byId(data.events)
  const ids = new Map<string, string>()
  const undone = new Map<string, string>()
  for (const { id, past } of moves) for (const p of past) (here.has(id) ? ids : undone).set(p.id, id)
  const events = data.events.map((e) => {
    if (e.from && !isMoving(e, sent)) {
      const { from: _, ...event } = e
      return event
    }
    // It was moved back before the server had heard of the move at all.
    const id = !e.from && undone.get(e.id)
    return id ? { ...e, from: { past: [{ id, calendar }] } } : e
  })
  // The server has deleted it where it was. Doing it again could hit one that was brought back.
  const left = new Set(moves.flatMap(({ past }) => past.map((p) => `${p.calendar} ${p.id}`)))
  const modes = data.modes.map((m) => {
    if (!m.sync || m.sync.id === calendar) return m
    const known = m.sync.base.events.filter((e) => !left.has(`${m.sync!.id} ${e.id}`))
    return known.length === m.sync.base.events.length
      ? m
      : { ...m, sync: { ...m.sync, base: { ...m.sync.base, events: known } } }
  })
  return repoint({ ...data, modes, events }, ids)
}

/**
 * Events that another device has moved from this mode to another one of ours. What was changed
 * about them here goes on in their new place. If they have not arrived there yet, they stay
 * for now: `missing` says in which calendars to look.
 */
export function forward(data: CalendarData, mode: Mode, sent: Op[], state: Pick<State, 'moved' | 'lost'>) {
  const moved = new Map<string, string>()
  const missing = new Map<string, string>()
  const edits = new Map<string, (event: CalendarEvent) => CalendarEvent>()
  const places = state.moved ?? {}
  const { base } = mode.sync!
  const [known, asSent] = [byId(base.events), byId(withOps(base, sent).events)]
  const modes = new Map(data.modes.map((m) => [m.id, m]))
  for (const event of eventsOf(data, mode)) {
    if (!places[event.id] || isMoving(event, sent)) continue
    const [calendar, id] = places[event.id]!
    // It can have been moved on from there, here.
    const now = data.events.find((e) => e.id === id) ?? data.events.find((e) => e.from?.past.some((p) => p.id === id))
    const was = (state.lost?.includes(event.id) ? known : asSent).get(event.id)
    if (now) {
      moved.set(event.id, now.id)
      const to = modes.get(now.mode)!
      if (was && !sameContent(event, was)) {
        const before = moveToMode({ ...was, mode: mode.id }, mode, to)
        edits.set(now.id, (e) => mergeContent(moveToMode(event, mode, to), before, e))
      }
    } else if (calendar === mode.sync!.id) {
      moved.set(event.id, id) // it comes with this very answer
    } else if (!data.modes.some((m) => m.sync?.id === calendar && m.sync.base.events.some((e) => e.id === id))) {
      missing.set(event.id, calendar)
    }
  }
  if (!moved.size) return { data, moved, missing }

  const here = byId(data.events)
  // Those that come with this answer only get their new id, and so do the ones to compare with.
  const rename = <T extends { id: string }>(e: T): T => {
    const id = moved.get(e.id)
    return id && !here.has(id) ? { ...e, id } : e
  }
  const next = {
    ...data,
    modes: data.modes.map((m) =>
      m.id === mode.id ? { ...m, sync: { ...m.sync!, base: { ...base, events: base.events.map(rename) } } } : m,
    ),
    events: data.events.flatMap((e) => (here.has(moved.get(e.id)!) ? [] : [edits.get(e.id)?.(e) ?? rename(e)])),
  }
  return { data: repoint(next, moved), moved, missing }
}

/**
 * The answer without what it says about these events, so that the server will say it again. A
 * change that came too late for the old place counts as not sent: it is still to be made in the
 * new one.
 */
export function withhold(
  state: State,
  base: Base,
  sent: Op[],
  ids: { has: (id: string) => boolean; size: number },
): { state: State; sent: Op[] } {
  if (!ids.size) return { state, sent }
  const arrived = sent.filter((op) => !(op.op === 'edit' && ids.has(op.id) && state.lost?.includes(op.id)))
  const others = state.events.filter((raw) => !(isRecord(raw) && ids.has(String(raw.id))))
  const kept = withOps(base, arrived).events.filter((e) => ids.has(e.id))
  return {
    state: { ...state, rev: Math.min(state.rev, base.rev), events: [...others, ...kept.map(wire)] },
    sent: arrived,
  }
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
  const sync = mode.sync!
  const { role } = state
  const readOnly = role === 'viewer'

  // Ids are unique across modes. Only a file brought in earlier, or someone doing it on
  // purpose, can cause a clash: a personal event then gets a new id, a shared one wins.
  const elsewhere = new Set(data.modes.filter((m) => m.sync && m.id !== mode.id).map((m) => m.id))
  const taken = new Set(data.events.filter((e) => elsewhere.has(e.mode)).map((e) => e.id))
  const base = withState(sync.base, state, taken)
  const theirs = byId(base.events)
  const { events: rest, modes: known, selections } = mapEvents(data, (e) =>
    e.mode !== mode.id && theirs.has(e.id) ? { ...e, id: newId() } : e,
  )
  const { picks } = known.find((m) => m.id === mode.id)!

  // Compare with what we sent, not with the old base, or our own changes would look new.
  const sentBase = withOps(sync.base, sent)
  const before = byId(sentBase.events)
  const local = eventsOf(data, mode)
  const mine = byId(local)
  const asSent: Mode = { ...mode, sync: { ...sync, base: sentBase } }
  const keys = orderOf({ ...data, modes: data.modes.map((m) => (m.id === mode.id ? asSent : m)) }, asSent)

  const merged: Omit<Placed, 'mode'>[] = []
  const lost: CalendarEvent[] = []
  for (const event of base.events) {
    const here = mine.get(event.id)
    const was = before.get(event.id)
    const from = here?.from && { from: here.from }
    if (readOnly || (!here && !was)) merged.push(event)
    else if (here && !was) {
      // Both sides have it without knowing of each other. No note may get lost.
      const note = mergeNote(here.note, '', event.note)
      merged.push({ ...event, ...(note && { note }), ...from })
    } else if (here && was) {
      const key = keys.get(event.id)!
      // One that is cut off is not ours to move, even if others around it were.
      const stays = key === was.sort || event.cut
      merged.push({ ...mergeContent(here, was, event), sort: stays ? event.sort : key, ...from })
    }
    // Otherwise it was deleted here, which is still to be sent.
  }
  for (const event of local) {
    if (theirs.has(event.id)) continue
    const was = before.get(event.id)
    if ((!was || isMoving(event, sent)) && !readOnly) merged.push({ ...event, sort: keys.get(event.id)! })
    else if (state.lost?.includes(event.id) || (was && !sameContent(event, was))) lost.push(event)
  }

  // Only an owner can have a name or palette that is still to be sent.
  const owns = role === 'owner'
  const paletteFrom = owns && !samePalette(mode, sentBase) ? mode : base
  const { sending: _, ...kept } = sync
  const next: Mode = {
    ...mode,
    name: owns && mode.name !== sentBase.name ? mode.name : base.name,
    // In the modes of someone who came with a link, the dot is theirs to choose.
    color: owns ? (mode.color !== sentBase.color ? mode.color : base.color) : mode.color,
    picks: base.picks
      ? mergeAnswer(data, picks, sentBase.picks ?? [], base.picks).filter((id) => !mine.has(id))
      : picks,
    palette: paletteFrom.palette,
    customColors: paletteFrom.customColors,
    sync: {
      ...kept,
      role,
      base,
      ...(kept.link
        ? { link: { ...kept.link, days: readDays(state.from, state.to), notes: state.notes } }
        : { shared: state.shared === true }),
    },
  }
  const modes = known.map((m) => (m.id === mode.id ? next : m))
  const others = new Set(orderedWith(data, mode).map((m) => m.id))
  others.delete(mode.id)
  const wanted: Placed[] = merged.map((e) => ({ ...e, mode: mode.id }))
  for (const e of rest) if (others.has(e.mode)) wanted.push({ ...e, sort: keys.get(e.id)! })
  const result = { ...data, modes, selections, events: arrange(rest, others.add(mode.id), wanted) }
  return { data: confirmMoves(result, sync.id, sent), lost }
}

type Placed = CalendarEvent & { sort: number }

/** Puts the events of some modes in the order of their keys, moving as few as possible in the list. */
function arrange(events: CalendarEvent[], modes: Set<string>, wanted: Placed[]): CalendarEvent[] {
  const sorted = wanted.toSorted((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : 1))
  const place = new Map(sorted.map((e, i) => [e.id, i]))
  const present = events.flatMap((e) => (modes.has(e.mode) && place.has(e.id) ? [e.id] : []))
  const stays = longestInOrder(present, place)

  // Everything else goes right below the event it follows.
  const first: CalendarEvent[] = []
  const following = new Map<string, CalendarEvent[]>()
  const next = new Map<string, CalendarEvent>()
  let group = first
  for (const { sort: _, ...event } of sorted) {
    if (stays.has(event.id)) {
      following.set(event.id, (group = []))
      next.set(event.id, event)
    } else {
      group.push(event)
    }
  }
  return [
    ...first,
    ...events.flatMap((e) => {
      if (!modes.has(e.mode)) return [e]
      const event = stays.has(e.id) && next.get(e.id)
      if (!event) return []
      const same = sameContent(e, event) && e.mode === event.mode && !e.from === !event.from
      return [same ? e : event, ...following.get(e.id)!]
    }),
  ]
}

// ---- Our own calendars ----

/** One of our calendars on the server, with everything in it. `key` is the id of its mode. */
export interface Remote {
  id: string
  key: string
  state: State
}

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const sameEvent = (a: Omit<CalendarEvent, 'mode'>, b: Omit<CalendarEvent, 'mode'>) =>
  a.title.trim() === b.title.trim() && a.start === b.start && a.end === b.end

/**
 * Brings calendars from the server together with what is on this device, which has never
 * been connected to them. What is the same on both sides becomes one, even if it was
 * entered twice; whatever differs is kept in both versions. Nothing is dropped.
 */
export function connect(
  data: CalendarData,
  account: string,
  calendars: Remote[],
): { data: CalendarData; renamed: Map<string, string>; both: number } {
  const known = new Set(data.modes.map((m) => m.sync?.id))
  const remotes = calendars.filter((c) => !known.has(c.id) && data.removals[c.id] === undefined)
  const keys = new Set(remotes.map((c) => c.key))
  const local = data.modes.filter((m) => !m.sync)

  // Which mode is which calendar: by id, or by name for modes that were made on both devices.
  const renamed = new Map<string, string>()
  const partner = new Map<string, Mode>()
  for (const { key, state } of remotes) {
    const mode =
      local.find((m) => m.id === key) ??
      (key === ME
        ? undefined
        : local.find((m) => m.id !== ME && !keys.has(m.id) && !renamed.has(m.id) && sameText(m.name, state.name)))
    if (!mode) continue
    partner.set(key, mode)
    if (mode.id !== key) renamed.set(mode.id, key)
  }

  const connected = (mode: Mode, { id, key, state }: Remote): Mode => ({
    ...mode,
    id: key,
    sync: {
      id,
      role: 'owner',
      account,
      // The same as in the mode, so that name and palette count as unchanged here.
      base: { ...mode, rev: 0, events: [], picks: undefined },
      shared: state.shared === true,
    },
  })
  const byKey = new Map(remotes.map((c) => [c.key, c]))
  const modes = data.modes.map((m) => {
    const remote = m.sync ? undefined : byKey.get(renamed.get(m.id) ?? m.id)
    return remote ? connected(m, remote) : m
  })
  for (const remote of remotes) {
    if (partner.has(remote.key)) continue
    const { name, color, palette } = remote.state
    const settings = readPalette(isRecord(palette) ? palette : {})
    modes.push(connected({ id: remote.key, name, color, picks: [], ...settings, activeSlot: 0 }, remote))
  }

  // Which event is which: by id, or by content for events that were entered on both devices.
  const theirs = remotes.flatMap(({ key, state }) =>
    state.events.flatMap((raw) => {
      const event = readShared(raw)
      return event ? [{ ...event, mode: key }] : []
    }),
  )
  const ids = byId(theirs)
  const unmatched = new Map<string, Placed[]>()
  const slot = (e: CalendarEvent) => JSON.stringify([e.mode, e.start, e.end, e.title.trim()])
  const loose = new Set(local.map((m) => m.id))
  const here = new Set(data.events.map((e) => e.id))
  for (const event of theirs) {
    if (here.has(event.id)) continue
    const list = unmatched.get(slot(event))
    if (list) list.push(event)
    else unmatched.set(slot(event), [event])
  }
  let both = 0
  let result = mapEvents({ ...data, modes }, (e) => {
    if (!loose.has(e.mode)) return e
    const event = { ...e, mode: renamed.get(e.mode) ?? e.mode }
    const same = ids.get(e.id)
    if (same) {
      if (sameEvent(same, e)) return { ...event, mode: same.mode }
      both++
      return { ...event, id: newId() }
    }
    const twin = unmatched.get(slot(event))?.shift()
    return twin ? { ...event, id: twin.id } : event
  })

  for (const { id, state } of remotes) {
    result = integrate(result, result.modes.find((m) => m.sync?.id === id)!, [], state).data
  }
  return { data: result, renamed, both }
}

/**
 * What it takes to put a local mode on the server, and to connect it once that has worked.
 * `several`: the server knows that events can be in several modes.
 */
export function upload(data: CalendarData, mode: Mode, account: string, id: string, several: boolean) {
  const { name, color, palette, customColors } = mode
  const base: Base = { rev: 1, name, color, palette, customColors, events: [], ...(several && { picks: [] }) }
  const connected = (m: Mode, base: Base): Mode => ({ ...m, sync: { id, role: 'owner', account, base } })
  const withBase = (data: CalendarData, base: Base) => ({
    ...data,
    modes: data.modes.map((m) => (m.id === mode.id && !m.sync ? connected(m, base) : m)),
  })
  const ops = changes(withBase(data, base), connected(mode, base))
  // What others changed about a moved event is in it now, so everything has to be fetched then.
  const isMerged = ops.some((op) => op.op === 'add' && op.from)
  const done = (data: CalendarData, rev: number) =>
    confirmMoves(withBase(data, { ...withOps(base, ops), rev: isMerged ? 0 : rev }), id, ops)
  return { ops, done }
}

/** Lets go of an account that is not the one in use. Its modes stay here as local ones. */
export function disconnect(data: CalendarData, account: string): CalendarData {
  if (!data.modes.some((m) => m.sync?.account && m.sync.account !== account)) return data
  const modes = data.modes.map((m) => {
    if (!m.sync?.account || m.sync.account === account) return m
    const { sync: _, ...local } = m
    return local
  })
  const selections = data.selections.map(({ sync: _, ...local }) => local)
  const events = data.events.map(({ from: _, ...event }) => event)
  return { ...data, modes, events, selections, removals: {} }
}

/** What the server takes; a file from elsewhere can have any id. */
const ID_LENGTH = 64

/**
 * Gives local modes and events new ids where theirs cannot be used on the server: because
 * they are too long, or because the calendar was deleted there from another device.
 */
export function renew(data: CalendarData, deleted: Set<string>) {
  const local = new Set(data.modes.flatMap((m) => (m.sync ? [] : [m.id])))
  const unusable = (id: string) => id !== ME && (deleted.has(id) || id.length > ID_LENGTH)
  const renamed = new Map([...local].filter(unusable).map((id) => [id, newId()]))
  const tooLong = (e: CalendarEvent) => local.has(e.mode) && e.id.length > ID_LENGTH
  if (data.events.some(tooLong)) data = mapEvents(data, (e) => (tooLong(e) ? { ...e, id: newId() } : e))
  if (!renamed.size) return { data, renamed }
  const rename = (id: string) => renamed.get(id) ?? id
  return {
    data: {
      ...data,
      modes: data.modes.map((m) => ({ ...m, id: rename(m.id) })),
      events: data.events.map((e) => (renamed.has(e.mode) ? { ...e, mode: rename(e.mode) } : e)),
    },
    renamed,
  }
}

/**
 * Copies what was written here but never arrived into a personal mode of the same name:
 * all of it, or just the events in `only`.
 */
export function keepUnsent(
  data: CalendarData,
  mode: Mode,
  only?: Set<string>,
): { data: CalendarData; kept: number } {
  const before = byId(mode.sync!.base.events)
  const unsent = eventsOf(data, mode).filter((e) => {
    const was = before.get(e.id)
    return (!only || only.has(e.id)) && (!was || !sameContent(e, was))
  })
  if (!unsent.length) return { data, kept: 0 }
  const { sync: _, ...personal } = mode
  const to: Mode = { ...personal, id: newId(), picks: [] }
  const copies = unsent.map((e) => settle({ ...e, mode: to.id }, mode, to))
  return {
    data: { ...data, modes: [...data.modes, to], events: [...data.events, ...copies] },
    kept: unsent.length,
  }
}

/** Another device deleted this mode. What was put into others here, before that was known, stays in those. */
export const keepPicked = (data: CalendarData, mode: Mode): CalendarData =>
  mapEvents(data, (e) => {
    if (e.mode !== mode.id) return e
    const to = modesOf(data.modes, e).find((m) => m.id !== mode.id && !m.sync?.base.picks?.includes(e.id))
    return to ? settle(moveToMode(e, mode, to), mode, to) : e
  })

export const removeMode = (data: CalendarData, id: string): CalendarData => ({
  ...data,
  modes: data.modes.filter((m) => m.id !== id),
  events: data.events.filter((e) => e.mode !== id),
})

/** Takes an event out of one of the modes it is in. It then belongs to the first of the others. */
export function leaveMode(data: CalendarData, event: string, id: string): CalendarData {
  return mapEvents(setPicks(data, event, [id], []), (e) => {
    if (e.id !== event || e.mode !== id) return e
    const from = data.modes.find((m) => m.id === id)!
    const to = modesOf(data.modes, e).find((m) => m.id !== id)
    return to ? settle(moveToMode(e, from, to), from, to) : e
  })
}

/**
 * Deletes a mode the way its owner does: from the server and all devices too. Events that are
 * in other modes as well stay there. The rest goes to the mode `moveTo`, or is deleted too.
 */
export function deleteMode(data: CalendarData, id: string, moveTo: string | null = null): CalendarData {
  const mode = data.modes.find((m) => m.id === id)
  if (!mode) return data
  const target = data.modes.find((m) => m.id === moveTo)
  const moved = mapEvents(data, (e) => {
    if (e.mode !== id) return e
    const to = modesOf(data.modes, e).find((m) => m.id !== id) ?? target
    return to ? settle(moveToMode(e, mode, to), mode, to) : e
  })
  const next = removeMode(moved, id)
  // The server does the same with what this device does not know of yet.
  const removal = target?.sync?.account ? target.sync.id : true
  return mode.sync?.account ? { ...next, removals: { ...next.removals, [mode.sync.id]: removal } } : next
}
