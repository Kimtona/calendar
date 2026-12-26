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
}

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

/** Moves an event to another mode, keeping its colour even if the palettes differ. */
export function moveToMode(event: CalendarEvent, from: Mode, to: Mode): CalendarEvent {
  const color = resolveColor(event.color, paletteColors(from))
  const slot = paletteColors(to).indexOf(color)
  const follows = typeof event.color === 'number' && slot >= 0
  return { ...event, mode: to.id, color: follows ? slot : color }
}

// crypto.randomUUID is missing on plain-http origins, so build ids by hand.
export const newId = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 10)

// ---- File format ----

/** 1: events in no particular order. 2: ordered events. 3: modes. */
const VERSION = 3

export function serialize({ modes, events }: CalendarData): string {
  return JSON.stringify(
    {
      version: VERSION,
      modes: modes.map(({ id, name, color, palette, customColors, activeSlot }) => ({
        id,
        name,
        color,
        palette,
        customColors,
        activeSlot,
      })),
      events: events.map(({ id, mode, title, note, start, end, color }) => ({
        id,
        mode,
        title,
        note,
        start: formatDay(start),
        end: formatDay(end),
        color,
      })),
    },
    null,
    2,
  )
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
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

function readPalette(raw: Record<string, unknown>): PaletteSettings {
  const custom = Array.isArray(raw.customColors) ? raw.customColors.map(parseHex) : []
  return {
    palette: PALETTE_NAMES.find((name) => name === raw.palette) ?? 'Lavender',
    customColors: PRESETS.Lavender.map((fallback, i) => custom[i] ?? fallback),
    activeSlot: isSlot(raw.activeSlot) ? raw.activeSlot : 0,
  }
}

function readMode(raw: unknown): Mode | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id || raw.id === ALL) return null
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  return {
    id: raw.id,
    name: name || (raw.id === ME ? 'Me' : 'Untitled'),
    color: parseHex(raw.color) ?? PRESETS.Lavender[0],
    ...readPalette(raw),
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
export function deserialize(text: string): ParsedFile {
  const raw: unknown = JSON.parse(text)
  if (!isRecord(raw) || !Array.isArray(raw.events)) throw new Error('Not a calendar file')
  const hasModes = Array.isArray(raw.modes)

  const modes = new Map<string, Mode>()
  if (Array.isArray(raw.modes)) {
    for (const item of raw.modes) {
      const mode = readMode(item)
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
 * the same id are replaced, and the file's event order is kept.
 */
export function mergeFile(data: CalendarData, file: ParsedFile, into: Mode): CalendarData {
  let { events, modes } = file.data
  if (file.hasModes) {
    const incoming = new Map(modes.map((m) => [m.id, m]))
    const known = new Set(data.modes.map((m) => m.id))
    modes = [
      ...data.modes.map((m) => incoming.get(m.id) ?? m),
      ...modes.filter((m) => !known.has(m.id)),
    ]
  } else {
    // Events we already have stay in the mode they were moved to since.
    const current = new Map(data.events.map((e) => [e.id, e.mode]))
    events = events.map((e) => ({ ...e, mode: current.get(e.id) ?? into.id }))
    const { palette, customColors, activeSlot } = modes[0]!
    modes = data.modes.map((m) =>
      m.id === into.id ? { ...m, palette, customColors, activeSlot } : m,
    )
  }
  const ids = new Set(events.map((e) => e.id))
  return { modes, events: [...data.events.filter((e) => !ids.has(e.id)), ...events] }
}
