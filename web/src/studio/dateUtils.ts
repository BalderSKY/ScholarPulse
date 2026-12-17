/**
 * Pure zero-DOM date normalization & local-calendar helpers shared across all
 * Research Studio fetchers, caches, and Feed views.
 *
 * WHY:
 * - Never derive "today" via UTC `toISOString().slice(0, 10)` (in UTC+8 morning
 *   00:00-07:59 that stamps items as yesterday).
 * - Never blindly `.slice(0, 10)` unvalidated dates or accept future ahead-of-print
 *   journal dates (`2027-01-01`) ahead of today in the daily mission ribbon.
 */

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function getLocalIsoDate(input: Date | number = new Date()): string {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isValidIsoDate(value: string | null | undefined): value is string {
  if (!value) return false;
  const match = ISO_DATE_RE.exec(value.trim());
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Converts a date-only string (`YYYY-MM-DD`) or timestamp (ISO-8601 / RFC2822)
 * into a validated local `YYYY-MM-DD`. Preserves bare `YYYY-MM-DD` without
 * applying timezone shift.
 */
export function toLocalIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // WHY: V8's Date.parse('2026-02-31') silently rolls over to '2026-03-03';
  // reject any YYYY-MM-DD shape that fails strict calendar validation.
  if (ISO_DATE_RE.test(trimmed)) {
    return isValidIsoDate(trimmed) ? trimmed : null;
  }
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return null;
  return getLocalIsoDate(ts);
}

/**
 * Resolves a valid `YYYY-MM-DD` feed bucket date and clamps future ahead-of-print
 * timestamps to `upperBound` (`maxDate` if given, otherwise `max(localToday, fallback)`).
 */
export function clampFeedDate(
  candidateRaw: string | null | undefined,
  fallbackDate?: string | null,
  maxDate?: string | null,
): string {
  const localToday = getLocalIsoDate();
  const safeFallback =
    fallbackDate && isValidIsoDate(fallbackDate) ? fallbackDate : localToday;
  const upperBound =
    maxDate && isValidIsoDate(maxDate)
      ? maxDate
      : safeFallback > localToday
        ? safeFallback
        : localToday;

  const resolved = toLocalIsoDate(candidateRaw) ?? safeFallback;
  return resolved > upperBound ? upperBound : resolved;
}

/**
 * Signed calendar-day difference (`laterIso - earlierIso`), using UTC noon to avoid DST drift.
 */
export function diffIsoDays(laterIso: string, earlierIso: string): number {
  if (!isValidIsoDate(laterIso) || !isValidIsoDate(earlierIso)) return 0;
  const tLater = Date.parse(`${laterIso}T12:00:00Z`);
  const tEarlier = Date.parse(`${earlierIso}T12:00:00Z`);
  return Math.round((tLater - tEarlier) / 86_400_000);
}
