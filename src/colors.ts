export const PRESETS = {
  Lavender: ['#DCD2F0', '#F3CFDC', '#D3E5DA', '#D2E2F4', '#F5E5C3'],
  'Muted Vintage': ['#C3C9B5', '#D6B5A8', '#C5B9D5', '#AFC6D0', '#E5D6BC'],
  'Soft Candy': ['#FFCAD4', '#CDB4DB', '#BDE0FE', '#CDEAC0', '#FFF1BA'],
} as const satisfies Record<string, readonly string[]>

export type PaletteName = keyof typeof PRESETS | 'Custom'
export const PALETTE_NAMES: PaletteName[] = ['Lavender', 'Muted Vintage', 'Soft Candy', 'Custom']

/** Accepts "#abc", "abc", "#aabbcc" or "aabbcc". */
export function parseHex(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const hex = value.trim().replace(/^#/, '')
  if (/^[0-9a-f]{6}$/i.test(hex)) return `#${hex.toUpperCase()}`
  if (/^[0-9a-f]{3}$/i.test(hex)) return `#${hex.replace(/./g, '$&$&').toUpperCase()}`
  return null
}

type RGB = [number, number, number] // linear light, 0–1

function toLinear(hex: string): RGB {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return [channel(1), channel(3), channel(5)]
}

const luminance = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b

function fromOklab(L: number, a: number, b: number): RGB {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const clamp = (x: number) => Math.min(1, Math.max(0, x))
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]
}

const cache = new Map<string, string>()

/**
 * Text colour for a background: the same hue, darkened until it reaches a 4.5:1
 * contrast ratio. Backgrounds too dark for any dark text get white instead.
 */
export function inkFor(background: string): string {
  const known = cache.get(background)
  if (known) return known

  const rgb = toLinear(background)
  const [r, g, b] = rgb
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const chroma = Math.hypot(A, B)
  const tint = (L: number, max: number) => {
    const k = chroma < 1e-4 ? 0 : Math.min(max, chroma * 2) / chroma
    return fromOklab(L, A * k, B * k)
  }

  const base = luminance(rgb)
  let ink: RGB = [1, 1, 1]
  for (let L = 0.42; L > -0.01; L -= 0.02) {
    const candidate = tint(L, 0.075)
    if ((base + 0.05) / (luminance(candidate) + 0.05) >= 4.5) {
      ink = candidate
      break
    }
  }
  const hex = `#${ink
    .map((c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055))
    .map((c) => Math.round(c * 255).toString(16).padStart(2, '0'))
    .join('')}`
  cache.set(background, hex)
  return hex
}
