import { useState } from 'react'
import { HexInput } from './HexInput'
import { NoteInput } from './NoteInput'
import { Pick } from './Pick'
import { Popover } from './Popover'
import { canEdit, moveToMode, resolveColor, type CalendarEvent, type Mode } from './data'
import { formatDay, parseDay } from './dates'

interface Props {
  draft: CalendarEvent
  isNew: boolean
  /** Its mode only allows viewing. */
  readOnly: boolean
  /** The mode it is saved in, or null if it is new and the current view does not tell. */
  savedIn: string | null
  modes: Mode[]
  colors: readonly string[]
  onDraft: (draft: CalendarEvent) => void
  onSave: () => void
  onCancel: () => void
  onDelete: () => void
}

export function EventEditor({ draft, isNew, readOnly, savedIn, modes, colors, onDraft, onSave, onCancel, onDelete }: Props) {
  // Raw text, because date inputs report half-typed values such as year 0002.
  const [start, setStart] = useState(formatDay(draft.start))
  const [end, setEnd] = useState(formatDay(draft.end))

  function changeDates(nextStart: string, nextEnd: string) {
    setStart(nextStart)
    setEnd(nextEnd)
    const from = parseDay(nextStart)
    const to = parseDay(nextEnd)
    if (from !== null && to !== null) onDraft({ ...draft, start: from, end: Math.max(from, to) })
  }

  // Once a field is left, show the dates that will actually be saved.
  function settleDates() {
    setStart(formatDay(draft.start))
    setEnd(formatDay(draft.end))
  }

  function changeMode(id: string) {
    const find = (id: string) => modes.find((m) => m.id === id)!
    onDraft(moveToMode(draft, find(draft.mode), find(id)))
  }

  const mode = modes.find((m) => m.id === draft.mode)
  const choices = readOnly ? modes.filter((m) => m === mode) : modes.filter(canEdit)
  const isBlank = !draft.title.trim() && !draft.note?.trim()

  return (
    <Popover
      label={isNew ? 'New event' : readOnly ? 'Event' : 'Edit event'}
      anchor={`[data-event="${CSS.escape(draft.id)}"]`}
      onEscape={onCancel}
      // Clicking away keeps the work, except for a new event with nothing in it.
      onDismiss={readOnly || (isNew && isBlank) ? onCancel : onSave}
    >
      <form
        className="editor"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (readOnly) onCancel()
          else onSave()
        }}
      >
        <input
          className="title-input"
          aria-label="Title"
          placeholder="Title"
          autoFocus={!readOnly}
          readOnly={readOnly}
          autoComplete="off"
          value={draft.title}
          onChange={(e) => onDraft({ ...draft, title: e.target.value })}
        />
        <NoteInput
          value={draft.note ?? ''}
          onChange={(note) => onDraft({ ...draft, note })}
          readOnly={readOnly}
          onSubmit={readOnly ? onCancel : onSave}
        />
        <div className="rows">
          <label className="row">
            <span>Starts</span>
            <input
              type="date"
              value={start}
              disabled={readOnly}
              max="9999-12-31"
              onChange={(e) => changeDates(e.target.value, end)}
              onBlur={settleDates}
            />
          </label>
          <label className="row">
            <span>Ends</span>
            <input
              type="date"
              value={end}
              disabled={readOnly}
              min={start}
              max="9999-12-31"
              onChange={(e) => changeDates(start, e.target.value)}
              onBlur={settleDates}
            />
          </label>
          {choices.length > 1 && (
            <label className="row">
              <span>Mode</span>
              <Pick
                label="Mode"
                value={draft.mode}
                options={choices.map((m) => ({ value: m.id, label: m.name, color: m.color }))}
                onChange={changeMode}
              />
            </label>
          )}
          {mode?.share && !readOnly && draft.mode !== savedIn && (
            <p className="hint">Everyone in {mode.name} will see this event.</p>
          )}
          {!readOnly && (
            <div className="row">
              <div className="swatches" role="group" aria-label="Color">
                {colors.map((color, slot) => (
                  <button
                    key={slot}
                    type="button"
                    className="swatch"
                    style={{ background: color }}
                    aria-label={`Color ${slot + 1}, ${color}`}
                    aria-pressed={draft.color === slot}
                    onClick={() => onDraft({ ...draft, color: slot })}
                  />
                ))}
              </div>
              <HexInput
                label="HEX color"
                value={resolveColor(draft.color, colors)}
                onChange={(color) => onDraft({ ...draft, color })}
              />
            </div>
          )}
        </div>
        <div className="actions">
          {readOnly ? (
            <span className="text-button">View only</span>
          ) : isNew ? (
            <button type="button" className="text-button" onClick={onCancel}>
              Cancel
            </button>
          ) : (
            <button type="button" className="text-button" onClick={onDelete}>
              Delete
            </button>
          )}
          <button type="submit" className="text-button strong">
            {isNew ? 'Add' : 'Done'}
          </button>
        </div>
      </form>
    </Popover>
  )
}
