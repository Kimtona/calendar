import { useState } from 'react'
import { NAME_LENGTH } from './ModeMenu'
import { Popover } from './Popover'

interface Props {
  onAdd: (name: string) => void
  onClose: () => void
}

/** Asks what the chosen events are to be called together. */
export function NewSelection({ onAdd, onClose }: Props) {
  const [name, setName] = useState('')
  return (
    <Popover label="New shared mode" anchor=".add-button" align="end" onEscape={onClose} onDismiss={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) onAdd(name.trim())
        }}
      >
        <input
          className="title-input"
          aria-label="Name"
          placeholder="Name"
          autoFocus
          autoComplete="off"
          maxLength={NAME_LENGTH}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="actions">
          <button type="button" className="text-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="text-button strong" disabled={!name.trim()}>
            Add
          </button>
        </div>
      </form>
    </Popover>
  )
}
