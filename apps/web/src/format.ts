const BYTE_UNITS: readonly string[] = ['B', 'KB', 'MB', 'GB', 'TB'];

function numberFormat(lang: string, maxFractionDigits: number, minFractionDigits = 0): Intl.NumberFormat {
  const options: Intl.NumberFormatOptions = {
    maximumFractionDigits: maxFractionDigits,
    minimumFractionDigits: minFractionDigits,
  };
  try {
    return new Intl.NumberFormat(lang || 'en', options);
  } catch {
    return new Intl.NumberFormat('en', options);
  }
}

function formatBytes(value: number, lang: string): { text: string; unit: string } {
  let scaled = Math.abs(value);
  let index = 0;
  while (scaled >= 1024 && index < BYTE_UNITS.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  // B and KB are shown as integers; MB and above get one decimal unless the value is >= 100.
  const digits = index >= 2 && scaled < 100 ? 1 : 0;
  const signed = value < 0 ? -scaled : scaled;
  return {
    text: numberFormat(lang, digits, digits).format(signed),
    unit: BYTE_UNITS[index] ?? 'B',
  };
}

export function formatValue(
  value: number,
  unit: string | undefined,
  lang: string,
): { text: string; unit: string } {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { text: '—', unit: '' };
  }
  switch (unit) {
    case 'bytes':
      return formatBytes(value, lang);
    case 's':
      return { text: formatDuration(value), unit: '' };
    case 'percent':
    case '%':
      return { text: numberFormat(lang, 1).format(value), unit: '%' };
    case 'ms':
      return { text: String(Math.round(value)), unit: 'ms' };
    case 'count':
    case '':
    case undefined:
      return { text: numberFormat(lang, 2).format(value), unit: '' };
    default:
      return { text: numberFormat(lang, 2).format(value), unit };
  }
}

/** Compact elapsed time from a millisecond span: "8s", "5m", "3h", "2d". */
export function formatAgo(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** HH:MM in the given locale, 24-hour clock. */
export function formatClock(timestampMs: number, lang: string): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '—';
  const options: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  try {
    return new Intl.DateTimeFormat(lang || 'en', options).format(date);
  } catch {
    return new Intl.DateTimeFormat('en', options).format(date);
  }
}

/** "45s", "12m", "3h 20m", "5d 4h". */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  const total = Math.floor(seconds);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours > 0 ? `${days}d ${restHours}h` : `${days}d`;
}
