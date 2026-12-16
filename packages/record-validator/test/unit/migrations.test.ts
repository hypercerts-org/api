import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  concurrentIndexName,
  isNoTransaction,
  MIGRATIONS_DIR,
  NO_TRANSACTION_MARKER,
  splitStatements,
} from "../../src/migrations.js";

describe("no-transaction migrations", () => {
  it("are marked by their first line only", () => {
    expect(isNoTransaction(`${NO_TRANSACTION_MARKER}\nSELECT 1;\n`)).toBe(true);
    expect(isNoTransaction(`  ${NO_TRANSACTION_MARKER}  \r\nSELECT 1;\n`)).toBe(true);
    expect(isNoTransaction(`-- a comment\n${NO_TRANSACTION_MARKER}\nSELECT 1;\n`)).toBe(false);
    expect(isNoTransaction("CREATE TABLE t (x int);\n")).toBe(false);
  });

  it("split into statements at line-ending semicolons, without comment lines", () => {
    const sql = [
      NO_TRANSACTION_MARKER,
      "-- builds one index; then analyzes",
      "CREATE INDEX CONCURRENTLY IF NOT EXISTS a",
      "    ON t ((x))",
      "    WHERE kind = 'a';",
      "",
      "ANALYZE t;  ",
      "SELECT 1",
    ].join("\r\n");
    expect(splitStatements(sql)).toEqual([
      "CREATE INDEX CONCURRENTLY IF NOT EXISTS a\r\n    ON t ((x))\r\n    WHERE kind = 'a'",
      "ANALYZE t",
      "SELECT 1",
    ]);
  });

  it("reject a semicolon that does not end a line", () => {
    expect(() => splitStatements("SELECT ';' AS x;\n")).toThrow(/semicolon/);
    expect(() => splitStatements("SELECT 1; SELECT 2;\n")).toThrow(/semicolon/);
  });

  it("name the index a concurrent, repeatable build creates", () => {
    expect(concurrentIndexName("CREATE INDEX CONCURRENTLY IF NOT EXISTS hc_a\n ON t (x)")).toBe(
      "hc_a",
    );
    expect(concurrentIndexName("create unique index concurrently if not exists s.b on t (x)")).toBe(
      "s.b",
    );
    expect(concurrentIndexName("CREATE INDEX CONCURRENTLY hc_a ON t (x)")).toBeUndefined();
    expect(concurrentIndexName("ANALYZE t")).toBeUndefined();
  });

  it("include the API query indexes, each built concurrently and repeatably", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "002_api_query_indexes.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    const indexes = statements.map(concurrentIndexName).filter(Boolean);
    expect(indexes).toHaveLength(11);
    expect(new Set(indexes).size).toBe(11);
    expect(statements.filter((statement) => !concurrentIndexName(statement))).toEqual([
      "ANALYZE happyview_records",
    ]);
  });

  it("include the search trigram index after enabling pg_trgm", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "003_search_trigrams.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    expect(statements.map(concurrentIndexName)).toEqual([
      undefined,
      "hc_record_search_trgm",
      undefined,
    ]);
    expect(statements[0]).toBe("CREATE EXTENSION IF NOT EXISTS pg_trgm");
  });

  it("include the follow subject indexes, each built concurrently and repeatably", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "004_follow_subjects.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    expect(statements.map(concurrentIndexName)).toEqual([
      "hc_follow_subject",
      "hc_entity_follow_subject_uri",
      undefined,
    ]);
    expect(statements.at(-1)).toBe("ANALYZE happyview_records");
  });

  it("include the reaction subject indexes, each built concurrently and repeatably", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "005_reaction_subjects.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    expect(statements.map(concurrentIndexName)).toEqual([
      "hc_like_subject_uri",
      "hc_repost_subject_uri",
      undefined,
    ]);
    expect(statements.at(-1)).toBe("ANALYZE happyview_records");
  });

  it("include the name search trigram indexes, each built concurrently and repeatably", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "006_name_search_trigrams.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    expect(statements.map(concurrentIndexName)).toEqual([
      "hc_profile_search_trgm",
      "hc_organization_search_trgm",
      "hc_badge_definition_search_trgm",
      undefined,
    ]);
    expect(statements.at(-1)).toBe("ANALYZE happyview_records");
  });

  it("include the evaluation and acknowledgement subject indexes, each built concurrently and repeatably", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "007_context_subjects.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    expect(statements.map(concurrentIndexName)).toEqual([
      "hc_evaluation_subject_uri",
      "hc_acknowledgement_subject_uri",
      undefined,
    ]);
    expect(statements.at(-1)).toBe("ANALYZE happyview_records");
  });

  it("include the attachment and measurement subjects indexes, each built concurrently and repeatably", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "008_context_subject_arrays.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    expect(statements.map(concurrentIndexName)).toEqual([
      "hc_attachment_subjects",
      "hc_measurement_subjects",
      undefined,
    ]);
    expect(statements.at(-1)).toBe("ANALYZE happyview_records");
  });

  it("include the collection items and tags indexes, each built concurrently and repeatably", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "009_collection_items_tags.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    expect(statements.map(concurrentIndexName)).toEqual([
      "hc_collection_items",
      "hc_collection_tags",
      undefined,
    ]);
    expect(statements.at(-1)).toBe("ANALYZE happyview_records");
  });

  it("include the evaluation evaluators index, built concurrently and repeatably", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "010_evaluation_evaluators.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    expect(statements.map(concurrentIndexName)).toEqual(["hc_evaluation_evaluators", undefined]);
    expect(statements.at(-1)).toBe("ANALYZE happyview_records");
  });

  it("include the activity contributor functions and indexes, each repeatable", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "011_activity_contributors.sql"), "utf8");
    expect(isNoTransaction(sql)).toBe(true);
    const statements = splitStatements(sql);
    expect(statements.map(concurrentIndexName)).toEqual([
      undefined,
      undefined,
      undefined,
      "hc_activity_contributors",
      "hc_contributor_information_identifier",
      undefined,
    ]);
    expect(
      statements
        .slice(0, 3)
        .every((statement) => statement.startsWith("CREATE OR REPLACE FUNCTION")),
    ).toBe(true);
    expect(statements.at(-1)).toBe("ANALYZE happyview_records");
  });
});
