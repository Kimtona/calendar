import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type Ref,
} from 'react'
import { buildAxis, weekIndexOf, weekStartAt, type Axis, type Metrics } from './axis'
import { inkFor } from './colors'
import { clampDay, type CalendarEvent, type Days } from './data'
import {
  dayOfMonth,
  firstOfMonth,
  longLabel,
  monthOf,
  shortMonth,
  type Day,
  type Month,
} from './dates'
import { insertEvent, layoutWeek, place, type Segment } from './layout'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const WEEKS_IN_VIEW = 5
const MIN_ROW = 88
/** How far a bar must travel before its direction decides what the drag does. */
const SLOP = 5
const HOLD_MS = 350
const EDGE = 24

type Change = (events: CalendarEvent[]) => CalendarEvent[]
type Grip = 'create' | 'bar' | 'start' | 'end'

interface Drag {
  id: string
  mode: 'create' | 'move' | 'reorder' | 'resize' | 'held'
  change: Change
}

export interface GridHandle {
  /** Puts the week of today at the top. */
  goToToday: () => void
  /** Moves by whole months. */
  step: (months: number) => void
  /** Scrolls only if none of these days is on screen. */
  reveal: (start: Day, end: Day, smooth?: boolean) => void
}

interface Props {
  ref: Ref<GridHandle>
  month: Month
  today: Day
  events: CalendarEvent[]
  /** Changes apply to all events; only those in view are drawn. */
  inView: (event: CalendarEvent) => boolean
  colorOf: (event: CalendarEvent) => string
  /** Whether an event may be dragged; without one, whether new events can be made. */
  canEdit: (event?: CalendarEvent) => boolean
  /** The days that are shared with us, if that is not all. The others are only drawn. */
  days: Days | null
  /** The days an event has to stay within; without one, a new event. */
  limits: (event?: CalendarEvent) => Days | null
  /** Builds the event shown while a new range is being dragged. */
  draftFor: (start: Day, end: Day) => CalendarEvent
  onMonth: (month: Month) => void
  onCreate: (draft: CalendarEvent) => void
  onChange: (change: Change) => void
  onOpen: (event: CalendarEvent) => void
  /** While events are being chosen: whether this one is, or null if it cannot be. */
  picked?: (event: CalendarEvent) => boolean | null
}

const unchanged: Change = (events) => events

const replace =
  (event: CalendarEvent): Change =>
  (events) =>
    events.map((e) => (e.id === event.id ? { ...e, start: event.start, end: event.end } : e))

export function CalendarGrid(props: Props) {
  const { ref, month, today, events, inView } = props
  const scroller = useRef<HTMLDivElement>(null)
  const [metrics, setMetrics] = useState<Metrics | null>(null)
  const [range, setRange] = useState({ first: 0, last: -1 })
  const [drag, setDrag] = useState<Drag | null>(null)

  const shown = useMemo(
    () => (drag ? drag.change(events) : events).filter(inView),
    [drag, events, inView],
  )
  const axis = useMemo(() => metrics && buildAxis(shown, metrics), [shown, metrics])

  // Gestures outlive renders, so they read the current values from here.
  const live = useRef({ props, axis })
  useLayoutEffect(() => {
    live.current = { props, axis }
  })

  // ---- Scrolling ----

  /** The week at the top edge, kept in place when heights above it change. */
  const anchor = useRef<{ index: number; offset: number } | null>(null)
  /**
   * Where we last scrolled to restore the anchor. Until the user scrolls on, the anchor
   * is left alone, so switching modes back and forth ends exactly where it began.
   */
  const restored = useRef<number | null>(null)
  /** Where a button is taking us, or has taken us; it also names the month until the user scrolls on. */
  const target = useRef<{ month: Month; top: number; reached?: boolean } | null>(null)
  const lastScroll = useRef(0)

  function sync(axis: Axis) {
    const top = scroller.current!.scrollTop
    const { viewport } = axis.metrics
    if (restored.current === null || Math.abs(top - restored.current) >= 2) {
      const index = axis.indexAt(top)
      anchor.current = { index, offset: top - axis.topOf(index) }
      restored.current = null
    }

    const first = axis.indexAt(top - viewport)
    const last = axis.indexAt(top + viewport * 2)
    setRange((r) => (r.first === first && r.last === last ? r : { first, last }))

    const there = target.current && Math.abs(top - target.current.top) < 2
    if (there) target.current!.reached = true
    else if (target.current?.reached) target.current = null

    // Thursday of a week just above the middle names the month.
    const middle = weekStartAt(axis.indexAt(top + viewport * 0.4)) + 3
    live.current.props.onMonth(there ? target.current!.month : monthOf(middle))
  }

  /** The user takes over from a button. What is only touched, not scrolled, keeps its month. */
  function interrupt() {
    if (!target.current?.reached) target.current = null
  }

  function scrollTo(axis: Axis, to: number, smooth: boolean) {
    const el = scroller.current!
    if (!smooth || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.scrollTop = to
    } else {
      // Far away, skip most of the way and glide through the rest.
      const glide = axis.metrics.viewport * 2
      if (Math.abs(to - el.scrollTop) > glide * 1.5) {
        el.scrollTop = to + Math.sign(el.scrollTop - to) * glide
      }
      el.scrollTo({ top: to, behavior: 'smooth' })
    }
    sync(axis)
  }

  function showWeek(axis: Axis, day: Day, smooth: boolean) {
    const top = axis.topOf(weekIndexOf(day))
    target.current = { month: monthOf(day), top }
    scrollTo(axis, top, smooth)
  }

  function showMonth(axis: Axis, month: Month, smooth: boolean, day?: Day) {
    let top = axis.topOf(weekIndexOf(firstOfMonth(month)))
    if (day !== undefined) {
      const index = weekIndexOf(day)
      top = Math.max(top, axis.topOf(index) + axis.heightOf(index) - axis.metrics.viewport)
    }
    target.current = { month, top }
    scrollTo(axis, top, smooth)
  }

  useImperativeHandle(ref, () => ({
    goToToday() {
      const { axis, props } = live.current
      if (axis) showWeek(axis, props.today, true)
    },
    step(months) {
      const { axis, props } = live.current
      // Quick repeated clicks add up even while still gliding.
      if (axis) showMonth(axis, (target.current?.month ?? props.month) + months, true)
    },
    reveal(start, end, smooth = false) {
      const { axis } = live.current
      if (!axis) return
      const top = scroller.current!.scrollTop
      const startsAt = axis.topOf(weekIndexOf(start))
      const last = weekIndexOf(end)
      const endsAt = axis.topOf(last) + axis.heightOf(last)
      const margin = axis.metrics.rowHeight / 2
      if (startsAt + margin > top + axis.metrics.viewport || endsAt - margin < top) {
        showMonth(axis, monthOf(start), smooth, start)
      }
    },
  }))

  useLayoutEffect(() => {
    const el = scroller.current!
    const measure = () => {
      const css = getComputedStyle(el)
      const size = (name: string) => parseFloat(css.getPropertyValue(name))
      const viewport = el.clientHeight
      setMetrics({
        viewport,
        // The extra pixel tucks the last line under the grid's own border.
        rowHeight: Math.max(MIN_ROW, Math.ceil((viewport + 1) / WEEKS_IN_VIEW)),
        dateHeight: size('--date-height'),
        lanePitch: size('--bar-height') + size('--bar-gap'),
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!axis) return
    const el = scroller.current!
    if (!anchor.current) {
      // Only when the calendar opens. Where today is not shared, start with the shared days.
      const day = clampDay(today, props.days)
      if (day === today) showWeek(axis, day, false)
      else showMonth(axis, monthOf(day), false, day)
      return
    }
    const { index, offset } = anchor.current
    const top = axis.topOf(index) + Math.min(offset, axis.heightOf(index) - 1)
    if (Math.abs(top - el.scrollTop) >= 1) {
      if (target.current) target.current.top += top - el.scrollTop
      el.scrollTop = top
      restored.current = el.scrollTop
    }
    sync(axis)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when positions change
  }, [axis])

  // ---- Dragging ----

  const stopDrag = useRef<AbortController>(null)
  const suppressClick = useRef(false)
  const held = useRef(false)

  useEffect(() => {
    // A bar held on a touch screen is being dragged, so the page must not scroll.
    const el = scroller.current!
    const block = (e: TouchEvent) => held.current && e.cancelable && e.preventDefault()
    el.addEventListener('touchmove', block, { passive: false })
    return () => {
      el.removeEventListener('touchmove', block)
      stopDrag.current?.abort()
    }
  }, [])

  function beginDrag(e: PointerEvent, grip: Grip, source?: CalendarEvent) {
    if (e.button !== 0 || !e.isPrimary) return
    e.stopPropagation()
    suppressClick.current = false
    if (!props.canEdit(source)) return
    interrupt()
    const touch = e.pointerType === 'touch'
    // A tap that stops a moving calendar is not a request for a new event.
    if (touch && grip === 'create' && performance.now() - lastScroll.current < 150) return

    const el = scroller.current!
    const { pointerId, clientX: startX, clientY: startY } = e
    let x = startX
    let y = startY

    const contentY = () => {
      const { top } = el.getBoundingClientRect()
      const inside = Math.min(Math.max(y - top - el.clientTop, 0), el.clientHeight - 1)
      return inside + el.scrollTop
    }
    const pointedDay = (): Day => {
      const { left } = el.getBoundingClientRect()
      const column = Math.floor(((x - left - el.clientLeft) / el.clientWidth) * 7)
      return weekStartAt(live.current.axis!.indexAt(contentY())) + Math.min(6, Math.max(0, column))
    }

    const limits = props.limits(source)
    const origin = pointedDay()
    if (grip === 'create' && clampDay(origin, limits) !== origin) return
    const event = source ?? props.draftFor(origin, origin)

    // Reordering compares the pointer with the week as it looked at the start.
    const startAxis = live.current.axis!
    const week = startAxis.indexAt(contentY())
    const segments = layoutWeek(startAxis.eventsIn(week), weekStartAt(week))
    const own = segments.find((s) => s.event.id === event.id)
    const barsTop = startAxis.topOf(week) + startAxis.metrics.dateHeight

    let mode: Drag['mode'] | null = null
    let change: Change = unchanged
    let created = event
    let lastKey = grip === 'create' && !touch ? null : `day ${origin}`

    const show = (next: Drag['mode'], nextChange: Change) => {
      mode = next
      change = nextChange
      suppressClick.current = true
      setDrag({ id: event.id, mode, change })
    }

    function reorderTo(lane: number): Change {
      if (!own || lane === own.lane) return unchanged
      const above = new Set<string>()
      const below = new Set<string>()
      for (const s of segments) {
        if (s === own || s.column >= own.column + own.span || own.column >= s.column + s.span) continue
        const goesAbove = lane > own.lane ? s.lane <= lane : s.lane < lane
        ;(goesAbove ? above : below).add(s.event.id)
      }
      return (events) => {
        const current = events.find((e) => e.id === event.id)
        return current ? place(events, current, above, below) : events
      }
    }

    function update() {
      if (grip === 'bar' && (mode === null || mode === 'held')) {
        const dx = Math.abs(x - startX)
        const dy = Math.abs(y - startY)
        if (Math.max(dx, dy) < SLOP) return
        if (dx >= dy) show('move', unchanged)
        else if (touch && !held.current) return // the browser is about to scroll
        else show('reorder', unchanged)
      }

      if (mode === 'reorder') {
        const lane = Math.max(0, Math.floor((contentY() - barsTop) / startAxis.metrics.lanePitch))
        const key = `lane ${lane}`
        if (key === lastKey) return
        lastKey = key
        show('reorder', reorderTo(lane))
        return
      }

      const pointed = pointedDay()
      const day = grip === 'bar' ? pointed : clampDay(pointed, limits)
      const key = `day ${day}`
      if (key === lastKey) return
      lastKey = key
      if (grip === 'create') {
        created = { ...event, start: Math.min(origin, day), end: Math.max(origin, day) }
        show('create', (events) => insertEvent(events, created, live.current.props.inView))
      } else if (grip === 'bar') {
        const by = !limits
          ? day - origin
          : Math.min(limits.last - event.end, Math.max(limits.first - event.start, day - origin))
        show('move', by ? replace({ ...event, start: event.start + by, end: event.end + by }) : unchanged)
      } else {
        const next =
          grip === 'start'
            ? { ...event, start: Math.min(day, event.end) }
            : { ...event, end: Math.max(day, event.start) }
        const same = next.start === event.start && next.end === event.end
        show('resize', same ? unchanged : replace(next))
      }
    }

    // Dragging against the top or bottom edge brings in more weeks.
    let frame = 0
    function edgeScroll() {
      frame = requestAnimationFrame(edgeScroll)
      if (mode === null || mode === 'reorder' || mode === 'held') return
      const { top, bottom } = el.getBoundingClientRect()
      const up = y < startY - EDGE ? Math.max(0, top + EDGE - y) : 0
      const down = y > startY + EDGE ? Math.max(0, y - bottom + EDGE) : 0
      if (up || down) el.scrollTop += Math.min(8, Math.ceil(down / 4)) - Math.min(8, Math.ceil(up / 4))
    }

    const controller = new AbortController()
    stopDrag.current?.abort()
    stopDrag.current = controller
    const { signal } = controller
    const finish = () => controller.abort()
    suppressClick.current = false
    frame = requestAnimationFrame(edgeScroll)

    const hold = setTimeout(() => {
      if (!touch || grip !== 'bar' || mode !== null) return
      held.current = true
      show('held', unchanged)
    }, HOLD_MS)

    signal.addEventListener('abort', () => {
      cancelAnimationFrame(frame)
      clearTimeout(hold)
      held.current = false
      setDrag(null)
    })
    // The click that ends a drag arrives right after pointerup, even when Escape
    // has already cancelled the drag, so this outlives the other listeners.
    const release = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointerId) return
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      setTimeout(() => (suppressClick.current = false))
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    window.addEventListener(
      'pointermove',
      (move) => {
        if (move.pointerId !== pointerId) return
        x = move.clientX
        y = move.clientY
        update()
      },
      { signal },
    )
    // The calendar can also move under a still pointer.
    el.addEventListener('scroll', () => mode !== null && update(), { signal })
    window.addEventListener(
      'pointerup',
      (up) => {
        if (up.pointerId !== pointerId) return
        finish()
        if (grip === 'create') live.current.props.onCreate(created)
        else if (change !== unchanged) live.current.props.onChange(change)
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

    // A mouse press shows the new event at once; a touch may still become a scroll.
    if (grip === 'create' && !touch) update()
  }

  // ---- Rendering ----

  function renderBar({ event, column, span, lane, startsHere, endsHere }: Segment) {
    const color = props.colorOf(event)
    const locked = !props.canEdit(event)
    const picked = props.picked?.(event)
    const title = event.title || 'Untitled'
    const dates =
      event.start === event.end
        ? longLabel(event.start)
        : `${longLabel(event.start)} to ${longLabel(event.end)}`
    const style = {
      gridColumn: `${column + 1} / span ${span}`,
      '--lane': lane,
      background: color,
      color: inkFor(color),
    } as CSSProperties
    return (
      <button
        key={event.id}
        type="button"
        className="bar"
        data-event={event.id}
        data-start={startsHere || undefined}
        data-end={endsHere || undefined}
        data-locked={locked || undefined}
        data-active={drag?.id === event.id || undefined}
        data-picked={picked === null ? 'never' : picked}
        aria-pressed={picked ?? undefined}
        aria-label={`${title}, ${dates}`}
        style={style}
        onPointerDown={(e) => beginDrag(e, 'bar', event)}
        onClick={() => suppressClick.current || props.onOpen(event)}
      >
        {startsHere && !locked && (
          <i className="handle" data-side="start" onPointerDown={(e) => beginDrag(e, 'start', event)} />
        )}
        {picked && startsHere && (
          <svg className="check" viewBox="0 0 16 16" aria-hidden>
            <path d="m3.5 8.5 3 3 6-6.5" />
          </svg>
        )}
        <span className="bar-title">{title}</span>
        {endsHere && !locked && (
          <i className="handle" data-side="end" onPointerDown={(e) => beginDrag(e, 'end', event)} />
        )}
      </button>
    )
  }

  function renderWeek(axis: Axis, index: number) {
    const weekStart = weekStartAt(index)
    return (
      <div key={index} className="week" style={{ top: axis.topOf(index), height: axis.heightOf(index) }}>
        {WEEKDAYS.map((name, i) => {
          const day = weekStart + i
          const date = dayOfMonth(day)
          return (
            <div
              key={name}
              className="cell"
              data-outside={monthOf(day) !== month || undefined}
              data-disabled={clampDay(day, props.days) !== day || undefined}
              data-month-edge={date === 1 ? 'first' : date <= 7 ? 'top' : undefined}
            >
              <time
                className="date"
                aria-label={longLabel(day)}
                aria-current={day === today ? 'date' : undefined}
              >
                {date === 1 ? `${shortMonth(day)} 1` : date}
              </time>
            </div>
          )
        })}
        <div className="bars">{layoutWeek(axis.eventsIn(index), weekStart).map(renderBar)}</div>
      </div>
    )
  }

  const weeks = []
  if (axis) for (let i = range.first; i <= range.last; i++) weeks.push(renderWeek(axis, i))

  return (
    <div className="month">
      <div className="weekdays" aria-hidden>
        {WEEKDAYS.map((name) => (
          <span key={name}>{name}</span>
        ))}
      </div>
      <div
        ref={scroller}
        className="grid"
        data-drag={drag?.mode}
        onPointerDown={(e) => beginDrag(e, 'create')}
        onContextMenu={(e) => held.current && e.preventDefault()}
        onWheel={interrupt}
        onScroll={() => {
          lastScroll.current = performance.now()
          if (axis) sync(axis)
        }}
      >
        <div className="weeks" style={{ height: axis?.height }}>
          {weeks}
        </div>
      </div>
    </div>
  )
}
