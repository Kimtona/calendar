import type { CalendarEvent } from './data'
import { weekOf, type Day } from './dates'

export interface Segment {
  event: CalendarEvent
  column: number // 0–6
  span: number
  lane: number
  startsHere: boolean
  endsHere: boolean
}

const overlap = (a: CalendarEvent, b: CalendarEvent) => a.start <= b.end && b.start <= a.end

/**
 * Lays out one week. The order of `events` is the order on screen: of two events
 * that share a day, the earlier one in the list is always the higher one.
 */
export function layoutWeek(events: CalendarEvent[], weekStart: Day): Segment[] {
  const weekEnd = weekStart + 6
  const segments: Segment[] = []
  for (const event of events) {
    if (event.start > weekEnd || event.end < weekStart) continue
    const from = Math.max(event.start, weekStart)
    const to = Math.min(event.end, weekEnd)
    const column = from - weekStart
    const span = to - from + 1
    let lane = 0
    for (const s of segments) {
      if (s.column < column + span && column < s.column + s.span) lane = Math.max(lane, s.lane + 1)
    }
    segments.push({
      event,
      column,
      span,
      lane,
      startsHere: from === event.start && event.cut !== 'start' && event.cut !== 'both',
      endsHere: to === event.end && event.cut !== 'end' && event.cut !== 'both',
    })
  }
  return segments
}

/**
 * Puts `event` below the events in `above` and above those in `below`, given by id.
 * Every other pair of overlapping events keeps its order unless that is impossible.
 */
export function place(
  events: CalendarEvent[],
  event: CalendarEvent,
  above: Set<string>,
  below: Set<string>,
): CalendarEvent[] {
  const index = events.findIndex((e) => e.id === event.id)
  const rest = events.filter((e) => e.id !== event.id)

  // Whatever sits above an event in `above` has to stay above it.
  const pinned: CalendarEvent[] = []
  for (const e of rest.toReversed()) {
    if (!below.has(e.id) && (above.has(e.id) || pinned.some((p) => overlap(p, e)))) pinned.push(e)
  }
  const keep = new Set(pinned)

  const before: CalendarEvent[] = []
  const after: CalendarEvent[] = []
  rest.forEach((e, i) => {
    const wasBelow = index >= 0 && i >= index && overlap(e, event)
    const goesBelow = below.has(e.id) || wasBelow || after.some((a) => overlap(a, e))
    if (goesBelow && !keep.has(e)) after.push(e)
    else before.push(e)
  })
  return [...before, event, ...after]
}

/**
 * Adds an event in the first free lane of its first week, without moving the others there.
 * Lanes are counted among the events on screen, given by `inView`.
 */
export function insertEvent(
  events: CalendarEvent[],
  event: CalendarEvent,
  inView: (event: CalendarEvent) => boolean = () => true,
): CalendarEvent[] {
  const neighbours = layoutWeek(events.filter(inView), weekOf(event.start)).filter((s) => overlap(s.event, event))
  const taken = new Set(neighbours.map((s) => s.lane))
  let lane = 0
  while (taken.has(lane)) lane++
  const ids = (list: Segment[]) => new Set(list.map((s) => s.event.id))
  return place(
    events,
    event,
    ids(neighbours.filter((s) => s.lane < lane)),
    ids(neighbours.filter((s) => s.lane > lane)),
  )
}

/** Orders events from before manual ordering the way they used to be drawn. */
export const defaultOrder = (events: CalendarEvent[]) =>
  events
    .toSorted((a, b) => a.start - b.start || b.end - a.end)
    .reduce<CalendarEvent[]>((ordered, event) => insertEvent(ordered, event), [])
