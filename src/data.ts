import { PALETTE_NAMES, PRESETS, parseHex, type PaletteName } from './colors'
import { formatDay, parseDay, type Day } from './dates'
import { defaultOrder } from './layout'

/** A number points at a palette slot and follows palette changes; a string is a fixed HEX. */
export type EventColor = number | string

export interface CalendarEvent {
  id: string
  /** Id of the mode it belongs to. It can be in others too, see `Mode.picks`. */
  mode: string
  title: string
  /** Absent when there is no note. */
  note?: string
  start: Day
  end: Day // inclusive
  color: EventColor
  /**
   * Where the event goes on beyond the days shared with us. Then this is only the part
   * inside them, and it cannot be changed.
   */
  cut?: Cut
  /** Only there until the server knows that the event was moved here. */
  from?: Origin
}

/** What an event was before it was moved, so that the server and other devices can follow it. */
export interface Origin {
  /** The ids it had, the oldest first, and in which calendars on the server. */
  past: Past[]
  /** What the server last confirmed. Its colour is one of the mode that the event is in now. */
  was?: SharedEvent
}

export interface Past {
  id: string
  calendar?: string
}

type Cut = 'start' | 'end' | 'both'

export interface PaletteSettings {
  palette: PaletteName
  customColors: string[]
  /** Palette slot given to new events. */
  activeSlot: number
}

/** A separate calendar, with its own events and palette. */
export interface Mode extends PaletteSettings {
  id: string
  name: string
  /** HEX of the dot beside the name. It has nothing to do with event colours. */
  color: string
  /**
   * Ids of events that belong to other modes of our own and are in this one too. As in a
   * `Selection`, it only refers to them, so there is just one of each.
   */
  picks: string[]
  /** Only there while the mode is on the server. A mode without it never leaves this browser. */
  sync?: Sync
}

export type Role = 'owner' | 'editor' | 'viewer'

/** An event as the server keeps it. Of two that share a day, the lower `sort` is drawn higher. */
export type SharedEvent = Omit<CalendarEvent, 'mode' | 'from'> & { sort: number }

/** The calendar as the server last confirmed it. */
export interface Base {
  /** 0 when nothing has been fetched yet. */
  rev: number
  name: string
  color: string
  palette: PaletteName
  customColors: string[]
  events: SharedEvent[]
  /** Absent for links, and while the server is from before events could be in several modes. */
  picks?: string[]
}

/** How a mode is connected to the server: as our own calendar, or through somebody's link. */
export interface Sync {
  /** Of the calendar if it is our own, otherwise of the link. */
  id: string
  role: Role
  /** Whatever the mode and its events differ from this is still to be sent. */
  base: Base
  /** A batch that may or may not have arrived. It is sent again unchanged, so it counts once. */
  sending?: { op: string; ops: Op[] }
  /** Our own: the account it is kept in. */
  account?: string
  /** Our own: there are links to it. Without them, nobody else can see it. */
  shared?: boolean
  link?: Joined
}

/** What a link gives us. */
export interface Joined {
  token: string
  calendar: string
  /** The shared days, or null for all of them. */
  days: Days | null
  /** Whether we get to see and change notes. */
  notes: boolean
  /** When it was last opened, while it is not among our modes. */
  seen?: Day
}

export interface Days {
  first: Day
  last: Day
}

interface WireEvent {
  id: string
  title: string
  note: string
  start: string
  end: string
  color: string
  sort: number
}

/**
 * Events of our own modes, chosen to be seen and shared together. It only refers to them:
 * whatever happens to an event shows here too, and leaving one out does nothing to it.
 */
export interface Selection {
  id: string
  name: string
  /** HEX of the dot beside the name. */
  color: string
  /** Ids of events. A deleted one stays, in case that is taken back. */
  picks: string[]
  /** Only there while it is on the server. */
  sync?: {
    id: string
    account: string
    /** There are links to it. */
    shared?: boolean
    /** As the server last confirmed it, see `Sync`. */
    base: Picks
  }
}

export interface Picks {
  rev: number
  name: string
  color: string
  picks: string[]
}

/** One change, the way it travels to the server. */
export type Op =
  /** With `from`, the event was moved. `was` then has the old values of what has changed about it. */
  | ({ op: 'add'; from?: Past[]; was?: Partial<WireEvent> } & WireEvent)
  | ({ op: 'edit'; id: string } & Partial<WireEvent>)
  | { op: 'del'; id: string }
  | { op: 'set'; name?: string; color?: string; palette?: Pick<PaletteSettings, 'palette' | 'customColors'> }
  | PickOp

/** Puts an event of the calendar it belongs to into another one or a selection, or takes it out. */
export type PickOp = { op: 'pick'; id: string; calendar: string } | { op: 'unpick'; id: string }

export const canEdit = (mode: Mode) => mode.sync?.role !== 'viewer'
export const canEditEvent = (event: CalendarEvent, mode: Mode) => canEdit(mode) && !event.cut
/** Name and palette of a mode that came with a link are its owner's. */
export const isMine = (mode: Mode) => !mode.sync?.link
/** Whether anyone else can see what is in it. Being on the server alone does not mean that. */
export const isShared = (mode: Mode) => !!mode.sync?.link || !!mode.sync?.shared
export const daysOf = (mode: Mode): Days | null => mode.sync?.link?.days ?? null
export const hasNotes = (mode: Mode) => mode.sync?.link?.notes !== false
/** Whether every event can go there as it is. */
export const takesAll = (mode: Mode) => canEdit(mode) && !daysOf(mode) && hasNotes(mode)
export const takes = (mode: Mode, event: CalendarEvent) => {
  const days = daysOf(mode)
  return (
    canEdit(mode) &&
    (!days || (event.start >= days.first && event.end <= days.last)) &&
    (hasNotes(mode) || !event.note?.trim())
  )
}
export const clampDay = (day: Day, days: Days | null) =>
  days ? Math.min(days.last, Math.max(days.first, day)) : day

export interface CalendarData {
  /** Never empty: the Me mode is always there. */
  modes: Mode[]
  /**
   * Events of every mode in display order: where events share a day, earlier ones are
   * drawn higher. One list keeps the order the same in a mode and in All.
   */
  events: CalendarEvent[]
  selections: Selection[]
  /**
   * Our own calendars that the server still has to delete or to bring back (false). Instead of
   * true it can be the calendar for the events that are in no other.
   */
  removals: Record<string, boolean | string>
}

export const ME = 'me'
/** The view of every mode together. It is not a mode, so it is never stored as one. */
export const ALL = 'all'

const defaultMe = (): Mode => ({
  id: ME,
  name: 'Me',
  color: PRESETS.Lavender[0],
  picks: [],
  palette: 'Lavender',
  customColors: [...PRESETS.Lavender],
  activeSlot: 0,
})

export const paletteColors = (settings: PaletteSettings): readonly string[] =>
  settings.palette === 'Custom' ? settings.customColors : PRESETS[settings.palette]

export const resolveColor = (color: EventColor, colors: readonly string[]) =>
  typeof color === 'string' ? color : (colors[color] ?? colors[0]!)

/**
 * Moves an event to another mode, keeping its colour even if the palettes differ.
 * Its id stays too; see `settle` for when the move is final.
 */
export function moveToMode(event: CalendarEvent, from: Mode, to: Mode): CalendarEvent {
  if (from.id === to.id) return event
  const color = resolveColor(event.color, paletteColors(from))
  const slot = paletteColors(to).indexOf(color)
  const follows = typeof event.color === 'number' && slot >= 0
  return { ...event, mode: to.id, color: follows ? slot : color }
}

// crypto.randomUUID is missing on plain-http origins, so build ids by hand.
export const newId = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 10)

/**
 * Moving in or out of a mode on the server makes a new event, so no id is ever in two calendars.
 * Between our own, it remembers which one it was.
 */
export function settle(event: CalendarEvent, from: Mode, to: Mode): CalendarEvent {
  if (from.id === to.id) return event
  const { cut: _, from: pending, ...whole } = event
  const moved = from.sync || to.sync ? { ...whole, id: newId() } : whole
  if (!isMine(from) || !isMine(to) || !(from.sync || pending)) return moved
  const known = pending ? pending.was : from.sync!.base.events.find((e) => e.id === event.id)
  const past = [...(pending?.past ?? []), ...(from.sync ? [{ id: event.id, calendar: from.sync.id }] : [])]
  return { ...moved, from: { past, ...(known && { was: inMode(known, from, to) }) } }
}

/** What the server knows of an event, as if it were in another mode. */
const inMode = (event: SharedEvent, from: Mode, to: Mode): SharedEvent => ({
  ...event,
  color: moveToMode({ ...event, mode: from.id }, from, to).color,
})

/** Every mode an event is in. */
export const modesOf = (modes: Mode[], event: CalendarEvent) =>
  modes.filter((m) => m.id === event.mode || m.picks.includes(event.id))

/**
 * Changes events without losing track of them in other modes and selections: one that gets
 * another id stays there, one that leaves our own modes does not.
 */
export function mapEvents(data: CalendarData, change: (event: CalendarEvent) => CalendarEvent): CalendarData {
  const own = new Set(data.modes.filter(isMine).map((m) => m.id))
  const ids = new Map<string, string | null>()
  const moved = new Map<string, string>()
  const events = data.events.map((event) => {
    const next = change(event)
    if (next.mode !== event.mode) moved.set(next.id, next.mode)
    if (next.mode !== event.mode && !own.has(next.mode)) ids.set(event.id, null)
    else if (next.id !== event.id) ids.set(event.id, next.id)
    return next
  })
  // A mode does not refer to what belongs to it.
  const modes = follow(data.modes, ids).map((m) =>
    m.picks.some((id) => moved.get(id) === m.id) ? { ...m, picks: m.picks.filter((id) => moved.get(id) !== m.id) } : m,
  )
  return { ...data, modes, events, selections: follow(data.selections, ids) }
}

/** Puts new ids in place of old ones; null takes an event out. */
export function follow<T extends { picks: string[] }>(lists: T[], ids: Map<string, string | null>): T[] {
  return lists.map((list) => {
    if (!list.picks.some((id) => ids.has(id))) return list
    const picks = list.picks.map((id) => (ids.has(id) ? ids.get(id)! : id)).filter((id) => id !== null)
    return { ...list, picks: [...new Set(picks)] }
  })
}

/** Puts an event into modes that it does not belong to, and takes it out of others. */
export function setPicks(data: CalendarData, id: string, before: string[], after: string[]): CalendarData {
  const [was, is] = [new Set(before), new Set(after)]
  return {
    ...data,
    modes: data.modes.map((m) => {
      // Only what was changed here: another device can have changed the rest.
      if (was.has(m.id) === is.has(m.id)) return m
      const picks = m.picks.filter((p) => p !== id)
      return { ...m, picks: is.has(m.id) ? [...picks, id] : picks }
    }),
  }
}

/** Applies what was added and taken out between `before` and `mine` to `theirs`. */
export function mergePicks(mine: string[], before: string[], theirs: string[]): string[] {
  const [has, had] = [new Set(mine), new Set(before)]
  const kept = theirs.filter((id) => has.has(id) || !had.has(id))
  return [...new Set([...kept, ...mine.filter((id) => !had.has(id))])]
}

const fields = ['title', 'note', 'start', 'end', 'color', 'cut'] as const

export const sameContent = (a: Omit<CalendarEvent, 'mode'>, b: Omit<CalendarEvent, 'mode'>) =>
  fields.every((f) => a[f] === b[f])

export function mergeNote(mine = '', before = '', theirs = ''): string {
  if (mine === before) return theirs
  if (theirs === before) return mine
  // Both changed it. Clearing it loses against writing something.
  if (!mine) return theirs
  if (!theirs || mine.includes(theirs)) return mine
  if (theirs.includes(mine)) return theirs
  // Two different texts: keep both.
  return before && theirs.includes(before) ? theirs.replace(before, () => mine) : `${theirs}\n\n${mine}`
}

/** Applies what changed between `before` and `mine` to `theirs`, leaving everything else alone. */
export function mergeContent<T extends Omit<CalendarEvent, 'mode'>>(
  mine: Omit<CalendarEvent, 'mode'>,
  before: Omit<CalendarEvent, 'mode'>,
  theirs: T,
): T {
  const { note: _, ...rest } = theirs
  // Start and end go together, or two edits could end up with an end before the start.
  const dates = mine.start === before.start && mine.end === before.end ? theirs : mine
  const note = mergeNote(mine.note, before.note, theirs.note)
  return {
    ...(rest as T),
    title: mine.title === before.title ? theirs.title : mine.title,
    ...(note && { note }),
    start: dates.start,
    end: dates.end,
    color: mine.color === before.color ? theirs.color : mine.color,
  }
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** `theirs` with what was changed between `before` and `mine`. */
function mergeLists<T extends { id: string }>(
  theirs: T[],
  before: T[],
  mine: T[],
  merge: (theirs: T, before: T, mine: T) => T,
): T[] {
  if (mine === before) return theirs
  if (theirs === before) return mine
  const was = new Map(before.map((item) => [item.id, item]))
  const is = new Map(mine.map((item) => [item.id, item]))
  const items = new Map<string, T>()
  for (const item of theirs) {
    const [a, b] = [was.get(item.id), is.get(item.id)]
    if (a && !b) continue // removed here
    items.set(item.id, a && b && a !== b ? merge(item, a, b) : item)
  }
  for (const item of mine) if (!was.has(item.id) && !items.has(item.id)) items.set(item.id, item)

  // In our order if we changed it, otherwise in theirs. What only the other list has goes
  // below the one it follows there.
  const order = (list: T[]) => list.flatMap(({ id }) => (was.has(id) && is.has(id) ? [id] : [])).join('\n')
  const [first, second] = order(before) === order(mine) ? [theirs, mine] : [mine, theirs]
  const ids = first.flatMap(({ id }) => (items.has(id) ? [id] : []))
  const placed = new Set(ids)
  let above = -1
  for (const { id } of second) {
    if (placed.has(id)) above = ids.indexOf(id)
    else if (items.has(id)) ids.splice(++above, 0, id)
  }
  return ids.map((id) => items.get(id)!)
}

/** Of a mode that was fetched into on both sides, the later answer counts. */
function mergeSync<T extends { base: { rev: number } } | undefined>(theirs: T, before: T, mine: T): T {
  if (same(mine, before)) return theirs
  return same(theirs, before) || !theirs || (mine && mine.base.rev >= theirs.base.rev) ? mine : theirs
}

function mergeMode<T extends Mode | Selection>(theirs: T, before: T, mine: T): T {
  const merged = { ...theirs }
  for (const key of Object.keys(mine) as (keyof T)[]) if (!same(mine[key], before[key])) merged[key] = mine[key]
  return {
    ...merged,
    picks: mergePicks(mine.picks, before.picks, theirs.picks),
    sync: mergeSync(theirs.sync, before.sync, mine.sync),
  }
}

/** Does to `theirs` what was changed between `before` and `mine`, and leaves everything else alone. */
export function rebase(theirs: CalendarData, before: CalendarData, mine: CalendarData): CalendarData {
  const removals: CalendarData['removals'] = {}
  for (const id of new Set([...Object.keys(theirs.removals), ...Object.keys(mine.removals)])) {
    const removal = (mine.removals[id] === before.removals[id] ? theirs : mine).removals[id]
    if (removal !== undefined) removals[id] = removal
  }
  const data = {
    modes: mergeLists(theirs.modes, before.modes, mine.modes, mergeMode),
    selections: mergeLists(theirs.selections, before.selections, mine.selections, mergeMode),
    events: mergeLists(theirs.events, before.events, mine.events, (theirs, before, mine) => {
      const { from: _, ...event } = mergeContent(mine, before, theirs)
      const from = same(mine.from, before.from) ? theirs.from : mine.from
      return { ...event, mode: mine.mode === before.mode ? theirs.mode : mine.mode, ...(from && { from }) }
    }),
    removals,
  }

  // One side deleted a mode while the other put something into it.
  const gone = new Map([...theirs.modes, ...mine.modes].map((m) => [m.id, m]))
  for (const { id } of data.modes) gone.delete(id)
  if (!data.events.some((e) => gone.has(e.mode))) return data
  const me = data.modes.find((m) => m.id === ME)!
  const events = data.events.filter((e) => !gone.has(e.mode) || isMine(gone.get(e.mode)!))
  return mapEvents({ ...data, events }, (e) => {
    const from = gone.get(e.mode)
    return from ? settle(moveToMode(e, from, me), from, me) : e
  })
}

/** Takes back the change that led from `from` to `to`, and nothing that happened since. */
export function revert(now: CalendarData, from: CalendarData, to: CalendarData): CalendarData {
  const { modes, selections, events } = rebase(now, to, from)
  const removals = { ...now.removals }
  // Deleted then, so it has to come back on the server, and the other way round.
  for (const id of Object.keys(to.removals)) if (!(id in from.removals)) removals[id] = false
  const kept = new Set([...modes, ...selections].map((item) => item.id))
  for (const { id, sync } of [...now.modes, ...now.selections]) {
    if (sync?.account && !kept.has(id)) removals[sync.id] = true
  }

  // Moving an event back is a move as well: the server may have heard of the first one.
  const ids = new Set(from.events.map((e) => e.id))
  const moves = new Map(to.events.flatMap((e) => (e.from && !ids.has(e.id) ? [[e.from.past.at(-1)!.id, e]] : [])))
  const mode = (id: string) => [now, to, from].flatMap((data) => data.modes).find((m) => m.id === id)!
  return {
    modes,
    selections,
    removals,
    events: events.map((e) => {
      const moved = moves.get(e.id)
      if (!moved) return e
      const { from: origin, mode: id, ...rest } = moved
      const past = [...(e.from?.past ?? []), { id: moved.id, calendar: mode(id).sync?.id }]
      const sort = origin!.was?.sort
      return { ...e, from: { past, ...(sort !== undefined && { was: inMode({ ...rest, sort }, mode(id), mode(e.mode)) }) } }
    }),
  }
}

// ---- File format ----

/**
 * 1: events in no particular order. 2: ordered events. 3: modes. 4: some of it is on the
 * server. 5: selections. 6: events in several modes. The lowest that fits is written, so that
 * windows which still run an older version of the app only stop saving when they would lose
 * something.
 */
const VERSION = 3
const SYNCED_VERSION = 4
const SELECTIONS_VERSION = 5
export const NEWEST_VERSION = 6

const writeEvent = ({ id, title, note, start, end, color }: Omit<CalendarEvent, 'mode'>) => ({
  id,
  title,
  note,
  start: formatDay(start),
  end: formatDay(end),
  color,
})

const writeOrigin = ({ past, was }: Origin) => ({ past, ...(was && { was: { ...writeEvent(was), sort: was.sort } }) })

/** Text for this browser's storage, or for a file: that one says nothing about the server. */
export function serialize(data: CalendarData, target: 'storage' | 'file'): string {
  const { modes, events, selections, removals } = data
  const withSync =
    target === 'storage' && (modes.some((m) => m.sync) || Object.keys(removals).length > 0)
  const version = modes.some((m) => m.picks.length)
    ? NEWEST_VERSION
    : selections.length
      ? SELECTIONS_VERSION
      : withSync
        ? SYNCED_VERSION
        : VERSION
  return JSON.stringify(
    {
      version,
      modes: modes.map(({ id, name, color, picks, palette, customColors, activeSlot, sync }) => ({
        id,
        name,
        color,
        ...(picks.length && { picks }),
        palette,
        customColors,
        activeSlot,
        ...(withSync &&
          sync && {
            sync: {
              ...sync,
              base: {
                ...sync.base,
                events: sync.base.events.map((e) => ({ ...writeEvent(e), sort: e.sort, cut: e.cut })),
              },
            },
          }),
      })),
      events: events.map(({ mode, ...event }) => {
        const { id, ...rest } = writeEvent(event)
        return { id, mode, ...rest, ...(withSync && { cut: event.cut, from: event.from && writeOrigin(event.from) }) }
      }),
      ...(selections.length && {
        selections: selections.map(({ id, name, color, picks, sync }) => ({
          id,
          name,
          color,
          picks,
          ...(withSync && sync && { sync }),
        })),
      }),
      ...(withSync && { removals }),
    },
    null,
    2,
  )
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isSlot = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 5

const readCut = (v: unknown): { cut?: Cut } => (v === 'start' || v === 'end' || v === 'both' ? { cut: v } : {})

function readEvent(raw: unknown): CalendarEvent | null {
  if (!isRecord(raw)) return null
  const start = parseDay(raw.start)
  const end = parseDay(raw.end ?? raw.start)
  if (start === null || end === null || end < start) return null
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
    mode: typeof raw.mode === 'string' ? raw.mode : ME,
    title: typeof raw.title === 'string' ? raw.title : '',
    ...(typeof raw.note === 'string' && raw.note.trim() ? { note: raw.note } : {}),
    start,
    end,
    color: isSlot(raw.color) ? raw.color : (parseHex(raw.color) ?? 0),
  }
}

/** Reads an event from the server, where colours are text, or from storage. */
export function readShared(raw: unknown): SharedEvent | null {
  if (!isRecord(raw) || typeof raw.sort !== 'number' || typeof raw.id !== 'string') return null
  const color = typeof raw.color === 'string' && /^[0-4]$/.test(raw.color) ? +raw.color : raw.color
  const event = readEvent({ ...raw, color })
  if (!event) return null
  const { mode: _, ...rest } = event
  return { ...rest, sort: raw.sort, ...readCut(raw.cut) }
}

function readOrigin(raw: unknown): { from?: Origin } {
  if (!isRecord(raw) || !Array.isArray(raw.past)) return {}
  const past = raw.past.flatMap((p): Past[] =>
    isRecord(p) && typeof p.id === 'string'
      ? [{ id: p.id, ...(typeof p.calendar === 'string' && { calendar: p.calendar }) }]
      : [],
  )
  const was = readShared(raw.was)
  return past.length ? { from: { past, ...(was && { was }) } } : {}
}

const ROLES: Role[] = ['owner', 'editor', 'viewer']

/** The days a link is limited to, the way they travel. */
export function readDays(from: unknown, to: unknown): Days | null {
  const first = parseDay(from)
  const last = parseDay(to)
  return first === null || last === null ? null : { first, last }
}

function readSync(raw: unknown): Sync | undefined {
  if (!isRecord(raw) || !isRecord(raw.base)) return
  const { id, account, shared, link, base, sending } = raw
  const role = ROLES.find((role) => role === raw.role)
  if (typeof id !== 'string' || !role) return
  const joined = isRecord(link) && typeof link.token === 'string' ? (link as unknown as Joined) : undefined
  if (!joined && typeof account !== 'string') return
  const { activeSlot: _, ...palette } = readPalette(base)
  const events = Array.isArray(base.events) ? base.events.map(readShared) : []
  return {
    id,
    role,
    base: {
      // Something is missing, so fetch it all again.
      rev: typeof base.rev === 'number' && !events.includes(null) ? base.rev : 0,
      name: typeof base.name === 'string' ? base.name : '',
      color: parseHex(base.color) ?? '',
      ...palette,
      events: events.filter((e) => e !== null),
      ...(Array.isArray(base.picks) && { picks: readIds(base.picks) }),
    },
    ...(isRecord(sending) && typeof sending.op === 'string' && Array.isArray(sending.ops)
      ? { sending: { op: sending.op, ops: sending.ops as Op[] } }
      : {}),
    ...(joined ? { link: joined } : { account: account as string, ...(shared === true && { shared }) }),
  }
}

export function readPalette(raw: Record<string, unknown>): PaletteSettings {
  const custom = Array.isArray(raw.customColors) ? raw.customColors.map(parseHex) : []
  return {
    palette: PALETTE_NAMES.find((name) => name === raw.palette) ?? 'Lavender',
    customColors: PRESETS.Lavender.map((fallback, i) => custom[i] ?? fallback),
    activeSlot: isSlot(raw.activeSlot) ? raw.activeSlot : 0,
  }
}

function readMode(raw: unknown, source: 'storage' | 'file'): Mode | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id || raw.id === ALL) return null
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  // A file must not be able to connect anything to the server.
  const sync = source === 'storage' ? readSync(raw.sync) : undefined
  return {
    id: raw.id,
    name: name || (raw.id === ME ? 'Me' : 'Untitled'),
    color: parseHex(raw.color) ?? PRESETS.Lavender[0],
    picks: sync?.link ? [] : readIds(raw.picks),
    ...readPalette(raw),
    ...(sync && { sync }),
  }
}

export const readIds = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === 'string' && !!id))] : []

function readSelection(raw: unknown, source: 'storage' | 'file'): Selection | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id || raw.id === ALL) return null
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  const selection: Selection = {
    id: raw.id,
    name: text(raw.name) || 'Untitled',
    color: parseHex(raw.color) ?? PRESETS.Lavender[0],
    picks: readIds(raw.picks),
  }
  const { sync } = raw
  if (source === 'file' || !isRecord(sync) || !isRecord(sync.base)) return selection
  const { id, account, shared, base } = sync
  if (typeof id !== 'string' || typeof account !== 'string') return selection
  return {
    ...selection,
    sync: {
      id,
      account,
      ...(shared === true && { shared }),
      base: {
        rev: typeof base.rev === 'number' ? base.rev : 0,
        name: text(base.name),
        color: parseHex(base.color) ?? '',
        picks: readIds(base.picks),
      },
    },
  }
}

export interface ParsedFile {
  data: CalendarData
  /** Events that could not be read. */
  skipped: number
  /** False for files from before modes, whose events all come out in Me. */
  hasModes: boolean
}

/** Throws when the text is not a calendar file; unreadable events are counted, not kept. */
export function deserialize(text: string, source: 'storage' | 'file'): ParsedFile {
  const raw: unknown = JSON.parse(text)
  if (!isRecord(raw) || !Array.isArray(raw.events)) throw new Error('Not a calendar file')
  const hasModes = Array.isArray(raw.modes)

  const modes = new Map<string, Mode>()
  if (Array.isArray(raw.modes)) {
    for (const item of raw.modes) {
      const mode = readMode(item, source)
      if (mode) modes.set(mode.id, mode)
    }
    if (!modes.has(ME)) modes.set(ME, defaultMe())
  } else {
    const settings = readPalette(raw)
    modes.set(ME, { ...defaultMe(), ...settings, color: paletteColors(settings)[0]! })
  }

  const events = new Map<string, CalendarEvent>()
  let skipped = 0
  for (const item of raw.events) {
    const event = readEvent(item)
    if (!event) skipped++
    else {
      if (source === 'storage' && isRecord(item)) {
        Object.assign(event, readCut(item.cut), readOrigin(item.from))
      }
      // An event must never end up in a mode that does not exist, where nobody could see it.
      events.set(event.id, modes.has(event.mode) ? event : { ...event, mode: ME })
    }
  }

  const selections = new Map<string, Selection>()
  for (const item of Array.isArray(raw.selections) ? raw.selections : []) {
    const selection = readSelection(item, source)
    if (selection && !modes.has(selection.id)) selections.set(selection.id, selection)
  }

  const ordered = typeof raw.version === 'number' && raw.version >= 2
  return {
    skipped,
    hasModes,
    data: {
      modes: [...modes.values()],
      events: ordered ? [...events.values()] : defaultOrder([...events.values()]),
      selections: [...selections.values()],
      removals:
        source === 'storage' && isRecord(raw.removals) ? (raw.removals as CalendarData['removals']) : {},
    },
  }
}

/**
 * Adds a file to the calendar. Nothing already there is lost: events and modes with
 * the same id are replaced, and the file's event order is kept. Shared modes are left
 * alone, or an old file would undo everyone's changes: what the file has of them
 * comes in as a copy of its own. The same goes for selections.
 */
export function mergeFile(data: CalendarData, file: ParsedFile, home: Mode): CalendarData {
  const shared = new Set(data.modes.filter(isShared).map((m) => m.id))
  const inShared = new Set(data.events.filter((e) => shared.has(e.mode)).map((e) => e.id))
  const copyId = (id: string) => `${id}-copy`

  let events = file.data.events.map((e) => (inShared.has(e.id) ? { ...e, id: copyId(e.id) } : e))
  let modes = data.modes
  const filePicks = new Map<string, string[]>()
  if (file.hasModes) {
    const incoming = new Map(
      file.data.modes
        .map((m) => (shared.has(m.id) ? { ...m, id: copyId(m.id), name: `${m.name} copy` } : m))
        .map((m) => [m.id, { ...m, picks: [] as string[] }]),
    )
    for (const m of file.data.modes) filePicks.set(shared.has(m.id) ? copyId(m.id) : m.id, m.picks)
    events = events.map((e) => (shared.has(e.mode) ? { ...e, mode: copyId(e.mode) } : e))
    modes = modes.map((m) => {
      const file = incoming.get(m.id)
      return file ? { ...file, picks: m.picks, sync: m.sync } : m
    })
    const known = new Set(modes.map((m) => m.id))
    modes = [...modes, ...[...incoming.values()].filter((m) => !known.has(m.id))]
  } else {
    // A file never adds to a shared mode by itself.
    let into = [home, ...modes].find((m) => !isShared(m))
    if (!into) {
      into = { ...defaultMe(), id: newId(), name: 'Imported' }
      modes = [...modes, into]
    }
    const { id } = into
    // Events we already have stay in the mode they were moved to since.
    const current = new Map(data.events.map((e) => [e.id, e.mode]))
    events = events.map((e) => ({ ...e, mode: current.get(e.id) ?? id }))
    const { palette, customColors, activeSlot } = file.data.modes[0]!
    modes = modes.map((m) => (m.id === id ? { ...m, palette, customColors, activeSlot } : m))
  }
  const ids = new Set(events.map((e) => e.id))
  // An event that the file has in another mode is a new one there, see `settle`.
  const modeOf = new Map(data.events.map((e) => [e.id, e.mode]))
  const byId = new Map(modes.map((m) => [m.id, m]))
  const origins = new Map(data.events.map((e) => [e.id, e.from]))
  events = events.map((e) => {
    const from = origins.get(e.id)
    const mode = byId.get(e.mode)!
    return settle(from ? { ...e, from } : e, byId.get(modeOf.get(e.id) ?? e.mode) ?? mode, mode)
  })

  // What a mode or selection in the file refers to can have another id by now.
  const renamed = new Map(file.data.events.map((e, i) => [e.id, events[i]!.id]))
  const homes = new Map(events.map((e) => [e.id, e.mode]))
  modes = modes.map((m) => {
    const added = (filePicks.get(m.id) ?? []).filter((id) => !m.picks.includes(id)).flatMap((id) => renamed.get(id) ?? [])
    return { ...m, picks: [...new Set([...m.picks, ...added])].filter((id) => homes.get(id) !== m.id) }
  })

  const incoming = follow(
    file.data.selections.map((s) => {
      const known = data.selections.find((k) => k.id === s.id)
      if (known?.sync?.shared) return { ...s, id: copyId(s.id), name: `${s.name} copy` }
      return { ...s, sync: known?.sync }
    }),
    renamed,
  )
  const replaced = new Map(incoming.map((s) => [s.id, s]))
  const selections = data.selections.map((s) => replaced.get(s.id) ?? s)
  const known = new Set(selections.map((s) => s.id))
  return {
    ...data,
    modes,
    events: [...data.events.filter((e) => !ids.has(e.id)), ...events],
    selections: [...selections, ...incoming.filter((s) => !known.has(s.id))],
  }
}
