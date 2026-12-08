import { jsonToLex } from "@atproto/lex";
import type { LexiconSet } from "./lexicons.js";

export interface ValidationIssue {
  code: string;
  path: (string | number)[];
  message: string;
}

export type CheckResult =
  | { status: "valid" }
  | { status: "invalid"; errors: ValidationIssue[] }
  /** No Lexicon for this collection in the installed package. Not a record failure. */
  | { status: "unknown-collection" };

/** Keeps one row small even if a record produces thousands of issues. */
export const MAX_ISSUES = 20;

function invalid(code: string, message: string): CheckResult {
  return { status: "invalid", errors: [{ code, path: [], message }] };
}

/**
 * Validates one stored record. `recordJson` is the happyview_records.record text.
 * Issues carry codes, paths and messages only, never the offending values.
 */
export function checkRecord(
  lexicons: LexiconSet,
  collection: string,
  recordJson: string,
): CheckResult {
  const schema = lexicons.schemas.get(collection);
  if (!schema) return { status: "unknown-collection" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(recordJson);
  } catch {
    return invalid("invalid_json", "Stored record is not valid JSON");
  }

  let value: unknown;
  try {
    // Restores blob refs, CIDs and bytes from their JSON encoding before validation.
    value = jsonToLex(parsed as Parameters<typeof jsonToLex>[0]);
  } catch (err) {
    return invalid(
      "invalid_encoding",
      err instanceof Error ? err.message : "Invalid Lexicon JSON encoding",
    );
  }

  const result = schema.safeValidate(value);
  if (result.success) return { status: "valid" };
  const errors = result.reason.issues.slice(0, MAX_ISSUES).map((issue) => {
    const { code, path, message } = issue.toJSON();
    return {
      code,
      path: path.filter((p): p is string | number => typeof p !== "symbol"),
      message: message.length > 300 ? `${message.slice(0, 300)}…` : message,
    };
  });
  return { status: "invalid", errors };
}
