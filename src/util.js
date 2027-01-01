export function clampInt(value, { min, max, fallback }) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function isoTimestamp(date = new Date()) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function hoursSince(isoDate, now = Date.now()) {
  const then = Date.parse(isoDate);
  if (!Number.isFinite(then)) return null;
  return Math.round(((now - then) / 3_600_000) * 10) / 10;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'unknown';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${Math.round(value * 10) / 10} ${units[unit]}`;
}

/** Turns a Frappe `_server_messages` blob into one readable sentence. */
export function readableServerMessage(raw) {
  if (!raw) return '';
  let messages = raw;
  if (typeof messages === 'string') {
    try {
      messages = JSON.parse(messages);
    } catch {
      return String(raw).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
  }
  if (!Array.isArray(messages)) messages = [messages];
  const text = messages
    .map((entry) => {
      if (typeof entry === 'string') {
        try {
          return JSON.parse(entry).message ?? entry;
        } catch {
          return entry;
        }
      }
      return entry?.message ?? '';
    })
    .filter(Boolean)
    .join(' ');
  return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
