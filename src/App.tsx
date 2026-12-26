import { useEffect, useRef, useState } from 'react'
import { CalendarGrid, type GridHandle } from './CalendarGrid'
import { EventEditor } from './EventEditor'
import { Settings } from './Settings'
import { inkFor } from './colors'
import {
  STORAGE_KEY,
  deserialize,
  load,
  newId,
  paletteColors,
  save,
  serialize,
  type CalendarData,
  type CalendarEvent,
} from './data'
import { firstOfMonth, formatDay, monthLabel, monthOf, today as getToday, type Day } from './dates'
import { insertEvent } from './layout'

interface Notice {
  text: string
  /** State to go back to when Undo is pressed. */
  undo?: CalendarData
}

export function App() {
  const [data, setData] = useState(load)
  const [today, setToday] = useState(getToday)
  const [month, setMonth] = useState(() => monthOf(getToday()))
  const [editor, setEditor] = useState<{ draft: CalendarEvent; isNew: boolean } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)

  const grid = useRef<GridHandle>(null)

  const colors = paletteColors(data)
  const accent = colors[data.activeSlot]!

  useEffect(() => {
    if (!save(data)) setNotice({ text: 'Couldn’t save in this browser. Export a copy to keep it.' })
  }, [data])

  // Follow changes made in another tab, so neither overwrites the other.
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return
      setData(load())
      setNotice(null)
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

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
  function update(patch: Partial<CalendarData>) {
    setData({ ...data, ...patch })
    setNotice(null)
  }

  const putEvent = (event: CalendarEvent) =>
    update({
      events: data.events.some((e) => e.id === event.id)
        ? data.events.map((e) => (e.id === event.id ? event : e))
        : insertEvent(data.events, event),
    })

  const draftFor = (start: Day, end: Day): CalendarEvent => ({
    id: newId(),
    title: '',
    start,
    end,
    color: data.activeSlot,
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
    putEvent(event)
    setEditor(null)
    grid.current!.reveal(event.start, event.end, true)
  }

  function deleteEvent() {
    if (!editor) return
    update({ events: data.events.filter((e) => e.id !== editor.draft.id) })
    setNotice({ text: 'Event deleted', undo: data })
    setEditor(null)
  }

  async function importFile(file: File) {
    setSettingsOpen(false)
    try {
      const { data: incoming, skipped } = deserialize(await file.text())
      // Merge by id: nothing already in the calendar is lost, and the file's order is kept.
      const ids = new Set(incoming.events.map((e) => e.id))
      const others = data.events.filter((e) => !ids.has(e.id))
      setData({ ...incoming, events: [...others, ...incoming.events] })
      const count = incoming.events.length
      setNotice({
        text: `${count} ${count === 1 ? 'event' : 'events'} imported${skipped ? `, ${skipped} unreadable` : ''}`,
        undo: data,
      })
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
      ? insertEvent(data.events, editor.draft)
      : data.events.map((e) => (e.id === editor.draft.id ? editor.draft : e))

  return (
    <main className="calendar">
      <header>
        <h1 aria-live="polite">{monthLabel(month)}</h1>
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
        colors={colors}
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
              aria-pressed={data.activeSlot === slot}
              onClick={() => update({ activeSlot: slot })}
            />
          ))}
        </div>
        <div className="notice" role="status">
          {notice?.text}
          {notice?.undo && (
            <button type="button" className="text-button strong" onClick={() => update(notice.undo!)}>
              Undo
            </button>
          )}
        </div>
        <button type="button" className="text-button palette-button" onClick={() => setSettingsOpen(true)}>
          {data.palette} palette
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
          colors={colors}
          onDraft={(draft) => setEditor({ ...editor, draft })}
          onSave={saveEditor}
          onCancel={() => setEditor(null)}
          onDelete={deleteEvent}
        />
      )}
      {settingsOpen && (
        <Settings
          data={data}
          onPalette={(palette) => update({ palette })}
          onCustomColors={(customColors) => update({ customColors })}
          onImport={importFile}
          onExport={exportFile}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </main>
  )
}
