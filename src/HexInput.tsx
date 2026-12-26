import { useState } from 'react'
import { parseHex } from './colors'

interface Props {
  label: string
  value: string
  onChange: (hex: string) => void
}

export function HexInput({ label, value, onChange }: Props) {
  // Text being typed; null means the field simply mirrors the value.
  const [text, setText] = useState<string | null>(null)

  return (
    <input
      className="hex"
      aria-label={label}
      aria-invalid={text !== null && !parseHex(text)}
      value={text ?? value}
      maxLength={7}
      spellCheck={false}
      autoComplete="off"
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        setText(e.target.value)
        // Wait for all six digits: "#ABC" may be the start of "#ABCDEF".
        const digits = e.target.value.trim().replace(/^#/, '')
        const hex = parseHex(digits)
        if (hex && digits.length === 6) onChange(hex)
      }}
      onBlur={() => {
        const hex = text === null ? null : parseHex(text)
        if (hex && hex !== value) onChange(hex)
        setText(null)
      }}
    />
  )
}
