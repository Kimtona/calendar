import type { CalendarEvent } from './data'
import type { Day } from './dates'

export interface Segment {
  event: CalendarEvent
  column: number // 0–6
  span: number
  lane: number
  startsHere: boolean
  endsHere: boolean
}

/** Places a week's events in the first free lane, earliest and longest first. */
export function layoutWeek(events: CalendarEvent[], weekStart: Day) {
  const weekEnd = weekStart + 6
  const laneEnds: Day[] = []
  const segments: Segment[] = events
    .filter((e) => e.start <= weekEnd && e.end >= weekStart)
    .sort((a, b) => a.start - b.start || b.end - a.end)
    .map((event) => {
      const from = Math.max(event.start, weekStart)
      const to = Math.min(event.end, weekEnd)
      let lane = laneEnds.findIndex((end) => end < from)
      if (lane < 0) lane = laneEnds.length
      laneEnds[lane] = to
      return {
        event,
        lane,
        column: from - weekStart,
        span: to - from + 1,
        startsHere: from === event.start,
        endsHere: to === event.end,
      }
    })
  return { segments, lanes: laneEnds.length }
}
