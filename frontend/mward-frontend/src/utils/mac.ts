/**
 * The same normalisation as on the server (backend/src/mac.js) - here only to
 * show the resulting form and catch a typo before the request goes out.
 */
export function normalizeMac(input: string): string | null {
  const hex = input.replace(/[^0-9a-fA-F]/g, '').toUpperCase()
  if (hex.length !== 12) return null
  if (!/^[0-9a-fA-F]{12}$/.test(input.replace(/[\s:.-]/g, ''))) return null
  return (hex.match(/.{2}/g) as string[]).join(':')
}

/** SQLite stores timestamps in UTC ("2026-07-29 12:54:47") - we append the zone. */
function parseDate(value: string): Date {
  return new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
}

/** SQLite timestamp in a readable, local form. */
export function formatDate(value: string | null): string {
  if (!value) return '—'
  const parsed = parseDate(value)
  if (Number.isNaN(parsed.getTime())) return value
  return parsed.toLocaleString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

/**
 * Short "how long ago" form - when scanning a device list the order of magnitude
 * matters ("15 min ago"), not the exact date. The full date lives in the tooltip.
 */
export function formatRelative(value: string | null): string {
  if (!value) return 'never'
  const parsed = parseDate(value)
  if (Number.isNaN(parsed.getTime())) return value

  const seconds = Math.round((Date.now() - parsed.getTime()) / 1000)
  if (seconds < 0) return formatDate(value) // clocks are out of sync
  if (seconds < 60) return 'just now'

  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`

  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} ${days === 1 ? 'day' : 'days'} ago`

  return formatDate(value)
}
