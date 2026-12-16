// Follows a list's cursors to the last page and fails if the walk does not end.
import assert from "node:assert/strict";

/**
 * Every page of a cursor walk. `fetchPage(params)` returns one response body;
 * the walk passes each page's `cursor` to the next request until a page has
 * none. A repeated cursor or more than `maxPages` pages fails the test.
 */
export async function walk(fetchPage, params = {}, maxPages = 100) {
  const pages = [];
  const cursors = new Set();
  let cursor;
  do {
    assert.ok(pages.length < maxPages, `the walk did not end within ${maxPages} pages`);
    const page = await fetchPage(cursor ? { ...params, cursor } : params);
    pages.push(page);
    cursor = page.cursor;
    if (cursor) {
      assert.ok(!cursors.has(cursor), "the walk repeated a cursor");
      cursors.add(cursor);
    }
  } while (cursor);
  return pages;
}
