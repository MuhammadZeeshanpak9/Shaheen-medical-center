/**
 * Asia/Karachi (PKT, UTC+5, no DST) day-boundary helpers.
 * Visit timestamps are stored as timestamptz (UTC); "today" is always
 * evaluated against the Karachi calendar day, not the server's local day.
 */

const KARACHI_OFFSET_MINUTES = 5 * 60;

/** Returns the [startUtc, endUtc) bounds of the Karachi calendar day containing `date`. */
export function karachiDayBounds(date: Date = new Date()): { startUtc: Date; endUtc: Date } {
  const karachiMs = date.getTime() + KARACHI_OFFSET_MINUTES * 60_000;
  const karachiDate = new Date(karachiMs);
  const y = karachiDate.getUTCFullYear();
  const m = karachiDate.getUTCMonth();
  const d = karachiDate.getUTCDate();

  // Midnight Karachi, expressed back in UTC.
  const startUtc = new Date(Date.UTC(y, m, d, 0, 0, 0) - KARACHI_OFFSET_MINUTES * 60_000);
  const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60_000);
  return { startUtc, endUtc };
}

export function isSameKarachiDay(a: Date, b: Date): boolean {
  const { startUtc: dayStart } = karachiDayBounds(a);
  const { startUtc: nextDayStart } = karachiDayBounds(new Date(dayStart.getTime() + 24 * 60 * 60_000));
  return b >= dayStart && b < nextDayStart;
}

export function isToday(date: Date, now: Date = new Date()): boolean {
  const { startUtc, endUtc } = karachiDayBounds(now);
  return date >= startUtc && date < endUtc;
}

/** Returns the Karachi calendar date of `date` as a "YYYY-MM-DD" key, for grouping. */
export function karachiDateKey(date: Date): string {
  const karachiMs = date.getTime() + KARACHI_OFFSET_MINUTES * 60_000;
  const karachiDate = new Date(karachiMs);
  const y = karachiDate.getUTCFullYear();
  const m = String(karachiDate.getUTCMonth() + 1).padStart(2, "0");
  const d = String(karachiDate.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Returns the [startUtc, endUtc) bounds of the Monday-start Karachi calendar week containing `date` (Addendum 17, Part C — mirrors SQL's date_trunc('week', ...), which is ISO 8601/Monday-start). */
export function karachiWeekBounds(date: Date = new Date()): { startUtc: Date; endUtc: Date } {
  const { startUtc: dayStart } = karachiDayBounds(date);
  const karachiMs = date.getTime() + KARACHI_OFFSET_MINUTES * 60_000;
  const karachiDate = new Date(karachiMs);
  // getUTCDay(): 0=Sunday..6=Saturday. Days since Monday: Sunday is 6 days since Monday.
  const dayOfWeek = karachiDate.getUTCDay();
  const daysSinceMonday = (dayOfWeek + 6) % 7;
  const startUtc = new Date(dayStart.getTime() - daysSinceMonday * 24 * 60 * 60_000);
  const endUtc = new Date(startUtc.getTime() + 7 * 24 * 60 * 60_000);
  return { startUtc, endUtc };
}

/** Returns the [startUtc, endUtc) bounds of the calendar month (Karachi) containing `date` (Addendum 17, Part C). */
export function karachiMonthBounds(date: Date = new Date()): { startUtc: Date; endUtc: Date } {
  const karachiMs = date.getTime() + KARACHI_OFFSET_MINUTES * 60_000;
  const karachiDate = new Date(karachiMs);
  const y = karachiDate.getUTCFullYear();
  const m = karachiDate.getUTCMonth();
  const startUtc = new Date(Date.UTC(y, m, 1, 0, 0, 0) - KARACHI_OFFSET_MINUTES * 60_000);
  const endUtc = new Date(Date.UTC(y, m + 1, 1, 0, 0, 0) - KARACHI_OFFSET_MINUTES * 60_000);
  return { startUtc, endUtc };
}

/** Formats `date` as "DD/MM/YYYY" on the Karachi calendar day — for printed letterhead patient lines, never a raw unzoned toLocaleString(). */
export function formatKarachiDate(date: Date): string {
  const karachiMs = date.getTime() + KARACHI_OFFSET_MINUTES * 60_000;
  const karachiDate = new Date(karachiMs);
  const y = karachiDate.getUTCFullYear();
  const m = String(karachiDate.getUTCMonth() + 1).padStart(2, "0");
  const d = String(karachiDate.getUTCDate()).padStart(2, "0");
  return `${d}/${m}/${y}`;
}
