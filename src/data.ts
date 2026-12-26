import { PALETTE_NAMES, PRESETS, parseHex, type PaletteName } from './colors'
import { formatDay, parseDay, type Day } from './dates'
import { defaultOrder } from './layout'

/** A number points at a palette slot and follows palette changes; a string is a fixed HEX. */
export type EventColor = number | string

export interface CalendarEvent {
  id: string
  title: string
  /** Absent when there is no note. */
  note?: string
  start: Day
  end: Day // inclusive
  color: EventColor
}

export interface CalendarData {
  /** In display order: where events share a day, earlier ones are drawn higher. */
  events: CalendarEvent[]
  palette: PaletteName
  customColors: string[]
  activeSlot: number
}

export const EMPTY: CalendarData = {
  events: [],
  palette: 'Lavender',
  customColors: [...PRESETS.Lavender],
  activeSlot: 0,
}

export const paletteColors = (data: CalendarData): readonly string[] =>
  data.palette === 'Custom' ? data.customColors : PRESETS[data.palette]

export const resolveColor = (color: EventColor, colors: readonly string[]) =>
  typeof color === 'string' ? color : (colors[color] ?? colors[0]!)

// crypto.randomUUID is missing on plain-http origins, so build ids by hand.
export const newId = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 10)

/** Version 1 had no meaningful event order; everything else is the same. */
const VERSION = 2

export function serialize(data: CalendarData): string {
  const events = data.events.map((e) => ({
    ...e,
    start: formatDay(e.start),
    end: formatDay(e.end),
  }))
  return JSON.stringify({ version: VERSION, ...data, events }, null, 2)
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
    title: typeof raw.title === 'string' ? raw.title : '',
    ...(typeof raw.note === 'string' && raw.note.trim() ? { note: raw.note } : {}),
    start,
    end,
    color: isSlot(raw.color) ? raw.color : (parseHex(raw.color) ?? 0),
  }
}

/** Throws when the text is not a calendar file; unreadable events are counted, not kept. */
export function deserialize(text: string): { data: CalendarData; skipped: number; ordered: boolean } {
  const raw: unknown = JSON.parse(text)
  if (!isRecord(raw) || !Array.isArray(raw.events)) throw new Error('Not a calendar file')

  const events = new Map<string, CalendarEvent>()
  let skipped = 0
  for (const item of raw.events) {
    const event = readEvent(item)
    if (event) events.set(event.id, event)
    else skipped++
  }

  const custom = Array.isArray(raw.customColors) ? raw.customColors.map(parseHex) : []
  const ordered = typeof raw.version === 'number' && raw.version >= 2
  const palette = PALETTE_NAMES.find((name) => name === raw.palette)
  return {
    skipped,
    ordered,
    data: {
      events: ordered ? [...events.values()] : defaultOrder([...events.values()]),
      palette: palette ?? EMPTY.palette,
      customColors: EMPTY.customColors.map((fallback, i) => custom[i] ?? fallback),
      activeSlot: isSlot(raw.activeSlot) ? raw.activeSlot : 0,
    },
  }
}

export const STORAGE_KEY = 'calendar'

export function load(): CalendarData {
  let text: string | null = null
  try {
    text = localStorage.getItem(STORAGE_KEY)
    if (!text) return EMPTY
    const { data, skipped, ordered } = deserialize(text)
    if (skipped) localStorage.setItem(`${STORAGE_KEY}.backup`, text)
    // Keep the data as the previous version of the app left it.
    if (!ordered) localStorage.setItem(`${STORAGE_KEY}.v1`, text)
    return data
  } catch {
    // Keep whatever was there, since the next save replaces it.
    try {
      if (text) localStorage.setItem(`${STORAGE_KEY}.backup`, text)
    } catch {
      /* storage unavailable */
    }
    return EMPTY
  }
}

/** Returns false when the browser refuses to store the data. */
export function save(data: CalendarData): boolean {
  try {
    const text = serialize(data)
    if (localStorage.getItem(STORAGE_KEY) !== text) localStorage.setItem(STORAGE_KEY, text)
    return true
  } catch {
    return false
  }
}
