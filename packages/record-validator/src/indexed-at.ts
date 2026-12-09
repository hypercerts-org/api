/**
 * happyview_records.indexed_at is TEXT. HappyView writes RFC 3339 from Rust
 * ("2026-06-01T12:00:00.123456789+00:00"); rows created by older HappyView
 * versions hold PostgreSQL's cast text ("2026-06-01 12:00:00.123456+00").
 * Both are comparable as text only within one format, so any arithmetic goes
 * through Date.
 */
export function parseIndexedAt(text: string): number | null {
  let iso = text.replace(" ", "T");
  if (/[+-]\d{2}$/.test(iso)) iso = `${iso}:00`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Text bound for "overlap before this cursor", in the RFC 3339 form HappyView
 * writes now. Falls back to the cursor itself when it is unparseable or the
 * overlap is zero. New rows are always written in the RFC 3339 form, so the
 * text comparison against this bound is correct for every row a poll must catch;
 * legacy-format rows are covered by a from-zero sweep.
 */
export function overlapStart(cursorIndexedAt: string, overlapMs: number): string {
  if (overlapMs <= 0) return cursorIndexedAt;
  const ms = parseIndexedAt(cursorIndexedAt);
  if (ms === null) return cursorIndexedAt;
  return new Date(ms - overlapMs).toISOString().replace("Z", "+00:00");
}
