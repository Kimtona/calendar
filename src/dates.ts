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

export const shortMonth = (day: Day) => format(day, { month: 'short' })

export const longLabel = (day: Day) =>
  format(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })

/** Such as "Jan 3 – Feb 5, 2027". */
export const rangeLabel = (first: Day, last: Day) =>
  new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).formatRange(
    first * MS,
    last * MS,
  )

function format(day: Day, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(day * MS)
}

/** The Monday on or before a day. Day 0 was a Thursday. */
export const weekOf = (day: Day): Day => day - ((((day + 3) % 7) + 7) % 7)
