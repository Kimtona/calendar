import { splitLinks } from './links'

interface Props {
  value: string
  readOnly: boolean
  onChange: (note: string) => void
  onSubmit: () => void
}

/**
 * A textarea with its text drawn by a layer on top. The layer gives the box its
 * height and turns addresses into links; everything else falls through to the textarea.
 */
export function NoteInput({ value, readOnly, onChange, onSubmit }: Props) {
  return (
    <div className="note">
      <div className="note-text">
        <textarea
          aria-label="Note"
          placeholder={readOnly ? 'No note' : 'Add a note...'}
          readOnly={readOnly}
          rows={1}
          maxLength={20000}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // Enter adds a line here, so saving from the keyboard takes ⌘ or Ctrl.
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault()
              onSubmit()
            }
          }}
        />
        <div className="note-layer">
          {splitLinks(value).map((part, i) =>
            part.href ? (
              <a key={i} href={part.href} target="_blank" rel="noopener noreferrer">
                {part.text}
              </a>
            ) : (
              <span key={i} aria-hidden>
                {part.text}
              </span>
            ),
          )}
          {/* Gives an empty last line its height. */}
          <span aria-hidden>{'\u200b'}</span>
        </div>
      </div>
    </div>
  )
}
