export const DEFAULT_SERVER_URL = "https://api.test.hypercerts.dev";

export const PRESENTATION_DESCRIPTION = `Explore public Hypercerts XRPC queries. Browse endpoints, inspect parameters, and try requests against your selected server.

**TypeScript** · Choose TypeScript in any request example to copy a typed call. Install the [API package and its peers](https://docs.hypercerts.org/reference/typescript/api) once:

\`\`\`sh
npm install @hypercerts-org/api @hypercerts-org/lexicon @atproto/lex
\`\`\`

Reuse one \`Client\` per server. It validates responses by default. Replace example DIDs and AT-URIs with identifiers from your server.`;

/**
 * Validate and normalize a server base URL for the request client.
 * @param {string} input
 */
export function normalizeBaseUrl(input) {
  let url;
  const candidate = input.trim();
  try {
    url = new URL(candidate);
  } catch {
    throw new TypeError("Enter a complete http(s) base URL, such as https://api.example.test.");
  }

  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    candidate.includes("?") ||
    candidate.includes("#")
  ) {
    throw new TypeError("Use an http(s) base URL without credentials, a query, or a fragment.");
  }

  const pathname = url.pathname;
  let pathnameEnd = pathname.length;
  while (pathnameEnd > 0 && pathname[pathnameEnd - 1] === "/") {
    pathnameEnd--;
  }

  return `${url.origin}${pathname.slice(0, pathnameEnd)}`;
}

/**
 * Parse build-time server choices. The first configured server is the default;
 * omitting the variable keeps the bundled API test URL.
 * @param {string | undefined} input
 */
export function parseHappyviewServers(input) {
  if (input === undefined) {
    return [{ label: "API test", url: DEFAULT_SERVER_URL }];
  }

  let configured;
  try {
    configured = JSON.parse(input);
  } catch {
    throw new TypeError(
      'VITE_HAPPYVIEW_SERVERS must be a JSON array of {"label","url"} entries. Set valid JSON or unset it to use the API test URL.',
    );
  }
  if (!Array.isArray(configured) || configured.length === 0) {
    throw new TypeError(
      'VITE_HAPPYVIEW_SERVERS must contain at least one {"label","url"} entry. Add a server or unset it to use the API test URL.',
    );
  }

  const seenUrls = new Set();
  return configured.map((server, index) => {
    const entry = `VITE_HAPPYVIEW_SERVERS entry ${index + 1}`;
    if (
      !server ||
      typeof server !== "object" ||
      Array.isArray(server) ||
      typeof server.label !== "string" ||
      !server.label.trim() ||
      typeof server.url !== "string"
    ) {
      throw new TypeError(
        `${entry} needs a non-empty label and an http(s) URL. Fix the entry or remove it.`,
      );
    }

    let url;
    try {
      url = normalizeBaseUrl(server.url);
      // Older Vercel configurations still name the retired test origin.
      if (url === "https://test.api.hypercerts.dev") url = DEFAULT_SERVER_URL;
    } catch (error) {
      throw new TypeError(`${entry} has an invalid URL: ${error.message}`);
    }
    if (seenUrls.has(url)) {
      throw new TypeError(
        `${entry} repeats ${url}. Remove the duplicate URL or choose a different server.`,
      );
    }
    seenUrls.add(url);
    return { label: server.label.trim(), url };
  });
}

/**
 * Make an in-memory presentation copy without changing generated artifacts.
 * @param {Record<string, any>} source
 * @param {string} [serverUrl]
 * @param {string} [introduction]
 */
export function createPresentationSpec(
  source,
  serverUrl = DEFAULT_SERVER_URL,
  introduction = PRESENTATION_DESCRIPTION,
) {
  const spec = structuredClone(source);
  spec.info = {
    ...spec.info,
    description: introduction,
  };
  spec.servers = [{ url: serverUrl, description: "Selected server" }];

  // Scalar updates its HTTP examples but treats custom samples as literal text.
  for (const path of Object.values(spec.paths)) {
    for (const sample of [path.get, path.post].flatMap((op) => op?.["x-codeSamples"] ?? [])) {
      if (sample.lang === "typescript") {
        sample.source = sample.source.replaceAll(JSON.stringify(source.servers[0].url), () =>
          JSON.stringify(serverUrl),
        );
      }
    }
  }

  stripPresentationExtensions(spec);
  return spec;
}

/**
 * @param {unknown} value
 */
function stripPresentationExtensions(value) {
  if (Array.isArray(value)) {
    for (const item of value) stripPresentationExtensions(item);
    return;
  }
  if (!value || typeof value !== "object") return;

  for (const [key, child] of Object.entries(value)) {
    if (key.startsWith("x-") && key !== "x-lexicon-maxGraphemes" && key !== "x-codeSamples") {
      delete value[key];
    } else {
      stripPresentationExtensions(child);
    }
  }
}
