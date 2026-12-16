// Runs generated handlers with a stand-in for HappyView's `http` global, so
// handle input can be resolved without a network. Each request to the stub is
// answered by the next reply in order; a missing reply or `{ throws: true }`
// fails the way a transport error does.
import { lua } from "../list-cases/harness.js";

export const RESOLVER = "https://resolver.example";
export const MINI_DOC = `${RESOLVER}/xrpc/blue.microcosm.identity.resolveMiniDoc?identifier=`;

/** A resolveMiniDoc reply naming `did` and `handle`. */
export function miniDoc(did, handle) {
  return {
    status: 200,
    body: JSON.stringify({ did, handle, pds: "https://pds.example", signing_key: "zKey" }),
  };
}

/**
 * The handler source with the resolver stub before it and a wrapper after it.
 * A result comes back as `{ response, resolverRequests, resolverUrls }`; an
 * error keeps its `Name: message` and ends with ` [resolver requests: N]`.
 */
export function withResolverStub(source, replies = []) {
  return `HTTP_CALLS = {}
http = { get = function(url)
  HTTP_CALLS[#HTTP_CALLS + 1] = url
  local reply = (${lua(replies)})[#HTTP_CALLS]
  if not reply or reply.throws then error("fixture transport failure") end
  return reply
end }
${source}
do
  local inner = handle
  function handle()
    local ok, result = pcall(inner)
    if not ok then error(tostring(result) .. " [resolver requests: " .. #HTTP_CALLS .. "]", 0) end
    return { response = result, resolverRequests = #HTTP_CALLS, resolverUrls = HTTP_CALLS }
  end
end
`;
}

/** Splits a stubbed outcome's error into its message and resolver request count. */
export function stubbedError(error) {
  const match = /^(.*) \[resolver requests: (\d+)\]$/s.exec(error ?? "");
  return match ? { message: match[1], resolverRequests: Number(match[2]) } : undefined;
}
