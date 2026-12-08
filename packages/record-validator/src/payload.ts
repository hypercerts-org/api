/** Channel written by hc_validation.notify_record(). The suffix is the payload version. */
export const NOTIFY_CHANNEL = "hc_validation_record";

export interface RecordNotification {
  uri: string;
  cid: string;
  collection: string;
  op: "insert" | "update";
}

/**
 * Parses a trigger payload. Returns null for anything that is not a v1 payload
 * so a future payload version is skipped (the backup poll still covers the row)
 * instead of crashing the listener.
 */
export function parseNotification(payload: string | undefined): RecordNotification | null {
  if (payload === undefined) return null;
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const { v, uri, cid, collection, op } = data as Record<string, unknown>;
  if (v !== 1) return null;
  if (typeof uri !== "string" || typeof cid !== "string" || typeof collection !== "string") {
    return null;
  }
  if (op !== "insert" && op !== "update") return null;
  return { uri, cid, collection, op };
}
