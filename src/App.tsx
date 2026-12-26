import { useCallback, useEffect, useRef, useState } from 'react'
import { CalendarGrid, type GridHandle } from './CalendarGrid'
import { EventEditor } from './EventEditor'
import { ModeMenu } from './ModeMenu'
import { Chevron } from './Pick'
import { Settings } from './Settings'
import { inkFor } from './colors'
import {
  ALL,
  ME,
  deserialize,
  mergeFile,
  moveToMode,
  newId,
  paletteColors,
  resolveColor,
  serialize,
  type CalendarData,
  type CalendarEvent,
  type Mode,
} from './data'
import { firstOfMonth, formatDay, monthLabel, monthOf, today as getToday, type Day } from './dates'
import { insertEvent } from './layout'
import { load, loadView, save, saveView, watch, type View } from './storage'

interface Notice {
  text: string
  undo?: () => void
}

export function App() {
  const [data, setData] = useState(load)
  const [view, setView] = useState(loadView)
  const [today, setToday] = useState(getToday)
  const [month, setMonth] = useState(() => monthOf(getToday()))
  const [editor, setEditor] = useState<{ draft: CalendarEvent; isNew: boolean } | null>(null)
  const [modesOpen, setModesOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)

  const grid = useRef<GridHandle>(null)

  // The mode of a view can be gone, deleted here or in another window: fall back to Me.
  const modeById = (id: string) =>
    data.modes.find((m) => m.id === id) ?? data.modes.find((m) => m.id === ME)!
  /** The mode on screen, or null for All. */
  const current = view.current === ALL ? null : modeById(view.current)
  /** Where new events go, and whose palette the footer shows. */
  const home = current ?? modeById(view.last)
  const colors = paletteColors(home)
  const accent = colors[home.activeSlot]!

  // An event being edited stays in sight even after picking another mode for it.
  const shownMode = current?.id
  const editedId = editor?.draft.id
  const inView = useCallback(
    (e: CalendarEvent) => !shownMode || e.mode === shownMode || e.id === editedId,
    [shownMode, editedId],
  )

  useEffect(() => {
    const problem = save(data)
    if (problem) setNotice({ text: problem })
  }, [data])

  useEffect(() => saveView(view), [view])

  useEffect(
    () =>
      watch((data) => {
        setData(data)
        setNotice(null)
      }),
    [],
  )

  // Keep the today marker right when the page stays open overnight.
  useEffect(() => {
    const timer = setInterval(() => setToday(getToday()), 30_000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 7000)
    return () => clearTimeout(timer)
  }, [notice])

  /** Any later change drops a pending Undo, which would otherwise revert it too. */
  function update(patch: Partial<CalendarData>, notice: Notice | null = null) {
    setData({ ...data, ...patch })
    setNotice(notice)
  }

  const undo = () => {
    setData(data)
    setNotice(null)
  }

  const updateMode = (patch: Partial<Mode>) =>
    update({ modes: data.modes.map((m) => (m === home ? { ...m, ...patch } : m)) })

  function selectMode(id: string) {
    setView({ current: id, last: id === ALL ? home.id : id })
    setModesOpen(false)
  }

  function saveMode(mode: Mode) {
    if (data.modes.some((m) => m.id === mode.id)) {
      update({ modes: data.modes.map((m) => (m.id === mode.id ? mode : m)) })
    } else {
      update({ modes: [...data.modes, mode] })
      selectMode(mode.id)
    }
  }

  function deleteMode(mode: Mode, moveTo: string | null) {
    const before: View = view
    update(
      {
        modes: data.modes.filter((m) => m.id !== mode.id),
        events: moveTo
          ? data.events.map((e) =>
              e.mode === mode.id ? moveToMode(e, mode, modeById(moveTo)) : e,
            )
          : data.events.filter((e) => e.mode !== mode.id),
      },
      {
        text: `${mode.name} deleted`,
        undo: () => {
          undo()
          setView(before)
        },
      },
    )
    // Follow the events to where they went, unless something else is on screen.
    const next = moveTo ?? ME
    if (home.id === mode.id) setView({ current: current ? next : ALL, last: next })
    setModesOpen(false)
  }

  const draftFor = (start: Day, end: Day): CalendarEvent => ({
    id: newId(),
    mode: home.id,
    title: '',
    start,
    end,
    color: home.activeSlot,
  })

  function addEvent() {
    const day = monthOf(today) === month ? today : firstOfMonth(month)
    grid.current!.reveal(day, day)
    setEditor({ draft: draftFor(day, day), isNew: true })
  }

  function saveEditor() {
    if (!editor) return
    const { note, ...draft } = editor.draft
    const event: CalendarEvent = { ...draft, title: draft.title.trim() }
    if (note?.trim()) event.note = note.trim()
    const events = editor.isNew
      ? insertEvent(data.events, event, inView)
      : data.events.map((e) => (e.id === event.id ? event : e))
    setEditor(null)
    if (!current || event.mode === current.id) {
      update({ events })
      grid.current!.reveal(event.start, event.end, true)
    } else {
      // It just left the screen, so say where it went.
      const text = `${editor.isNew ? 'Added' : 'Moved'} to ${modeById(event.mode).name}`
      update({ events }, { text, undo })
    }
  }

  function deleteEvent() {
    if (!editor) return
    update(
      { events: data.events.filter((e) => e.id !== editor.draft.id) },
      { text: 'Event deleted', undo },
    )
    setEditor(null)
  }

  async function importFile(file: File) {
    setSettingsOpen(false)
    try {
      const parsed = deserialize(await file.text())
      const merged = mergeFile(data, parsed, home)
      const ids = new Set(parsed.data.events.map((e) => e.id))
      const count = ids.size
      const skipped = parsed.skipped ? `, ${parsed.skipped} unreadable` : ''
      const before: View = view
      update(merged, {
        text: `${count} ${count === 1 ? 'event' : 'events'} imported${skipped}`,
        undo: () => {
          undo()
          setView(before)
        },
      })
      // Show everything that came in, even if it belongs to other modes.
      if (current && merged.events.some((e) => ids.has(e.id) && e.mode !== current.id)) {
        setView({ current: ALL, last: home.id })
      }
    } catch {
      setNotice({ text: 'That file isn’t a calendar export' })
    }
  }

  function exportFile() {
    const url = URL.createObjectURL(new Blob([serialize(data)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `calendar-${formatDay(getToday())}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setSettingsOpen(false)
  }

  // While editing, the grid shows the draft in place of the saved event.
  const events = !editor
    ? data.events
    : editor.isNew
      ? insertEvent(data.events, editor.draft, inView)
      : data.events.map((e) => (e.id === editor.draft.id ? editor.draft : e))

  return (
    <main className="calendar">
      <header>
        <h1 aria-live="polite">{monthLabel(month)}</h1>
        <button
          type="button"
          className="text-button mode-button"
          aria-label={`Mode: ${current?.name ?? 'All'}`}
          aria-haspopup="dialog"
          onClick={() => setModesOpen(true)}
        >
          <i className="dot" style={{ background: current?.color }} />
          <span>{current?.name ?? 'All'}</span>
          <Chevron />
        </button>
        <nav aria-label="Month">
          <button type="button" className="icon-button" aria-label="Previous month" onClick={() => grid.current!.step(-1)}>
            <svg viewBox="0 0 16 16"><path d="M10 3 5 8l5 5" /></svg>
          </button>
          <button type="button" className="text-button" onClick={() => grid.current!.goToToday()}>
            Today
          </button>
          <button type="button" className="icon-button" aria-label="Next month" onClick={() => grid.current!.step(1)}>
            <svg viewBox="0 0 16 16"><path d="m6 3 5 5-5 5" /></svg>
          </button>
        </nav>
        <button
          type="button"
          className="add-button"
          style={{ background: accent, color: inkFor(accent) }}
          onClick={addEvent}
        >
          + Event
        </button>
      </header>

      <CalendarGrid
        ref={grid}
        month={month}
        today={today}
        events={events}
        inView={inView}
        colorOf={(e) => resolveColor(e.color, paletteColors(modeById(e.mode)))}
        draftFor={draftFor}
        onMonth={setMonth}
        onCreate={(draft) => setEditor({ draft, isNew: true })}
        onChange={(change) => update({ events: change(data.events) })}
        onOpen={(event) => setEditor({ draft: event, isNew: false })}
      />

      <footer>
        <div className="swatches" role="group" aria-label="Color for new events">
          {colors.map((color, slot) => (
            <button
              key={slot}
              type="button"
              className="swatch"
              style={{ background: color }}
              title="Color for new events"
              aria-label={`Color ${slot + 1}, ${color}`}
              aria-pressed={home.activeSlot === slot}
              onClick={() => updateMode({ activeSlot: slot })}
            />
          ))}
        </div>
        <div className="notice" role="status">
          {notice?.text}
          {notice?.undo && (
            <button type="button" className="text-button strong" onClick={notice.undo}>
              Undo
            </button>
          )}
        </div>
        <button type="button" className="text-button palette-button" onClick={() => setSettingsOpen(true)}>
          {current ? (
            `${home.palette} palette`
          ) : (
            // In All, this is the mode that new events go to.
            <>
              <span className="home-name">{home.name}</span> · {home.palette}
            </>
          )}
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M2 5h6m4 0h2M2 11h2m4 0h6" />
            <circle cx="10" cy="5" r="2" />
            <circle cx="6" cy="11" r="2" />
          </svg>
        </button>
      </footer>

      {editor && (
        <EventEditor
          key={editor.draft.id}
          draft={editor.draft}
          isNew={editor.isNew}
          modes={data.modes}
          colors={paletteColors(modeById(editor.draft.mode))}
          onDraft={(draft) => setEditor({ ...editor, draft })}
          onSave={saveEditor}
          onCancel={() => setEditor(null)}
          onDelete={deleteEvent}
        />
      )}
      {modesOpen && (
        <ModeMenu
          modes={data.modes}
          events={data.events}
          current={current?.id ?? ALL}
          template={home}
          colors={colors}
          onSelect={selectMode}
          onSave={saveMode}
          onDelete={deleteMode}
          onClose={() => setModesOpen(false)}
        />
      )}
      {settingsOpen && (
        <Settings
          settings={home}
          onPalette={(palette) => updateMode({ palette })}
          onCustomColors={(customColors) => updateMode({ customColors })}
          onImport={importFile}
          onExport={exportFile}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </main>
  )
}
