import { ALL, ME, SHARED_VERSION, deserialize, serialize, type CalendarData, type CalendarEvent } from './data'
import { insertEvent } from './layout'

const KEY = 'calendar.v3'
/**
 * Where the app kept everything before modes. It is only ever read: windows still
 * running that version keep using it, and it stays behind as a backup.
 */
const OLD_KEY = 'calendar'
/** What OLD_KEY held when its events were last taken over. */
const TAKEN_KEY = 'calendar.v2'
const VIEW_KEY = 'calendar.view'

const VERSION_PATTERN = /^\{\s*"version": (\d+)/
const isNewer = (text: string | null) => Number(VERSION_PATTERN.exec(text ?? '')?.[1] ?? 0) > SHARED_VERSION

/** Parses stored text. Text that cannot be read in full is set aside before it is replaced. */
function read(key: string, text: string): CalendarData | null {
  try {
    const { data, skipped } = deserialize(text, 'storage')
    if (skipped) localStorage.setItem(`${key}.backup`, text)
    return data
  } catch {
    localStorage.setItem(`${key}.backup`, text)
    return null
  }
}

/** Brings in what a window of the previous version added or edited after the move to modes. */
function takeOver(data: CalendarData, old: CalendarData, taken: CalendarData): CalendarData {
  const same = (a: CalendarEvent, b: CalendarEvent) =>
    JSON.stringify({ ...a, mode: ME }) === JSON.stringify({ ...b, mode: ME })
  const before = new Map(taken.events.map((e) => [e.id, e]))
  let events = data.events
  for (const event of old.events) {
    const known = before.get(event.id)
    const mine = events.find((e) => e.id === event.id)
    if (!known && !mine) {
      events = insertEvent(events, event, (e) => e.mode === ME)
    } else if (known && mine && !same(known, event) && same(known, mine)) {
      events = events.map((e) => (e === mine ? { ...event, mode: mine.mode } : e))
    }
  }
  return { ...data, events }
}

const empty = () => deserialize('{"modes":[],"events":[]}', 'storage').data

/** The stored text this window knows of. */
let known: string | null = null

/** The data, if another window has changed it since this one last looked. */
export function loadIfChanged(): CalendarData | null {
  try {
    const text = localStorage.getItem(KEY)
    return text === null || text === known || isNewer(text) ? null : load()
  } catch {
    return null
  }
}

export function load(): CalendarData {
  try {
    const text = localStorage.getItem(KEY)
    const oldText = localStorage.getItem(OLD_KEY)
    const takenText = localStorage.getItem(TAKEN_KEY)
    let data = text ? read(KEY, text) : null
    known = text
    if (oldText && (!data || oldText !== takenText)) {
      const old = read(OLD_KEY, oldText)
      if (old) {
        const taken = (takenText && read(TAKEN_KEY, takenText)) || empty()
        data = data ? takeOver(data, old, taken) : old
        // Mark it as taken only once it is safely stored.
        if (save(data) === null) localStorage.setItem(TAKEN_KEY, oldText)
      }
    }
    return data ?? empty()
  } catch {
    return empty() // storage unavailable
  }
}

/** Returns what went wrong, or null. */
export function save(data: CalendarData): string | null {
  try {
    const stored = localStorage.getItem(KEY)
    if (isNewer(stored)) return 'This window is out of date. Reload it to keep editing.'
    const text = serialize(data, 'storage')
    if (stored !== text) localStorage.setItem(KEY, text)
    known = text
    return null
  } catch {
    return 'Couldn’t save in this browser. Export a copy to keep it.'
  }
}

/** Reports changes made in other windows, so none overwrites another. */
export function watch(onChange: (data: CalendarData) => void): () => void {
  const listener = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== OLD_KEY) return
    // Saved by a newer version of the app: switch to it instead of dropping what it added.
    if (e.key === KEY && isNewer(e.newValue)) location.reload()
    else onChange(load())
  }
  window.addEventListener('storage', listener)
  return () => window.removeEventListener('storage', listener)
}

/** What this window shows. Kept apart from the data so windows can differ. */
export interface View {
  /** A mode id, or ALL. */
  current: string
  /** The mode chosen last; new events go there while viewing ALL. */
  last: string
}

export function loadView(): View {
  try {
    const raw = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Partial<View> | null
    const id = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback)
    const last = id(raw?.last, ME)
    return { current: id(raw?.current, last), last: last === ALL ? ME : last }
  } catch {
    return { current: ME, last: ME }
  }
}

export function saveView(view: View) {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(view))
  } catch {
    /* only a convenience */
  }
}
