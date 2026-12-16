// Builds happyview_records rows in the shape seedRecords takes, with
// deterministic timestamps and CIDs.

/** An ISO timestamp `minute` minutes after 2026-01-01T00:00Z. */
export const stamp = (minute) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

/**
 * A time source for one fixture: each call returns the next minute (1, 2, 3, ...)
 * and its stamp, so rows built in order are indexed in that order.
 */
export function clock() {
  let minute = 0;
  return () => {
    minute += 1;
    return { minute, at: stamp(minute) };
  };
}

/**
 * A record row indexed at `at`. The record gets `$type` and a `createdAt` of
 * `at`, which `value` may override or set to undefined to leave out.
 */
export function recordRow(
  did,
  collection,
  rkey,
  value = {},
  { at = stamp(0), cid = `cid-${did}-${collection}-${rkey}` } = {},
) {
  return {
    uri: `at://${did}/${collection}/${rkey}`,
    did,
    collection,
    rkey,
    cid,
    indexedAt: at,
    record: { $type: collection, createdAt: at, ...value },
  };
}
