interface Props {
  label: string
  value: string
  options: { value: string; label: string; color?: string }[]
  onChange: (value: string) => void
}

export const Chevron = () => (
  <svg className="chevron" viewBox="0 0 16 16" aria-hidden>
    <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
  </svg>
)

export const Check = () => (
  <svg className="check" viewBox="0 0 16 16" aria-hidden>
    <path d="m3.5 8.5 3 3 6-6.5" />
  </svg>
)

/** The system's own select, laid invisibly over text that matches the rest of the form. */
export function Pick({ label, value, options, onChange }: Props) {
  const chosen = options.find((o) => o.value === value)
  return (
    <span className="pick">
      {chosen?.color && <i className="dot" style={{ background: chosen.color }} />}
      <span className="pick-text" aria-hidden>
        {chosen?.label}
      </span>
      <Chevron />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  )
}
