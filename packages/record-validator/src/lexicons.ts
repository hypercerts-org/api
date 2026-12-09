import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { RecordSchema } from "@atproto/lex";
import { VALIDATOR_RULES_VERSION } from "./validate.js";

/** Collections this service validates. Everything else in happyview_records is ignored. */
export const COLLECTION_PREFIXES = ["org.hypercerts.", "app.certified."] as const;

export function isOurCollection(collection: string): boolean {
  return COLLECTION_PREFIXES.some((prefix) => collection.startsWith(prefix));
}

export interface LexiconSet {
  /**
   * Version of @hypercerts-org/lexicon the schemas came from plus VALIDATOR_RULES_VERSION,
   * e.g. `2.0.0+rules1`. Stored with every failure and cursor; a change re-checks everything.
   */
  rev: string;
  schemas: ReadonlyMap<string, RecordSchema>;
}

async function* jsonFiles(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* jsonFiles(full);
    else if (entry.name.endsWith(".json")) yield full;
  }
}

/**
 * Loads a RecordSchema for every record Lexicon under COLLECTION_PREFIXES in the
 * installed @hypercerts-org/lexicon. The package's generated modules are built by
 * @atproto/lex, so validation uses the official validator.
 */
export async function loadLexicons(): Promise<LexiconSet> {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve("@hypercerts-org/lexicon/package.json");
  const root = path.dirname(pkgPath);
  const lexiconVersion = (JSON.parse(await readFile(pkgPath, "utf8")) as { version: string })
    .version;
  const rev = `${lexiconVersion}+rules${VALIDATOR_RULES_VERSION}`;

  const schemas = new Map<string, RecordSchema>();
  for await (const file of jsonFiles(path.join(root, "lexicons"))) {
    const doc = JSON.parse(await readFile(file, "utf8")) as {
      id?: string;
      defs?: { main?: { type?: string } };
    };
    if (!doc.id || doc.defs?.main?.type !== "record" || !isOurCollection(doc.id)) continue;
    const specifier = `@hypercerts-org/lexicon/${doc.id.replaceAll(".", "/")}`;
    let mod: { main?: RecordSchema };
    try {
      mod = (await import(specifier)) as { main?: RecordSchema };
    } catch (err) {
      throw new Error(
        `Cannot load the generated schema for ${doc.id} from ${specifier}. The installed @hypercerts-org/lexicon ${lexiconVersion} lists this record Lexicon but does not ship its generated module; reinstall dependencies or pin a consistent lexicon version.`,
        { cause: err },
      );
    }
    if (!mod.main) {
      throw new Error(`${specifier} does not export a "main" record schema for ${doc.id}.`);
    }
    schemas.set(doc.id, mod.main);
  }
  if (schemas.size === 0) {
    throw new Error(
      `No org.hypercerts.* or app.certified.* record Lexicons found under ${root}/lexicons. Check the installed @hypercerts-org/lexicon ${lexiconVersion}.`,
    );
  }
  return { rev, schemas };
}
