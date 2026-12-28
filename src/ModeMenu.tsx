import { useState } from 'react'
import { HexInput } from './HexInput'
import { Pick } from './Pick'
import { Popover } from './Popover'
import { ALL, ME, isMine, isShared, modesOf, newId, takesAll, type CalendarEvent, type Mode, type Selection } from './data'
import { hasServer, tokenIn } from './server'

export const NAME_LENGTH = 30

interface Props {
  modes: Mode[]
  events: CalendarEvent[]
  selections: Selection[]
  /** The id of a mode or selection, or ALL. */
  current: string
  /** While events are being chosen, it is only for looking around. */
  lookOnly: boolean
  /** A new mode starts with this one's palette. */
  template: Mode
  /** Colours offered for the dot. */
  colors: readonly string[]
  onSelect: (id: string) => void
  onSave: (mode: Mode) => void
  /** Moves the mode's events to another mode, or deletes them when `moveTo` is null. */
  onDelete: (mode: Mode, moveTo: string | null) => void
  onLeave: (mode: Mode) => void
  onSaveSelection: (selection: Selection) => void
  onDeleteSelection: (selection: Selection) => void
  /** A share link was entered in place of a name. */
  onLink: (token: string) => void
  onClose: () => void
}

type Page =
  | { name: 'list' }
  | { name: 'edit'; draft: Mode; isNew: boolean }
  | { name: 'delete'; mode: Mode; moveTo: string }
  | { name: 'edit selection'; draft: Selection }
  | { name: 'delete selection'; selection: Selection }

export const ShareIcon = () => (
  <svg className="share-icon" viewBox="0 0 16 16" aria-hidden>
    <circle cx="4" cy="8" r="1.75" />
    <circle cx="11.75" cy="3.75" r="1.75" />
    <circle cx="11.75" cy="12.25" r="1.75" />
    <path d="m5.6 7.1 4.6-2.5M5.6 8.9l4.6 2.5" />
  </svg>
)

export function ModeMenu(props: Props) {
  const { modes, events, selections, current, lookOnly, template, colors } = props
  const { onSelect, onSave, onDelete, onLeave, onSaveSelection, onDeleteSelection, onLink, onClose } = props
  const [page, setPage] = useState<Page>({ name: 'list' })

  function addMode() {
    const used = new Set(modes.map((m) => m.color))
    const color = colors.find((c) => !used.has(c)) ?? colors[modes.length % colors.length]!
    const { palette, customColors } = template
    const draft = { id: newId(), name: '', color, picks: [], palette, customColors, activeSlot: 0 }
    setPage({ name: 'edit', draft, isNew: true })
  }

  function saveDraft() {
    if (page.name === 'edit selection') {
      const { draft } = page
      const name = draft.name.trim() || selections.find((s) => s.id === draft.id)?.name
      if (name) onSaveSelection({ ...draft, name })
      return onClose()
    }
    if (page.name !== 'edit') return
    const token = page.isNew && hasServer && tokenIn(page.draft.name)
    if (token) return onLink(token)
    // Links are longer than names, so the field itself has no limit while adding.
    const typed = page.draft.name.trim()
    const name = (page.isNew ? typed.slice(0, NAME_LENGTH) : typed) || modes.find((m) => m.id === page.draft.id)?.name
    if (name) onSave({ ...page.draft, name })
    onClose()
  }

  /** The events that are in this mode and no other. The rest stays where else it is. */
  const onlyIn = (mode: Mode) => events.filter((e) => e.mode === mode.id && modesOf(modes, e).length === 1)

  function askToDelete(mode: Mode) {
    if (!isShared(mode) && !onlyIn(mode).length) return onDelete(mode, null)
    // Events must not end up in front of other people just because nobody looked at the default.
    const personal = modes.find((m) => m.id !== mode.id && !isShared(m))
    setPage({ name: 'delete', mode, moveTo: personal?.id ?? ALL })
  }

  function option(id: string, name: string, color?: string, shared?: boolean) {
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
          {shared && <ShareIcon />}
        </span>
      </button>
    )
  }

  function row({ id, name, color }: Mode | Selection, shared: boolean | undefined, edit: Page) {
    return (
      <div key={id} className="mode-row">
        {option(id, name, color, shared)}
        {!lookOnly && (
          <button
            type="button"
            className="icon-button"
            aria-label={`Edit ${name}`}
            onClick={() => setPage(edit)}
          >
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" />
            </svg>
          </button>
        )}
      </div>
    )
  }

  function colorRow(value: string, onChange: (color: string) => void) {
    return (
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
                aria-pressed={value === color}
                onClick={() => onChange(color)}
              />
            ))}
          </div>
          <HexInput label="HEX color" value={value} onChange={onChange} />
        </div>
      </div>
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
            placeholder={isNew && hasServer ? 'Name, or a share link' : 'Mode name'}
            autoFocus
            autoComplete="off"
            maxLength={isNew && hasServer ? undefined : NAME_LENGTH}
            readOnly={!isMine(draft)}
            value={draft.name}
            onChange={(e) => setDraft({ name: e.target.value })}
          />
          {colorRow(draft.color, (color) => setDraft({ color }))}
          <div className="actions">
            {!isMine(draft) ? (
              <button type="button" className="text-button" onClick={() => onLeave(draft)}>
                Leave
              </button>
            ) : isNew || draft.id === ME ? (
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
      const count = onlyIn(mode).length
      const staying = events.filter((e) => modesOf(modes, e).some((m) => m.id === mode.id)).length - count
      const others = modes.filter((m) => m.id !== mode.id && takesAll(m))
      return (
        <div>
          <h2>
            Delete {mode.name}
            {isShared(mode) && ' for everyone'}?
          </h2>
          <div className="rows">
            <label className="row">
              <span>{count === 1 ? '1 event' : `${count} events`}</span>
              <Pick
                label="What happens to its events"
                value={moveTo}
                options={[
                  ...others.map((m) => ({ value: m.id, label: `Move to ${m.name}${isShared(m) ? ' (shared)' : ''}`, color: m.color })),
                  // ALL is never a mode, so it can stand for "no mode" here.
                  { value: ALL, label: 'Delete them too' },
                ]}
                onChange={(value) => setPage({ ...page, moveTo: value })}
              />
            </label>
            {staying > 0 && (
              <p className="hint">
                {staying} {count ? 'more' : staying === 1 ? 'event' : 'events'}{' '}
                {staying === 1 ? 'is in another mode too and stays' : 'are in other modes too and stay'} there.
              </p>
            )}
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

    if (page.name === 'edit selection') {
      const { draft } = page
      const isLinked = !!draft.sync?.shared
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
            onChange={(e) => setPage({ ...page, draft: { ...draft, name: e.target.value } })}
          />
          {colorRow(draft.color, (color) => setPage({ ...page, draft: { ...draft, color } }))}
          <div className="actions">
            <button
              type="button"
              className="text-button"
              onClick={() => {
                const selection = selections.find((s) => s.id === draft.id) ?? draft
                if (isLinked) setPage({ name: 'delete selection', selection })
                else onDeleteSelection(selection)
              }}
            >
              Delete
            </button>
            <button type="submit" className="text-button strong">
              Done
            </button>
          </div>
        </form>
      )
    }

    if (page.name === 'delete selection') {
      const { selection } = page
      return (
        <div>
          <h2>Delete {selection.name} for everyone?</h2>
          <p>Its links stop working. The events stay in your other modes.</p>
          <div className="actions">
            <button type="button" className="text-button" onClick={() => setPage({ name: 'list' })}>
              Cancel
            </button>
            <button type="button" className="text-button strong" onClick={() => onDeleteSelection(selection)}>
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
          {modes.map((mode) => row(mode, isShared(mode), { name: 'edit', draft: mode, isNew: false }))}
          {selections.length > 0 && <hr />}
          {selections.map((s) => row(s, s.sync?.shared, { name: 'edit selection', draft: s }))}
        </div>
        {!lookOnly && (
          <div className="actions">
            <button type="button" className="text-button" onClick={addMode}>
              + New mode
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <Popover
      label="Mode"
      anchor=".mode-button"
      align="end"
      onEscape={() => (page.name === 'list' ? onClose() : setPage({ name: 'list' }))}
      onDismiss={page.name.startsWith('edit') ? saveDraft : onClose}
    >
      {renderPage()}
    </Popover>
  )
}
