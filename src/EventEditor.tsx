import { useState } from 'react'
import { HexInput } from './HexInput'
import { NoteInput } from './NoteInput'
import { ModePick } from './ModePick'
import { Popover } from './Popover'
import {
  clampDay,
  daysOf,
  hasNotes,
  isShared,
  resolveColor,
  takes,
  type CalendarEvent,
  type Mode,
} from './data'
import { formatDay, parseDay } from './dates'

interface Props {
  draft: CalendarEvent
  isNew: boolean
  /** Its mode only allows viewing, or it reaches beyond the days that are shared. */
  readOnly: boolean
  /** Ids of the modes it is in, and of those where nobody has to be told that it will be. */
  chosen: string[]
  expected: string[]
  modes: Mode[]
  colors: readonly string[]
  /**
   * What the event can be taken out of without deleting it: the mode or selection on screen,
   * unless it is in no other mode.
   */
  removeFrom?: string
  /** False in a selection, where an event can only be taken out. */
  canDelete: boolean
  onModes: (chosen: string[]) => void
  onDraft: (draft: CalendarEvent) => void
  onSave: () => void
  onCancel: () => void
  onRemove: () => void
  onDelete: () => void
}

export function EventEditor(props: Props) {
  const { draft, isNew, readOnly, chosen, expected, modes, colors, removeFrom, canDelete } = props
  const { onModes, onDraft, onSave, onCancel, onRemove, onDelete } = props
  const mode = modes.find((m) => m.id === draft.mode)
  const days = mode ? daysOf(mode) : null

  // Raw text, because date inputs report half-typed values such as year 0002.
  const [start, setStart] = useState(formatDay(draft.start))
  const [end, setEnd] = useState(formatDay(draft.end))

  function changeDates(nextStart: string, nextEnd: string) {
    setStart(nextStart)
    setEnd(nextEnd)
    const from = parseDay(nextStart)
    const to = parseDay(nextEnd)
    if (from === null || to === null) return
    const first = clampDay(from, days)
    onDraft({ ...draft, start: first, end: Math.max(first, clampDay(to, days)) })
  }

  // Once a field is left, show the dates that will actually be saved.
  function settleDates() {
    setStart(formatDay(draft.start))
    setEnd(formatDay(draft.end))
  }

  // A mode that would not take the event as it is, note and all, is no choice.
  const choices = modes.filter((m) => m === mode || (!readOnly && takes(m, draft)))
  // Those that others get to see it in because of a choice made here.
  const revealed = readOnly
    ? []
    : modes.filter((m) => isShared(m) && chosen.includes(m.id) && !expected.includes(m.id)).map((m) => m.name)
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
          maxLength={300}
          autoFocus={!readOnly}
          readOnly={readOnly}
          autoComplete="off"
          value={draft.title}
          onChange={(e) => onDraft({ ...draft, title: e.target.value })}
        />
        {mode && hasNotes(mode) && (
          <NoteInput
            value={draft.note ?? ''}
            onChange={(note) => onDraft({ ...draft, note })}
            readOnly={readOnly}
            onSubmit={readOnly ? onCancel : onSave}
          />
        )}
        <div className="rows">
          <label className="row">
            <span>Starts</span>
            <input
              type="date"
              value={start}
              disabled={readOnly}
              min={days ? formatDay(days.first) : undefined}
              max={days ? formatDay(days.last) : '9999-12-31'}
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
              max={days ? formatDay(days.last) : '9999-12-31'}
              onChange={(e) => changeDates(start, e.target.value)}
              onBlur={settleDates}
            />
          </label>
          {choices.length > 1 && (
            <div className="row">
              <span>Mode</span>
              <ModePick modes={choices} chosen={chosen} onChange={onModes} />
            </div>
          )}
          {draft.cut && <p className="hint">It goes on beyond the shared dates, so it can’t be changed here.</p>}
          {revealed.length > 0 && (
            <p className="hint">
              {revealed.join(', ')} {revealed.length === 1 ? 'is' : 'are'} shared, so others can see this event.
            </p>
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
            <>
              {removeFrom && (
                <button type="button" className="text-button remove-button" onClick={onRemove}>
                  <span>{canDelete ? `Remove from ${removeFrom}` : 'Remove'}</span>
                </button>
              )}
              {canDelete && (
                <button type="button" className="text-button" onClick={onDelete}>
                  Delete
                </button>
              )}
            </>
          )}
          <button type="submit" className="text-button strong">
            {isNew ? 'Add' : 'Done'}
          </button>
        </div>
      </form>
    </Popover>
  )
}
