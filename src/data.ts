import { PALETTE_NAMES, PRESETS, parseHex, type PaletteName } from './colors'
import { formatDay, parseDay, type Day } from './dates'
import { defaultOrder } from './layout'

/** A number points at a palette slot and follows palette changes; a string is a fixed HEX. */
export type EventColor = number | string

export interface CalendarEvent {
  id: string
  /** Id of the mode it belongs to. */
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
  /** Only there while the mode is on the server. A mode without it never leaves this browser. */
  sync?: Sync
}

export type Role = 'owner' | 'editor' | 'viewer'

/** An event as the server keeps it. Of two that share a day, the lower `sort` is drawn higher. */
export type SharedEvent = Omit<CalendarEvent, 'mode'> & { sort: number }

/** The calendar as the server last confirmed it. */
export interface Base {
  /** 0 when nothing has been fetched yet. */
  rev: number
  name: string
  color: string
  palette: PaletteName
  customColors: string[]
  events: SharedEvent[]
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
  | ({ op: 'add' } & WireEvent)
  | ({ op: 'edit'; id: string } & Partial<WireEvent>)
  | { op: 'del'; id: string }
  | { op: 'set'; name?: string; color?: string; palette?: Pick<PaletteSettings, 'palette' | 'customColors'> }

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
  /** Our own calendars that the server still has to delete (true) or to bring back (false). */
  removals: Record<string, boolean>
}

export const ME = 'me'
/** The view of every mode together. It is not a mode, so it is never stored as one. */
export const ALL = 'all'

const defaultMe = (): Mode => ({
  id: ME,
  name: 'Me',
  color: PRESETS.Lavender[0],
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
  const color = resolveColor(event.color, paletteColors(from))
  const slot = paletteColors(to).indexOf(color)
  const follows = typeof event.color === 'number' && slot >= 0
  return { ...event, mode: to.id, color: follows ? slot : color }
}

// crypto.randomUUID is missing on plain-http origins, so build ids by hand.
export const newId = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 10)

/** Moving in or out of a mode on the server makes a new event, so no id is ever in two calendars. */
export function settle(event: CalendarEvent, from: Mode, to: Mode): CalendarEvent {
  if (from.id === to.id) return event
  const { cut: _, ...whole } = event
  return from.sync || to.sync ? { ...whole, id: newId() } : whole
}

/**
 * Changes events without losing track of them in selections: one that gets another id stays
 * chosen, one that leaves our own modes does not.
 */
export function mapEvents(data: CalendarData, change: (event: CalendarEvent) => CalendarEvent): CalendarData {
  const own = new Set(data.modes.filter(isMine).map((m) => m.id))
  const ids = new Map<string, string | null>()
  const events = data.events.map((event) => {
    const next = change(event)
    if (next.mode !== event.mode && !own.has(next.mode)) ids.set(event.id, null)
    else if (next.id !== event.id) ids.set(event.id, next.id)
    return next
  })
  return { ...data, events, selections: follow(data.selections, ids) }
}

/** Puts new ids in place of old ones; null takes an event out. */
export function follow(selections: Selection[], ids: Map<string, string | null>): Selection[] {
  return selections.map((s) => {
    if (!s.picks.some((id) => ids.has(id))) return s
    const picks = s.picks.map((id) => (ids.has(id) ? ids.get(id)! : id)).filter((id) => id !== null)
    return { ...s, picks: [...new Set(picks)] }
  })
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

/** Takes back the change that led from `from` to `to`, and nothing that happened since. */
export function revert(now: CalendarData, from: CalendarData, to: CalendarData): CalendarData {
  function restore<T extends { id: string }>(
    now: T[],
    from: T[],
    to: T[],
    undo: (now: T, from: T, to: T) => T,
  ): T[] {
    if (now === to) return from
    const was = new Map(from.map((item) => [item.id, item]))
    const became = new Map(to.map((item) => [item.id, item]))
    const list = now.flatMap((item) => {
      const a = was.get(item.id)
      const b = became.get(item.id)
      if (!a) return b ? [] : [item]
      return [b && a !== b ? undo(item, a, b) : item]
    })
    from.forEach((item, i) => {
      if (became.has(item.id) || list.some((x) => x.id === item.id)) return
      // Back to where it was: below the nearest one that is still there.
      const above = from.slice(0, i).findLast((x) => list.some((y) => y.id === x.id))
      list.splice(above ? list.findIndex((x) => x.id === above.id) + 1 : 0, 0, item)
    })
    return list
  }
  const modes = restore(now.modes, from.modes, to.modes, (mode, was) => ({ ...was, sync: mode.sync }))
  const selections = restore(now.selections, from.selections, to.selections, (selection, was, became) => ({
    ...was,
    picks: mergePicks(was.picks, became.picks, selection.picks),
    sync: selection.sync,
  }))
  const removals = { ...now.removals }
  // Deleted then, so it has to come back on the server, and the other way round.
  for (const id of Object.keys(to.removals)) if (!(id in from.removals)) removals[id] = false
  const kept = new Set([...modes, ...selections].map((item) => item.id))
  for (const { id, sync } of [...now.modes, ...now.selections]) {
    if (sync?.account && !kept.has(id)) removals[sync.id] = true
  }
  return {
    modes,
    selections,
    events: restore(now.events, from.events, to.events, (event, was, became) => ({
      ...mergeContent(was, became, event),
      mode: was.mode === became.mode ? event.mode : was.mode,
    })),
    removals,
  }
}

// ---- File format ----

/**
 * 1: events in no particular order. 2: ordered events. 3: modes. 4: some of it is on the
 * server. 5: selections. The lowest that fits is written, so that windows which still run an
 * older version of the app only stop saving when they would lose something.
 */
const VERSION = 3
const SYNCED_VERSION = 4
export const NEWEST_VERSION = 5

const writeEvent = ({ id, title, note, start, end, color }: Omit<CalendarEvent, 'mode'>) => ({
  id,
  title,
  note,
  start: formatDay(start),
  end: formatDay(end),
  color,
})

/** Text for this browser's storage, or for a file: that one says nothing about the server. */
export function serialize(data: CalendarData, target: 'storage' | 'file'): string {
  const { modes, events, selections, removals } = data
  const withSync =
    target === 'storage' && (modes.some((m) => m.sync) || Object.keys(removals).length > 0)
  return JSON.stringify(
    {
      version: selections.length ? NEWEST_VERSION : withSync ? SYNCED_VERSION : VERSION,
      modes: modes.map(({ id, name, color, palette, customColors, activeSlot, sync }) => ({
        id,
        name,
        color,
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
        return { id, mode, ...rest, ...(withSync && { cut: event.cut }) }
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
    ...readPalette(raw),
    ...(sync && { sync }),
  }
}

const readIds = (raw: unknown): string[] =>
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
      if (source === 'storage' && isRecord(item)) Object.assign(event, readCut(item.cut))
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
        source === 'storage' && isRecord(raw.removals) ? (raw.removals as Record<string, boolean>) : {},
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
  if (file.hasModes) {
    const incoming = new Map(
      file.data.modes
        .map((m) => (shared.has(m.id) ? { ...m, id: copyId(m.id), name: `${m.name} copy` } : m))
        .map((m) => [m.id, m]),
    )
    events = events.map((e) => (shared.has(e.mode) ? { ...e, mode: copyId(e.mode) } : e))
    modes = modes.map((m) => {
      const file = incoming.get(m.id)
      return file ? { ...file, sync: m.sync } : m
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
  events = events.map((e) => settle(e, byId.get(modeOf.get(e.id) ?? e.mode) ?? byId.get(e.mode)!, byId.get(e.mode)!))

  // What a selection in the file refers to can have another id by now.
  const incoming = follow(
    file.data.selections.map((s) => {
      const known = data.selections.find((k) => k.id === s.id)
      if (known?.sync?.shared) return { ...s, id: copyId(s.id), name: `${s.name} copy` }
      return { ...s, sync: known?.sync }
    }),
    new Map(file.data.events.map((e, i) => [e.id, events[i]!.id])),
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
