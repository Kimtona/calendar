import { ALL, ME, NEWEST_VERSION, deserialize, serialize, type CalendarData, type CalendarEvent, type Mode } from './data'
import type { Day } from './dates'
import { insertEvent } from './layout'
import { changes } from './merge'

const KEY = 'calendar.v3'
/**
 * Where the app kept everything before modes. It is only ever read: windows still
 * running that version keep using it, and it stays behind as a backup.
 */
const OLD_KEY = 'calendar'
/** What OLD_KEY held when its events were last taken over. */
const TAKEN_KEY = 'calendar.v2'
const VIEW_KEY = 'calendar.view'
/** Everything as it was before it first met the calendars of an account, as an export file. */
const BEFORE_KEY = 'calendar.before-sync'
/** Calendars opened with a link are kept apart from our own, one key each. */
const VISIT_KEY = 'calendar.visit.'

const VERSION_PATTERN = /^\{\s*"version": (\d+)/
const isNewer = (text: string | null) => Number(VERSION_PATTERN.exec(text ?? '')?.[1] ?? 0) > NEWEST_VERSION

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

export interface Store {
  load: () => CalendarData
  /** The data, if another window has changed it since this one last looked. */
  loadIfChanged: () => CalendarData | null
  /** Returns what went wrong, or null. */
  save: (data: CalendarData) => string | null
  /** Reports changes made in other windows, so none overwrites another. */
  watch: (onChange: (data: CalendarData) => void) => () => void
}

function createStore(key: string): Store {
  /** The stored text this window knows of. */
  let known: string | null = null

  function load(): CalendarData {
    try {
      const text = localStorage.getItem(key)
      let data = text ? read(key, text) : null
      known = text
      if (key === KEY) data = withOld(data)
      return data ?? empty()
    } catch {
      return empty() // storage unavailable
    }
  }

  /** Adds what the app kept before modes. */
  function withOld(data: CalendarData | null): CalendarData | null {
    const oldText = localStorage.getItem(OLD_KEY)
    const takenText = localStorage.getItem(TAKEN_KEY)
    if (!oldText || (data && oldText === takenText)) return data
    const old = read(OLD_KEY, oldText)
    if (!old) return data
    const taken = (takenText && read(TAKEN_KEY, takenText)) || empty()
    const both = data ? takeOver(data, old, taken) : old
    // Mark it as taken only once it is safely stored.
    if (save(both) === null) localStorage.setItem(TAKEN_KEY, oldText)
    return both
  }

  function save(data: CalendarData): string | null {
    try {
      const stored = localStorage.getItem(key)
      if (isNewer(stored)) return 'This window is out of date. Reload it to keep editing.'
      const text = serialize(data, 'storage')
      if (stored !== text) localStorage.setItem(key, text)
      known = text
      return null
    } catch {
      return 'Couldn’t save in this browser. Export a copy to keep it.'
    }
  }

  return {
    load,
    save,
    loadIfChanged() {
      try {
        const text = localStorage.getItem(key)
        return text === null || text === known || isNewer(text) ? null : load()
      } catch {
        return null
      }
    },
    watch(onChange) {
      const listener = (e: StorageEvent) => {
        if (e.key !== key && !(key === KEY && e.key === OLD_KEY)) return
        // Saved by a newer version of the app: switch to it instead of dropping what it added.
        if (e.key === key && isNewer(e.newValue)) location.reload()
        else if (e.newValue !== null) onChange(load())
      }
      window.addEventListener('storage', listener)
      return () => window.removeEventListener('storage', listener)
    },
  }
}

/** Our own calendar. */
export const personal = createStore(KEY)

export function keepBeforeSync(data: CalendarData) {
  try {
    localStorage.setItem(BEFORE_KEY, serialize(data, 'file'))
  } catch {
    /* no room for a copy; nothing is dropped when calendars are brought together */
  }
}

// ---- Calendars opened with a link ----

const visitKey = (token: string) => VISIT_KEY + token.slice(0, 16)
export const visitStore = (token: string) => createStore(visitKey(token))
export const forgetVisit = (token: string) => localStorage.removeItem(visitKey(token))
/** The calendar in such a store, once it is there. */
export const visited = (data: CalendarData): Mode | undefined => data.modes.find((m) => m.sync?.link)

/** Drops the ones that were not opened for a month, unless something in them is still to be sent. */
export function forgetOldVisits(today: Day) {
  try {
    for (const key of Object.keys(localStorage).filter((key) => key.startsWith(VISIT_KEY))) {
      const data = createStore(key).load()
      const mode = visited(data)
      const waiting = mode && (mode.sync!.sending || changes(data, mode).length)
      if (!waiting && (mode?.sync!.link!.seen ?? 0) < today - 30) localStorage.removeItem(key)
    }
  } catch {
    /* only tidying up */
  }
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
