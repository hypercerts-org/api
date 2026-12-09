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

/**
 * Version of the checking rules in this file. Bump it whenever a change here could make a
 * stored verdict wrong (new or removed issue kinds, different handling of a record shape).
 * It is part of the stored revision, so a bump re-checks every collection from zero, the
 * same as a lexicon upgrade does. Pure message wording changes do not need a bump.
 */
export const VALIDATOR_RULES_VERSION = 1;

/** Keeps one row small even if a record produces thousands of issues. */
export const MAX_ISSUES = 20;

const MAX_MESSAGE_CHARS = 300;
const MAX_PATH_SEGMENT_CHARS = 100;

/**
 * Makes text safe for a PostgreSQL jsonb column. Record content can put lone UTF-16
 * surrogates or NUL into messages and paths (object keys, `$type`); jsonb rejects both,
 * and one rejected row would otherwise fail its whole batch. Truncates on code points
 * so a surrogate pair is never cut in half.
 */
export function cleanText(text: string, maxChars: number): string {
  const clean = text.replaceAll("\u0000", "\uFFFD").toWellFormed();
  if (clean.length <= maxChars) return clean;
  const points = Array.from(clean);
  return points.length <= maxChars ? clean : `${points.slice(0, maxChars).join("")}…`;
}

function invalid(code: string, message: string): CheckResult {
  return {
    status: "invalid",
    errors: [{ code, path: [], message: cleanText(message, MAX_MESSAGE_CHARS) }],
  };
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
      code: cleanText(code, MAX_PATH_SEGMENT_CHARS),
      path: path
        .filter((p): p is string | number => typeof p !== "symbol")
        .map((p) => (typeof p === "string" ? cleanText(p, MAX_PATH_SEGMENT_CHARS) : p)),
      message: cleanText(message, MAX_MESSAGE_CHARS),
    };
  });
  return { status: "invalid", errors };
}
