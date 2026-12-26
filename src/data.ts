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
}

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
  /** Only there while the mode is shared. A mode without it never leaves this browser. */
  share?: Share
}

export type Role = 'owner' | 'editor' | 'viewer'

/** An event as the server keeps it. Of two that share a day, the lower `sort` is drawn higher. */
export type SharedEvent = Omit<CalendarEvent, 'mode'> & { sort: number }

/** The calendar as the server last confirmed it. */
export interface Base {
  /** 0 when nothing has been fetched yet. */
  rev: number
  name: string
  palette: PaletteName
  customColors: string[]
  events: SharedEvent[]
}

export interface Share {
  /** Id of the calendar on the server. */
  id: string
  role: Role
  /** Secret of the link this browser came in with. For an owner, that is the recovery link. */
  token: string
  /** Whatever the mode and its events differ from this is still to be sent. */
  base: Base
  /** A batch that may or may not have arrived. It is sent again unchanged, so it counts once. */
  sending?: { op: string; ops: Op[] }
  /** The owner has copied the recovery link. */
  saved?: boolean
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

/** One change, the way it travels to the server. */
export type Op =
  | ({ op: 'add' } & WireEvent)
  | ({ op: 'edit'; id: string } & Partial<WireEvent>)
  | { op: 'del'; id: string }
  | { op: 'set'; name?: string; palette?: Pick<PaletteSettings, 'palette' | 'customColors'> }

export const canEdit = (mode: Mode) => mode.share?.role !== 'viewer'
/** Name and palette of a shared mode are the owner's. */
export const isMine = (mode: Mode) => !mode.share || mode.share.role === 'owner'

export interface CalendarData {
  /** Never empty: the Me mode is always there. */
  modes: Mode[]
  /**
   * Events of every mode in display order: where events share a day, earlier ones are
   * drawn higher. One list keeps the order the same in a mode and in All.
   */
  events: CalendarEvent[]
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

/** Moving in or out of a shared mode makes a new event, so no id is ever in two calendars. */
export const settle = (event: CalendarEvent, from: Mode, to: Mode): CalendarEvent =>
  from.id !== to.id && (from.share || to.share) ? { ...event, id: newId() } : event

const fields = ['title', 'note', 'start', 'end', 'color'] as const

export const sameContent = (a: Omit<CalendarEvent, 'mode'>, b: Omit<CalendarEvent, 'mode'>) =>
  fields.every((f) => a[f] === b[f])

function mergeNote(mine = '', before = '', theirs = ''): string {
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
  return {
    modes: restore(now.modes, from.modes, to.modes, (mode, was) => ({ ...was, share: mode.share })),
    events: restore(now.events, from.events, to.events, (event, was, became) => ({
      ...mergeContent(was, became, event),
      mode: was.mode === became.mode ? event.mode : was.mode,
    })),
  }
}

// ---- File format ----

/** 1: events in no particular order. 2: ordered events. 3: modes. 4: some mode is shared. */
const VERSION = 3
export const SHARED_VERSION = 4

const writeEvent = ({ id, title, note, start, end, color }: Omit<CalendarEvent, 'mode'>) => ({
  id,
  title,
  note,
  start: formatDay(start),
  end: formatDay(end),
  color,
})

/** Text for this browser's storage, or for a file: that one never says how a mode is shared. */
export function serialize({ modes, events }: CalendarData, target: 'storage' | 'file'): string {
  const withShare = target === 'storage' && modes.some((m) => m.share)
  return JSON.stringify(
    {
      version: withShare ? SHARED_VERSION : VERSION,
      modes: modes.map(({ id, name, color, palette, customColors, activeSlot, share }) => ({
        id,
        name,
        color,
        palette,
        customColors,
        activeSlot,
        ...(withShare &&
          share && {
            share: {
              ...share,
              base: {
                ...share.base,
                events: share.base.events.map((e) => ({ ...writeEvent(e), sort: e.sort })),
              },
            },
          }),
      })),
      events: events.map(({ mode, ...event }) => {
        const { id, ...rest } = writeEvent(event)
        return { id, mode, ...rest }
      }),
    },
    null,
    2,
  )
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isSlot = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 5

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
  return { ...rest, sort: raw.sort }
}

const ROLES: Role[] = ['owner', 'editor', 'viewer']

function readShare(raw: unknown): Share | undefined {
  if (!isRecord(raw) || !isRecord(raw.base)) return
  const { id, token, base, sending, saved } = raw
  const role = ROLES.find((role) => role === raw.role)
  if (typeof id !== 'string' || typeof token !== 'string' || !role) return
  const { activeSlot: _, ...palette } = readPalette(base)
  const events = Array.isArray(base.events) ? base.events.map(readShared) : []
  return {
    id,
    role,
    token,
    base: {
      // Something is missing, so fetch it all again.
      rev: typeof base.rev === 'number' && !events.includes(null) ? base.rev : 0,
      name: typeof base.name === 'string' ? base.name : '',
      ...palette,
      events: events.filter((e) => e !== null),
    },
    ...(isRecord(sending) && typeof sending.op === 'string' && Array.isArray(sending.ops)
      ? { sending: { op: sending.op, ops: sending.ops as Op[] } }
      : {}),
    ...(saved === true ? { saved } : {}),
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
  // A file must not be able to turn sharing on.
  const share = source === 'storage' ? readShare(raw.share) : undefined
  return {
    id: raw.id,
    name: name || (raw.id === ME ? 'Me' : 'Untitled'),
    color: parseHex(raw.color) ?? PRESETS.Lavender[0],
    ...readPalette(raw),
    ...(share && { share }),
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
    // An event must never end up in a mode that does not exist, where nobody could see it.
    else events.set(event.id, modes.has(event.mode) ? event : { ...event, mode: ME })
  }

  const ordered = typeof raw.version === 'number' && raw.version >= 2
  return {
    skipped,
    hasModes,
    data: {
      modes: [...modes.values()],
      events: ordered ? [...events.values()] : defaultOrder([...events.values()]),
    },
  }
}

/**
 * Adds a file to the calendar. Nothing already there is lost: events and modes with
 * the same id are replaced, and the file's event order is kept. Shared modes are left
 * alone, or an old file would undo everyone's changes: what the file has of them
 * comes in as a copy of its own.
 */
export function mergeFile(data: CalendarData, file: ParsedFile, home: Mode): CalendarData {
  const shared = new Set(data.modes.filter((m) => m.share).map((m) => m.id))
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
    modes = modes.map((m) => incoming.get(m.id) ?? m)
    const known = new Set(modes.map((m) => m.id))
    modes = [...modes, ...[...incoming.values()].filter((m) => !known.has(m.id))]
  } else {
    // A file never adds to a shared mode by itself.
    let into = [home, ...modes].find((m) => !m.share)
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
  return { modes, events: [...data.events.filter((e) => !ids.has(e.id)), ...events] }
}
