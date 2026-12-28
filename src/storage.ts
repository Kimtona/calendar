import {
  ALL,
  ME,
  NEWEST_VERSION,
  deserialize,
  newId,
  rebase,
  serialize,
  type CalendarData,
  type CalendarEvent,
  type Mode,
} from './data'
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
const EVENT_SIZE_KEY = 'calendar.event-size'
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

// What one window saves reaches the others a moment later, so two of them can save at the same
// time. The later one then replaces the other without knowing. That is why every version says
// which saves of which windows are in it. Windows remember what was changed lately, and
// whichever sees that something is missing in what is stored does it again there.

/** How often each window had saved, up to and including this version, and when it last did. */
type Saves = Record<string, [count: number, time: number]>

interface Version {
  saves: Saves
  data: CalendarData
}

/** What a window changed. */
interface Change {
  by: string
  count: number
  time: number
  before: CalendarData
  after: CalendarData
}

const MARK_PATTERN = /,\n {2}"savedBy": "(\w*)",\n {2}"saves": (\{[^{}]*\})\n\}$/
const withMark = (text: string, by: string, saves: Saves) => {
  const sorted = Object.fromEntries(Object.entries(saves).sort(([a], [b]) => (a < b ? -1 : 1)))
  return `${text.slice(0, -2)},\n  "savedBy": "${by}",\n  "saves": ${JSON.stringify(sorted)}\n}`
}
/** Null for text from a version of the app that knew nothing of this. */
function markOf(text: string): { by: string; saves: Saves } | null {
  const found = MARK_PATTERN.exec(text)
  return found && { by: found[1]!, saves: JSON.parse(found[2]!) as Saves }
}

/** Windows that have not saved for long are left out at some point. That does not mean anything. */
const HOUR = 3_600_000
const recent = (saves: Saves) => Math.max(...Object.values(saves).map(([, time]) => time)) - HOUR
/** Whether everything that is in `other` is in `saves` too. */
function includes(saves: Saves, other: Saves): boolean {
  const since = recent(saves)
  return Object.entries(other).every(([id, [count, time]]) => time < since || (saves[id]?.[0] ?? 0) >= count)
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
  /** The stored text this window knows of, and what is in it. */
  let known: string | null = null
  let current: Version = { saves: {}, data: empty() }
  /** This window, and how often it has saved. */
  let self = newId()
  let count = 0
  /** The versions seen lately, and what was changed from one to the next. */
  let past: Version[] = []
  let changed: Change[] = []

  /** `base` is what was changed in it. For what others have saved, it has to be found. */
  function remember(version: Version, by: string, base?: Version) {
    const [count, time] = version.saves[by] ?? []
    if (count && time && !changed.some((c) => c.by === by && c.count === count)) {
      const { [by]: _, ...others } = version.saves
      const isBefore = ({ saves }: Version) =>
        (saves[by]?.[0] ?? 0) === count - 1 && includes(saves, others) && includes(version.saves, saves)
      const before = base ?? past.findLast(isBefore)
      if (before) changed = [...changed.slice(-30), { by, count, time, before: before.data, after: version.data }]
    }
    past = [...past.slice(-30), version]
  }

  function write(version: Version, by: string) {
    const base = by === self ? current : undefined
    const text = withMark(serialize(version.data, 'storage'), by, version.saves)
    if (text !== localStorage.getItem(key)) localStorage.setItem(key, text)
    known = text
    current = version
    remember(version, by, base)
  }

  /** Makes sure that nothing is missing in what is stored now. */
  function complete(): CalendarData {
    const since = recent(current.saves)
    const saves = { ...current.saves }
    let { data } = current
    for (const { by, count, time, before, after } of changed.toSorted((a, b) => a.time - b.time || a.count - b.count)) {
      if (time < since || (saves[by]?.[0] ?? 0) !== count - 1) continue
      data = rebase(data, before, after)
      saves[by] = [count, time]
    }
    if (data !== current.data || !includes(current.saves, saves)) {
      try {
        write({ saves, data }, '')
      } catch {
        /* no room: then it is only on screen, like everything that cannot be saved */
      }
    }
    return data
  }

  /** Takes over what is stored now. */
  function adopt(text: string, data: CalendarData): CalendarData {
    const mark = markOf(text)
    known = text
    current = { saves: mark?.saves ?? {}, data }
    if (!mark) past = changed = []
    remember(current, mark?.by ?? '')
    return complete()
  }

  /** Another window has saved this, but something else is stored now. */
  function hear(text: string): CalendarData | null {
    const mark = markOf(text)
    const data = mark && read(key, text)
    if (!data) return null
    // Even if it is old: what comes next can be based on it.
    remember({ saves: mark.saves, data }, mark.by)
    return includes(current.saves, mark.saves) ? null : complete()
  }

  function load(): CalendarData {
    try {
      const text = localStorage.getItem(key)
      let data = text ? read(key, text) : null
      if (text && data && text !== known) data = adopt(text, data)
      else known = text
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
      if (stored === null || stored.replace(MARK_PATTERN, '\n}') !== text) {
        const time = Date.now()
        const saves: Saves = Object.fromEntries(
          Object.entries(current.saves).filter(([, save]) => save[1] > time - 2 * HOUR),
        )
        // Left out in the meantime: then it counts as a new window.
        if (count && !saves[self]) [self, count] = [newId(), 0]
        saves[self] = [count + 1, time]
        write({ saves, data }, self)
        count++
      }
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
        if (e.key === key && isNewer(e.newValue)) return location.reload()
        if (e.newValue === null) return
        onChange(load())
        const both = e.key === key && e.newValue !== known && hear(e.newValue)
        if (both) onChange(both)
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

/** How large the titles of events are. For this device only, as screens differ. */
export const EVENT_SIZES = ['Small', 'Medium', 'Large'] as const
export type EventSize = (typeof EVENT_SIZES)[number]

export function loadEventSize(): EventSize {
  try {
    const saved = localStorage.getItem(EVENT_SIZE_KEY)
    return EVENT_SIZES.find((size) => size === saved) ?? 'Medium'
  } catch {
    return 'Medium'
  }
}

export function saveEventSize(size: EventSize) {
  try {
    localStorage.setItem(EVENT_SIZE_KEY, size)
  } catch {
    /* only a convenience */
  }
}
