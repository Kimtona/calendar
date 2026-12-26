import { useState } from 'react'
import { HexInput } from './HexInput'
import { Pick } from './Pick'
import { Popover } from './Popover'
import { ALL, ME, newId, type CalendarEvent, type Mode } from './data'

const NAME_LENGTH = 30

interface Props {
  modes: Mode[]
  events: CalendarEvent[]
  /** A mode id, or ALL. */
  current: string
  /** A new mode starts with this one's palette. */
  template: Mode
  /** Colours offered for the dot. */
  colors: readonly string[]
  onSelect: (id: string) => void
  onSave: (mode: Mode) => void
  /** Moves the mode's events to another mode, or deletes them when `moveTo` is null. */
  onDelete: (mode: Mode, moveTo: string | null) => void
  onClose: () => void
}

type Page =
  | { name: 'list' }
  | { name: 'edit'; draft: Mode; isNew: boolean }
  | { name: 'delete'; mode: Mode; moveTo: string }

export function ModeMenu(props: Props) {
  const { modes, events, current, template, colors, onSelect, onSave, onDelete, onClose } = props
  const [page, setPage] = useState<Page>({ name: 'list' })

  function addMode() {
    const used = new Set(modes.map((m) => m.color))
    const color = colors.find((c) => !used.has(c)) ?? colors[modes.length % colors.length]!
    const draft = { ...template, id: newId(), name: '', color, activeSlot: 0 }
    setPage({ name: 'edit', draft, isNew: true })
  }

  function saveDraft() {
    if (page.name !== 'edit') return
    const name = page.draft.name.trim() || modes.find((m) => m.id === page.draft.id)?.name
    if (name) onSave({ ...page.draft, name })
    onClose()
  }

  function askToDelete(mode: Mode) {
    if (events.some((e) => e.mode === mode.id)) setPage({ name: 'delete', mode, moveTo: ME })
    else onDelete(mode, null)
  }

  function option(id: string, name: string, color?: string) {
    return (
      <button
        type="button"
        className="palette-option"
        aria-pressed={current === id}
        onClick={() => onSelect(id)}
      >
        <span className="mode-name">
          <i className="dot" style={{ background: color }} />
          <span>{name}</span>
        </span>
      </button>
    )
  }

  function renderPage() {
    if (page.name === 'edit') {
      const { draft, isNew } = page
      const setDraft = (patch: Partial<Mode>) =>
        setPage({ ...page, draft: { ...draft, ...patch } })
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            saveDraft()
          }}
        >
          <input
            className="title-input"
            aria-label="Mode name"
            placeholder="Mode name"
            autoFocus
            autoComplete="off"
            maxLength={NAME_LENGTH}
            value={draft.name}
            onChange={(e) => setDraft({ name: e.target.value })}
          />
          <div className="rows">
            <div className="row">
              <div className="swatches" role="group" aria-label="Mode color">
                {colors.map((color, i) => (
                  <button
                    key={i}
                    type="button"
                    className="swatch"
                    style={{ background: color }}
                    aria-label={`Color ${i + 1}, ${color}`}
                    aria-pressed={draft.color === color}
                    onClick={() => setDraft({ color })}
                  />
                ))}
              </div>
              <HexInput label="HEX color" value={draft.color} onChange={(color) => setDraft({ color })} />
            </div>
          </div>
          <div className="actions">
            {isNew || draft.id === ME ? (
              <button type="button" className="text-button" onClick={() => setPage({ name: 'list' })}>
                Cancel
              </button>
            ) : (
              <button type="button" className="text-button" onClick={() => askToDelete(modes.find((m) => m.id === draft.id)!)}>
                Delete
              </button>
            )}
            <button type="submit" className="text-button strong">
              {isNew ? 'Add' : 'Done'}
            </button>
          </div>
        </form>
      )
    }

    if (page.name === 'delete') {
      const { mode, moveTo } = page
      const count = events.filter((e) => e.mode === mode.id).length
      const others = modes.filter((m) => m.id !== mode.id)
      return (
        <div>
          <h2>Delete {mode.name}?</h2>
          <div className="rows">
            <label className="row">
              <span>{count === 1 ? '1 event' : `${count} events`}</span>
              <Pick
                label="What happens to its events"
                value={moveTo}
                options={[
                  ...others.map((m) => ({ value: m.id, label: `Move to ${m.name}`, color: m.color })),
                  // ALL is never a mode, so it can stand for "no mode" here.
                  { value: ALL, label: 'Delete them too' },
                ]}
                onChange={(value) => setPage({ ...page, moveTo: value })}
              />
            </label>
          </div>
          <div className="actions">
            <button type="button" className="text-button" onClick={() => setPage({ name: 'list' })}>
              Cancel
            </button>
            <button
              type="button"
              className="text-button strong"
              onClick={() => onDelete(mode, moveTo === ALL ? null : moveTo)}
            >
              Delete
            </button>
          </div>
        </div>
      )
    }

    return (
      <div>
        <div className="mode-list" role="group" aria-label="Mode">
          {option(ALL, 'All')}
          {modes.map((mode) => (
            <div key={mode.id} className="mode-row">
              {option(mode.id, mode.name, mode.color)}
              <button
                type="button"
                className="icon-button"
                aria-label={`Edit ${mode.name}`}
                onClick={() => setPage({ name: 'edit', draft: mode, isNew: false })}
              >
                <svg viewBox="0 0 16 16" aria-hidden>
                  <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" />
                </svg>
              </button>
            </div>
          ))}
        </div>
        <div className="actions">
          <button type="button" className="text-button" onClick={addMode}>
            + New mode
          </button>
        </div>
      </div>
    )
  }

  return (
    <Popover
      label="Mode"
      anchor=".mode-button"
      align="end"
      onEscape={() => (page.name === 'list' ? onClose() : setPage({ name: 'list' }))}
      onDismiss={page.name === 'edit' ? saveDraft : onClose}
    >
      {renderPage()}
    </Popover>
  )
}
