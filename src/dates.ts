/**
 * Dates are whole days counted from 1970-01-01, so arithmetic never touches
 * time zones or daylight saving. ISO strings are used only for storage and inputs.
 */
export type Day = number

const MS = 86_400_000

export function parseDay(iso: unknown): Day | null {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null
  const ms = Date.parse(`${iso}T00:00:00Z`)
  // Reject dates that roll over, such as 2027-02-30.
  return Number.isNaN(ms) || formatDay(ms / MS) !== iso ? null : ms / MS
}

export const formatDay = (day: Day) => new Date(day * MS).toISOString().slice(0, 10)

export const dayOfMonth = (day: Day) => new Date(day * MS).getUTCDate()

export function today(): Day {
  const now = new Date()
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / MS
}

/** Months are counted from January 1970. */
export type Month = number

export function monthOf(day: Day): Month {
  const d = new Date(day * MS)
  return (d.getUTCFullYear() - 1970) * 12 + d.getUTCMonth()
}

export const firstOfMonth = (month: Month): Day => Date.UTC(1970, month, 1) / MS

export const monthLabel = (month: Month) =>
  format(firstOfMonth(month), { month: 'long', year: 'numeric' })

export const longLabel = (day: Day) =>
  format(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })

function format(day: Day, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(day * MS)
}

/** First day of every Monday-based week that touches the month. */
export function weeksOf(month: Month): Day[] {
  const first = firstOfMonth(month)
  const last = firstOfMonth(month + 1) - 1
  const weekday = (new Date(first * MS).getUTCDay() + 6) % 7
  const weeks: Day[] = []
  for (let start = first - weekday; start <= last; start += 7) weeks.push(start)
  return weeks
}
