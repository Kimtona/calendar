import { useRef } from 'react'
import { HexInput } from './HexInput'
import { Pick } from './Pick'
import { Popover } from './Popover'
import { PALETTE_NAMES, PRESETS, type PaletteName } from './colors'
import type { PaletteSettings } from './data'
import { canSignIn } from './server'
import { EVENT_SIZES, type EventSize } from './storage'

interface Props {
  settings: PaletteSettings
  /** The palette of a mode that someone else shares is theirs to choose. */
  fixed: boolean
  onPalette: (palette: PaletteName) => void
  onCustomColors: (colors: string[]) => void
  eventSize: EventSize
  onEventSize: (size: EventSize) => void
  onImport: (file: File) => void
  onExport: () => void
  /** Leads to signing in. Absent when signed in already, or without a server. */
  onSync?: () => void
  onClose: () => void
}

export function Settings({
  settings,
  fixed,
  onPalette,
  onCustomColors,
  eventSize,
  onEventSize,
  onImport,
  onExport,
  onSync,
  onClose,
}: Props) {
  const file = useRef<HTMLInputElement>(null)

  return (
    <Popover label="Palette and data" anchor=".palette-button" align="end" onEscape={onClose} onDismiss={onClose}>
      <div className="settings">
        <div role="group" aria-label="Palette">
          {PALETTE_NAMES.map((name) => (
            <button
              key={name}
              type="button"
              className="palette-option"
              aria-pressed={settings.palette === name}
              disabled={fixed}
              onClick={() => onPalette(name)}
            >
              <span>{name}</span>
              <span className="dots">
                {(name === 'Custom' ? settings.customColors : PRESETS[name]).map((color, i) => (
                  <i key={i} style={{ background: color }} />
                ))}
              </span>
            </button>
          ))}
        </div>
        {settings.palette === 'Custom' && !fixed && (
          <div className="custom-colors">
            {settings.customColors.map((color, i) => (
              <label key={i}>
                <i style={{ background: color }} />
                <HexInput
                  label={`Custom color ${i + 1}`}
                  value={color}
                  onChange={(hex) => onCustomColors(settings.customColors.with(i, hex))}
                />
              </label>
            ))}
          </div>
        )}
        <div className="rows">
          <label className="row">
            <span>Event font size</span>
            <Pick
              label="Event font size"
              value={eventSize}
              options={EVENT_SIZES.map((size) => ({ value: size, label: size }))}
              onChange={(size) => onEventSize(size as EventSize)}
            />
          </label>
        </div>
        {onSync && (
          <div className="actions">
            <button type="button" className="text-button" onClick={onSync}>
              Cloud sync
            </button>
          </div>
        )}
        <div className="actions">
          <button type="button" className="text-button" onClick={() => file.current!.click()}>
            Import JSON
          </button>
          <button type="button" className="text-button" onClick={onExport}>
            Export JSON
          </button>
        </div>
        {/* They describe this site and its server, so a copy without them has nothing to say here. */}
        {canSignIn && (
          <p className="about">
            <a href="./about.html" target="_blank" rel="noopener noreferrer">
              About
            </a>
            <a href="./privacy.html" target="_blank" rel="noopener noreferrer">
              Privacy
            </a>
          </p>
        )}
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const chosen = e.target.files?.[0]
            e.target.value = '' // lets the same file be chosen again
            if (chosen) onImport(chosen)
          }}
        />
      </div>
    </Popover>
  )
}
