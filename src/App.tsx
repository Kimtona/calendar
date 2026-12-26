import { useEffect, useState } from 'react'
import { EventEditor } from './EventEditor'
import { MonthGrid } from './MonthGrid'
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
import { firstOfMonth, formatDay, monthLabel, monthOf, today as getToday, weeksOf, type Day } from './dates'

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
        : [...data.events, event],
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
    setEditor({ draft: draftFor(day, day), isNew: true })
  }

  function saveEditor() {
    if (!editor) return
    const event = { ...editor.draft, title: editor.draft.title.trim() }
    putEvent(event)
    setEditor(null)
    // Show the event if its new dates are off screen.
    const weeks = weeksOf(month)
    if (event.end < weeks[0]! || event.start > weeks.at(-1)! + 6) setMonth(monthOf(event.start))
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
      // Merge by id: nothing already in the calendar is lost.
      const events = new Map([...data.events, ...incoming.events].map((e) => [e.id, e]))
      setData({ ...incoming, events: [...events.values()] })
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
      ? [...data.events, editor.draft]
      : data.events.map((e) => (e.id === editor.draft.id ? editor.draft : e))

  return (
    <main className="calendar">
      <header>
        <h1 aria-live="polite">{monthLabel(month)}</h1>
        <nav aria-label="Month">
          <button type="button" className="icon-button" aria-label="Previous month" onClick={() => setMonth(month - 1)}>
            <svg viewBox="0 0 16 16"><path d="M10 3 5 8l5 5" /></svg>
          </button>
          <button type="button" className="text-button" onClick={() => setMonth(monthOf(today))}>
            Today
          </button>
          <button type="button" className="icon-button" aria-label="Next month" onClick={() => setMonth(month + 1)}>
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

      <MonthGrid
        month={month}
        today={today}
        events={events}
        colors={colors}
        draftFor={draftFor}
        onCreate={(draft) => setEditor({ draft, isNew: true })}
        onChange={putEvent}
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
