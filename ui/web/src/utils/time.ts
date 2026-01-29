/** Format options: 'local' shows browser local time + relative; 'utc' shows UTC + " UTC" suffix. */
export function formatTimestamp(
  raw: string,
  options?: { zone?: 'local' | 'utc' }
): string {
  if (!raw) return ""

  const date = new Date(raw)
  if (isNaN(date.getTime())) return raw // fallback for invalid timestamps

  const useUtc = options?.zone === 'utc'

  // --- Absolute time (UTC or local) ---
  const y = useUtc ? date.getUTCFullYear() : date.getFullYear()
  const m = String((useUtc ? date.getUTCMonth() : date.getMonth()) + 1).padStart(2, "0")
  const d = String(useUtc ? date.getUTCDate() : date.getDate()).padStart(2, "0")
  const hh = String(useUtc ? date.getUTCHours() : date.getHours()).padStart(2, "0")
  const mm = String(useUtc ? date.getUTCMinutes() : date.getMinutes()).padStart(2, "0")
  const ss = String(useUtc ? date.getUTCSeconds() : date.getSeconds()).padStart(2, "0")
  const ms = String(useUtc ? date.getUTCMilliseconds() : date.getMilliseconds()).padStart(3, "0")

  const zoneSuffix = useUtc ? " UTC" : ` ${getLocalTimezoneShort()}`
  const abs = `${y}-${m}-${d} ${hh}:${mm}:${ss}.${ms}${zoneSuffix}`

  // --- Relative time ---
  const diff = Date.now() - date.getTime()
  let rel: string
  if (diff < 1000) rel = "just now"
  else if (diff < 60_000) rel = `${Math.floor(diff / 1000)}s ago`
  else if (diff < 3_600_000) rel = `${Math.floor(diff / 60_000)}m ago`
  else rel = `${Math.floor(diff / 3_600_000)}h ago`

  return `${abs} (${rel})`
}

/** Short timezone label for local time (e.g. "PST", "UTC"). */
export function getLocalTimezoneShort(): string {
  try {
    const s = new Date().toLocaleTimeString("en-US", { timeZoneName: "short" })
    const match = s.match(/\s([A-Z]{3,4}|UTC[+-]\d+)$/)
    return match ? match[1] : "local"
  } catch {
    return "local"
  }
}

// Format a Date into the value expected by <input type="datetime-local" />.
// Important: this MUST be in the user's local time (no timezone suffix).
export function toDatetimeLocalValue(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")

  const hh = String(date.getHours()).padStart(2, "0")
  const mm = String(date.getMinutes()).padStart(2, "0")
  const ss = String(date.getSeconds()).padStart(2, "0")

  return `${y}-${m}-${d}T${hh}:${mm}:${ss}`
}
