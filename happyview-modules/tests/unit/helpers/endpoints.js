// Reads an endpoint's generated handler bundle and its query Lexicon from this
// package, so tests run the same Lua and parameter schema HappyView installs.
import { readFileSync } from "node:fs";

const packageRoot = new URL("../../../", import.meta.url);

/** The generated handler source of an endpoint, by name (`getActor`) or NSID. */
export function handlerSource(nameOrNsid) {
  const name = nameOrNsid.split(".").at(-1);
  return readFileSync(new URL(`lua/endpoints/${name}.lua`, packageRoot), "utf8");
}

/** The parsed Lexicon document of a query, by NSID. */
export function queryLexicon(id) {
  return JSON.parse(readFileSync(new URL(`lexicons/${id}.json`, packageRoot), "utf8"));
}
