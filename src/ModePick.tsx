import { useState } from 'react'
import { Check, Chevron } from './Pick'
import { Popover } from './Popover'
import { isMine, type Mode } from './data'

interface Props {
  modes: Mode[]
  /** Ids of the modes the event is in. Never empty. */
  chosen: string[]
  onChange: (chosen: string[]) => void
}

/** Chooses the modes an event is in: any of our own, or a single one that came with a link. */
export function ModePick({ modes, chosen, onChange }: Props) {
  const [open, setOpen] = useState(false)
  const inModes = modes.filter((m) => chosen.includes(m.id))
  const names = inModes.map((m) => m.name).join(', ')

  function toggle(mode: Mode) {
    if (!isMine(mode) || !inModes.every(isMine)) return onChange([mode.id])
    const others = chosen.filter((id) => id !== mode.id)
    // Without any mode, nobody could find it any more. That is what Delete is for.
    if (others.length) onChange(others.length < chosen.length ? others : [...chosen, mode.id])
  }

  return (
    <>
      <button
        type="button"
        className="pick mode-pick"
        aria-label={`Mode: ${names}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span className="mode-dots">
          {inModes.map((m) => (
            <i key={m.id} className="dot" style={{ background: m.color }} />
          ))}
        </span>
        <span className="pick-text">{names}</span>
        <Chevron />
      </button>
      {open && (
        <Popover
          label="Modes"
          anchor=".row:has(> .mode-pick)"
          align="end"
          onDismiss={() => setOpen(false)}
          onEscape={() => setOpen(false)}
        >
          <div className="mode-list" role="group" aria-label="Modes of this event">
            {modes.map((mode) => {
              const isIn = chosen.includes(mode.id)
              return (
                <button
                  key={mode.id}
                  type="button"
                  className="palette-option"
                  role="checkbox"
                  aria-checked={isIn}
                  aria-disabled={(isIn && chosen.length === 1) || undefined}
                  onClick={() => toggle(mode)}
                >
                  <span className="mode-name">
                    <i className="dot" style={{ background: mode.color }} />
                    <span>{mode.name}</span>
                  </span>
                  {isIn && <Check />}
                </button>
              )
            })}
          </div>
        </Popover>
      )}
    </>
  )
}
