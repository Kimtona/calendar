import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { inkFor } from './colors'
import { resolveColor, type CalendarEvent } from './data'
import { dayOfMonth, longLabel, monthOf, weeksOf, type Day, type Month } from './dates'
import { layoutWeek, type Segment } from './layout'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

type DragMode = 'create' | 'move' | 'start' | 'end'

interface Props {
  month: Month
  today: Day
  events: CalendarEvent[]
  colors: readonly string[]
  /** Builds the event shown while a new range is being dragged. */
  draftFor: (start: Day, end: Day) => CalendarEvent
  onCreate: (draft: CalendarEvent) => void
  onChange: (event: CalendarEvent) => void
  onOpen: (event: CalendarEvent) => void
}

function dragged(mode: DragMode, event: CalendarEvent, origin: Day, day: Day): CalendarEvent {
  switch (mode) {
    case 'create':
      return { ...event, start: Math.min(origin, day), end: Math.max(origin, day) }
    case 'move':
      return { ...event, start: event.start + day - origin, end: event.end + day - origin }
    case 'start':
      return { ...event, start: Math.min(day, event.end) }
    case 'end':
      return { ...event, end: Math.max(day, event.start) }
  }
}

export function MonthGrid(props: Props) {
  const { month, today, events, colors, draftFor, onCreate, onChange, onOpen } = props
  const weeks = weeksOf(month)
  const grid = useRef<HTMLDivElement>(null)
  const stopDrag = useRef<AbortController>(null)
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState<{ mode: DragMode; event: CalendarEvent } | null>(null)

  useEffect(() => () => stopDrag.current?.abort(), [])

  function dayAt(x: number, y: number): Day {
    const rows = [...grid.current!.children].map((row) => row.getBoundingClientRect())
    const below = rows.findIndex((r) => y < r.bottom)
    const row = below < 0 ? rows.length - 1 : below
    const { left, width } = rows[row]!
    const column = Math.min(6, Math.max(0, Math.floor(((x - left) / width) * 7)))
    return weeks[row]! + column
  }

  function beginDrag(e: PointerEvent, mode: DragMode, source?: CalendarEvent) {
    if (e.button !== 0 || !e.isPrimary) return
    e.stopPropagation()

    const { pointerId } = e
    const origin = dayAt(e.clientX, e.clientY)
    const event = source ?? draftFor(origin, origin)
    let current = event
    let lastDay = origin

    const controller = new AbortController()
    stopDrag.current?.abort()
    stopDrag.current = controller
    const { signal } = controller
    const finish = () => {
      controller.abort()
      setDrag(null)
    }

    suppressClick.current = false
    if (mode === 'create') setDrag({ mode, event })

    window.addEventListener(
      'pointermove',
      (move) => {
        if (move.pointerId !== pointerId) return
        const day = dayAt(move.clientX, move.clientY)
        if (day === lastDay) return
        lastDay = day
        suppressClick.current = true
        current = dragged(mode, event, origin, day)
        setDrag({ mode, event: current })
      },
      { signal },
    )
    window.addEventListener(
      'pointerup',
      (up) => {
        if (up.pointerId !== pointerId) return
        finish()
        if (mode === 'create') onCreate(current)
        else if (current.start !== event.start || current.end !== event.end) onChange(current)
        // The click that ends a drag arrives right after this event.
        setTimeout(() => (suppressClick.current = false))
      },
      { signal },
    )
    window.addEventListener(
      'pointercancel',
      (cancel) => cancel.pointerId === pointerId && finish(),
      { signal },
    )
    window.addEventListener('blur', finish, { signal })
    window.addEventListener('keydown', (key) => key.key === 'Escape' && finish(), { signal })
  }

  const shown = drag
    ? drag.mode === 'create'
      ? [...events, drag.event]
      : events.map((e) => (e.id === drag.event.id ? drag.event : e))
    : events

  function renderBar({ event, column, span, lane, startsHere, endsHere }: Segment) {
    const color = resolveColor(event.color, colors)
    const title = event.title || 'Untitled'
    const range =
      event.start === event.end
        ? longLabel(event.start)
        : `${longLabel(event.start)} to ${longLabel(event.end)}`
    const style: CSSProperties = {
      gridColumn: `${column + 1} / span ${span}`,
      gridRow: lane + 1,
      background: color,
      color: inkFor(color),
    }
    return (
      <button
        key={event.id}
        type="button"
        className="bar"
        data-event={event.id}
        data-start={startsHere || undefined}
        data-end={endsHere || undefined}
        data-active={drag?.event.id === event.id || undefined}
        aria-label={`${title}, ${range}`}
        style={style}
        onPointerDown={(e) => beginDrag(e, 'move', event)}
        onClick={() => suppressClick.current || onOpen(event)}
      >
        {startsHere && (
          <i className="handle" data-side="start" onPointerDown={(e) => beginDrag(e, 'start', event)} />
        )}
        <span className="bar-title">{title}</span>
        {endsHere && (
          <i className="handle" data-side="end" onPointerDown={(e) => beginDrag(e, 'end', event)} />
        )}
      </button>
    )
  }

  return (
    <div className="month">
      <div className="weekdays" aria-hidden>
        {WEEKDAYS.map((name) => (
          <span key={name}>{name}</span>
        ))}
      </div>
      <div
        ref={grid}
        className="grid"
        data-drag={drag?.mode}
        onPointerDown={(e) => beginDrag(e, 'create')}
      >
        {weeks.map((weekStart) => {
          const { segments, lanes } = layoutWeek(shown, weekStart)
          return (
            <div key={weekStart} className="week" style={{ '--lanes': lanes } as CSSProperties}>
              {WEEKDAYS.map((name, i) => {
                const day = weekStart + i
                return (
                  <div key={name} className="cell" data-outside={monthOf(day) !== month || undefined}>
                    <time
                      className="date"
                      aria-label={longLabel(day)}
                      aria-current={day === today ? 'date' : undefined}
                    >
                      {dayOfMonth(day)}
                    </time>
                  </div>
                )
              })}
              <div className="bars">{segments.map(renderBar)}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
