import type { CalendarEvent } from './data'
import { parseDay, weekOf, type Day } from './dates'
import { layoutWeek } from './layout'

/** Sizes in pixels, read from the page. */
export interface Metrics {
  viewport: number
  rowHeight: number
  dateHeight: number
  lanePitch: number
}

const FIRST = weekOf(parseDay('1900-01-01')!)
const COUNT = (weekOf(parseDay('2199-12-31')!) - FIRST) / 7 + 1

export const weekStartAt = (index: number): Day => FIRST + index * 7
export const weekIndexOf = (day: Day) =>
  Math.min(COUNT - 1, Math.max(0, (weekOf(day) - FIRST) / 7))

/**
 * Where every week sits on the scroll axis. Weeks share one height, except the few
 * whose events need more, so positions can be computed without rendering anything.
 */
export function buildAxis(events: CalendarEvent[], metrics: Metrics) {
  const { rowHeight, dateHeight, lanePitch } = metrics
  const byWeek = new Map<number, CalendarEvent[]>()
  for (const event of events) {
    if (event.end < FIRST || event.start >= weekStartAt(COUNT)) continue
    for (let i = weekIndexOf(event.start); i <= weekIndexOf(event.end); i++) {
      const list = byWeek.get(i)
      if (list) list.push(event)
      else byWeek.set(i, [event])
    }
  }

  const heightFor = (lanes: number) => Math.max(rowHeight, dateHeight + lanes * lanePitch + 8)
  const tall: { index: number; height: number; extraBefore: number }[] = []
  let extra = 0
  for (const [index, list] of [...byWeek].sort(([a], [b]) => a - b)) {
    if (heightFor(list.length) === rowHeight) continue // fits even if all of them overlap
    const lanes = Math.max(...layoutWeek(list, weekStartAt(index)).map((s) => s.lane + 1))
    const height = heightFor(lanes)
    if (height === rowHeight) continue
    tall.push({ index, height, extraBefore: extra })
    extra += height - rowHeight
  }

  /** The last tall week at or before the index. */
  function tallUpTo(index: number) {
    let low = 0
    let high = tall.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (tall[mid]!.index <= index) low = mid + 1
      else high = mid
    }
    return tall[low - 1]
  }

  const heightOf = (index: number) => {
    const t = tallUpTo(index)
    return t?.index === index ? t.height : rowHeight
  }

  const topOf = (index: number) => {
    const t = tallUpTo(index)
    if (!t) return index * rowHeight
    return index * rowHeight + t.extraBefore + (t.index < index ? t.height - rowHeight : 0)
  }

  function indexAt(y: number) {
    let low = 0
    let high = COUNT - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (topOf(mid) <= y) low = mid
      else high = mid - 1
    }
    return low
  }

  return {
    metrics,
    height: COUNT * rowHeight + extra,
    topOf,
    heightOf,
    indexAt,
    eventsIn: (index: number) => byWeek.get(index) ?? [],
  }
}

export type Axis = ReturnType<typeof buildAxis>
