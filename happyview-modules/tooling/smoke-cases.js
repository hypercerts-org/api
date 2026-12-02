/**
 * One smoke case per installed query. Seeds (real records) are discovered at runtime from
 * list endpoints, so nothing here pins data that could drift between environments.
 *
 * - phase 1: list endpoints that need no input; their first items become seeds.
 * - phase 2: everything that needs a seed. A case whose seed is missing is skipped, not failed,
 *   because an environment may legitimately have no data of that kind. Exception: the batch
 *   getProfiles/getOrganizations cases fail when the listing has fewer than two DIDs.
 *
 * Output shape is validated generically against the lexicon (see smoke.js); `check` adds
 * endpoint-specific invariants.
 */

/** @typedef {Record<string, any>} Seeds */
/** @typedef {import("./smoke-core.js").QueryParams} QueryParams */
/**
 * @typedef {object} SmokeCase
 * @property {1 | 2} phase
 * @property {(seeds: Seeds) => QueryParams | undefined} params undefined = no seed, skip.
 *   Throwing SmokeFailure reports the case as failed instead.
 * @property {(json: any) => Seeds} [collect] Seeds to record from a phase 1 response.
 * @property {(json: any, params: QueryParams) => string[]} [check] Extra invariants; [] = ok.
 */

const NS = {
  actor: "app.certified.actor",
  badge: "app.certified.badge",
  feed: "app.certified.feed",
  graph: "app.certified.graph",
  link: "app.certified.link",
  location: "app.certified.location",
  claim: "org.hypercerts.claim",
  collection: "org.hypercerts.collection",
  context: "org.hypercerts.context",
  entity: "org.hypercerts.entity",
  funding: "org.hypercerts.funding",
  vocab: "org.hypercerts.vocab",
  workscope: "org.hypercerts.workscope",
};

const LIST_PARAMS = () => ({ limit: 5 });

/** Thrown from `params` when missing seeds are a real failure, not an empty environment. */
export class SmokeFailure extends Error {}

/** DIDs of the first two listed items, for the batch `get*` cases. */
const firstTwoDids = (items) =>
  items
    .slice(0, 2)
    .map((i) => i?.did)
    .filter(Boolean);

/**
 * Batch lookups must be exercised with at least two DIDs. Fewer than two on the listing fails.
 * @param {string} seedKey @param {string} what
 */
function twoDids(seedKey, what) {
  return (s) => {
    const dids = s[seedKey] ?? [];
    if (dids.length < 2)
      throw new SmokeFailure(
        `need 2 ${what} DIDs from the listing to test batching, found ${dids.length}`,
      );
    return { actors: dids };
  };
}

/** Batch result must hold one non-null `field` per requested actor, in request order. */
const batchInOrder = (key, field) => (json, params) => {
  const items = json[key] ?? [];
  const got = items.map((i) => i?.actor);
  const errors = [];
  if (JSON.stringify(got) !== JSON.stringify(params.actors))
    errors.push(
      `${key} actors ${JSON.stringify(got)} do not match request order ${JSON.stringify(params.actors)}`,
    );
  const missing = items.filter((i) => !i?.[field]).map((i) => i?.actor);
  if (missing.length)
    errors.push(`no ${field} returned for listed actor(s): ${missing.join(", ")}`);
  return errors;
};

/** First word of at least 4 letters from the first string field found; a stable search term. */
export function searchTermFrom(record, fields = ["title", "name", "displayName"]) {
  for (const field of fields) {
    const value = record?.[field];
    const word = typeof value === "string" ? /\p{L}{4,}/u.exec(value)?.[0] : undefined;
    if (word) return word;
  }
  return undefined;
}

/** Phase 1 list case that records the first item's URI under `seedKey` plus any `extra` seeds. */
function listCase(arrayKey, seedKey, extra) {
  return {
    phase: 1,
    params: LIST_PARAMS,
    collect: (json) => ({
      [seedKey]: json[arrayKey]?.[0]?.uri,
      ...extra?.(json[arrayKey] ?? []),
    }),
  };
}

/** Phase 2 `get*` case taking one record URI. */
const getByUri = (seedKey) => ({
  phase: 2,
  params: (s) => (s[seedKey] ? { uri: s[seedKey] } : undefined),
});

/** Phase 2 list/search case with optional seed-derived params. */
const withSeed = (build, check) => ({
  phase: 2,
  params: (s) => {
    try {
      return build(s);
    } catch (error) {
      if (error instanceof SmokeFailure) throw error;
      return undefined;
    }
  },
  check,
});

const nonEmpty = (key) => (json) =>
  (json[key]?.length ?? 0) > 0
    ? []
    : [`search for a term taken from an existing record returned no ${key}`];

// Actor projection does not require a seed record to exist.
const projectionDid = "did:web:actor-smoke.example";

/** @param {any} actor @param {string} did @param {{ handleAllowed: boolean }} options */
function checkActorProjection(actor, did, { handleAllowed }) {
  const errors = [];
  if (actor?.did !== did) errors.push(`actor DID did not echo ${did}`);
  if (!actor || !Object.hasOwn(actor, "location")) errors.push("actor.location must be present");
  if (!handleAllowed && actor && Object.hasOwn(actor, "handle"))
    errors.push("actor.handle must be omitted: only getActor looks up handles");
  if (actor?.handle === null || actor?.handle === "handle.invalid")
    errors.push("actor.handle must be omitted when unresolved");
  return errors;
}

/** DID of the account a badge award is for: a DID subject, or the repository of a record subject. */
function awardSubjectDid(record) {
  const subject = record?.subject;
  if (typeof subject === "string") return subject;
  if (typeof subject?.did === "string") return subject.did;
  return typeof subject?.uri === "string" ? subject.uri.split("/")[2] : undefined;
}

/**
 * The derived response is the award subject's own answer to this award: consent read by membership
 * profiles. Its value classifies the status: accepted or rejected as written, anything else unanswered.
 * Holds for every responseMatch, so the check needs no parameter a deployment may predate.
 * @param {any} json
 */
export function checkRecipientResponse(json) {
  const award = json.badgeAward;
  const response = award?.recipientResponse;
  if (!response)
    return award?.responseStatus === "unanswered"
      ? []
      : [`responseStatus ${award?.responseStatus} without a recipientResponse`];
  const errors = [];
  if (response.did !== awardSubjectDid(award.record))
    errors.push(`recipientResponse is written by ${response.did}, not the award subject`);
  if (response.record?.badgeAward?.uri !== award.uri)
    errors.push("recipientResponse does not name this award");
  const value = response.record?.response;
  const expected = value === "accepted" || value === "rejected" ? value : "unanswered";
  if (award.responseStatus !== expected)
    errors.push(`responseStatus ${award.responseStatus} does not classify response ${value}`);
  return errors;
}

/**
 * The joined definition is the version the award names, by URI and CID, or null when that version is not
 * indexed. That is the default definitionMatch, which smoke uses so it needs no parameter a deployment may
 * predate.
 * @param {any} json
 */
export function checkAwardDefinition(json) {
  const award = json.badgeAward;
  const badge = award?.badge;
  if (!badge) return [];
  const named = award.record?.badge;
  if (badge.uri !== named?.uri) return ["badge is not the definition the award names"];
  if (badge.cid !== named?.cid) return ["badge is not the definition version the award names"];
  return [];
}

/** @param {any} json */
export function checkBadgeAward(json) {
  return [...checkRecipientResponse(json), ...checkAwardDefinition(json)];
}

/** @type {Record<string, SmokeCase>} */
export const SMOKE_CASES = {
  // ---- phase 1: lists that need no input ----
  [`${NS.actor}.listProfiles`]: listCase("profiles", "profileUri", (items) => ({
    actor: items[0]?.did,
    actors: firstTwoDids(items),
    profileTerm: searchTermFrom(items[0]?.record),
  })),
  [`${NS.actor}.listOrganizations`]: listCase("actors", "orgUri", (items) => ({
    org: items[0]?.did,
    orgs: firstTwoDids(items),
    orgTerm: searchTermFrom(items[0]?.organization?.record, ["legalName"]),
  })),
  [`${NS.badge}.listBadgeAwards`]: listCase("badgeAwards", "badgeAward"),
  [`${NS.badge}.listBadgeDefinitions`]: listCase(
    "badgeDefinitions",
    "badgeDefinition",
    (items) => ({
      badgeTerm: searchTermFrom(items[0]?.record),
    }),
  ),
  [`${NS.badge}.listBadgeResponses`]: listCase("badgeResponses", "badgeResponse"),
  [`${NS.graph}.listRecentFollows`]: {
    phase: 1,
    params: LIST_PARAMS,
    collect: (json) => {
      const follows = json.follows ?? [];
      return {
        follower: follows[0]?.did,
        followed: follows
          .map((f) => f.record?.subject)
          .find((subject) => typeof subject === "string" && subject.startsWith("did:")),
      };
    },
  },
  [`${NS.link}.listEvmLinks`]: listCase("evmLinks", "evmLink"),
  [`${NS.location}.listLocations`]: listCase("locations", "location"),
  [`${NS.claim}.listActivities`]: listCase("activities", "activity", (items) => ({
    activityTerm: searchTermFrom(items[0]?.record),
  })),
  [`${NS.claim}.listContributions`]: listCase("contributions", "contribution"),
  [`${NS.claim}.listContributorInformation`]: listCase(
    "contributorInformation",
    "contributorInformation",
  ),
  [`${NS.claim}.listRights`]: listCase("rights", "rights"),
  [`${NS.collection}.listCollections`]: listCase("collections", "collection", (items) => ({
    collectionTerm: searchTermFrom(items[0]?.record),
  })),
  [`${NS.context}.listAcknowledgements`]: listCase("acknowledgements", "acknowledgement"),
  [`${NS.context}.listAttachments`]: listCase("attachments", "attachment"),
  [`${NS.context}.listEvaluations`]: listCase("evaluations", "evaluation"),
  [`${NS.context}.listMeasurements`]: listCase("measurements", "measurement"),
  [`${NS.entity}.listFeatures`]: listCase("features", "feature"),
  [`${NS.funding}.listReceipts`]: listCase("receipts", "receipt"),
  [`${NS.vocab}.listVocabTags`]: listCase("vocabTags", "vocabTag"),
  [`${NS.workscope}.listWorkscopeTags`]: listCase("workscopeTags", "workscopeTag"),

  // ---- phase 2: get by URI ----
  [`${NS.badge}.getBadgeAward`]: { ...getByUri("badgeAward"), check: checkBadgeAward },
  [`${NS.badge}.getBadgeDefinition`]: getByUri("badgeDefinition"),
  [`${NS.badge}.getBadgeResponse`]: getByUri("badgeResponse"),
  [`${NS.link}.getEvmLink`]: getByUri("evmLink"),
  [`${NS.location}.getLocation`]: getByUri("location"),
  [`${NS.claim}.getActivity`]: getByUri("activity"),
  [`${NS.claim}.getContribution`]: getByUri("contribution"),
  [`${NS.claim}.getContributorInformation`]: getByUri("contributorInformation"),
  [`${NS.claim}.getRights`]: getByUri("rights"),
  [`${NS.collection}.getCollection`]: getByUri("collection"),
  [`${NS.context}.getAcknowledgement`]: getByUri("acknowledgement"),
  [`${NS.context}.getAttachment`]: getByUri("attachment"),
  [`${NS.context}.getEvaluation`]: getByUri("evaluation"),
  [`${NS.context}.getMeasurement`]: getByUri("measurement"),
  [`${NS.entity}.getFeature`]: getByUri("feature"),
  [`${NS.funding}.getReceipt`]: getByUri("receipt"),
  [`${NS.vocab}.getVocabTag`]: getByUri("vocabTag"),
  [`${NS.workscope}.getWorkscopeTag`]: getByUri("workscopeTag"),

  // ---- phase 2: actors, graph, feed ----
  [`${NS.actor}.getActor`]: withSeed(
    (s) => ({ actor: s.org ?? s.actor ?? projectionDid }),
    (json, params) =>
      checkActorProjection(json.actor, String(params.actor), { handleAllowed: true }),
  ),
  [`${NS.actor}.getActors`]: withSeed(
    (s) => {
      const did = s.org ?? s.actor ?? projectionDid;
      return { actors: [did, s.actor ?? projectionDid, did] };
    },
    (json, params) => {
      const actors = json.actors ?? [];
      if (!Array.isArray(params.actors) || actors.length !== params.actors.length)
        return ["actor view count did not match input occurrences"];
      return params.actors.flatMap((did, index) =>
        checkActorProjection(actors[index], did, { handleAllowed: false }),
      );
    },
  ),
  [`${NS.actor}.getProfile`]: withSeed((s) => ({ actor: need(s.actor) })),
  [`${NS.actor}.getProfiles`]: withSeed(
    twoDids("actors", "profile"),
    batchInOrder("profiles", "profile"),
  ),
  [`${NS.actor}.getOrganization`]: withSeed((s) => ({ actor: need(s.org) })),
  [`${NS.actor}.getOrganizations`]: withSeed(
    twoDids("orgs", "organization"),
    batchInOrder("organizations", "organization"),
  ),
  [`${NS.actor}.searchProfiles`]: withSeed(
    (s) => ({ search: need(s.profileTerm) }),
    nonEmpty("profiles"),
  ),
  [`${NS.actor}.searchOrganizations`]: withSeed(
    (s) => ({ search: need(s.orgTerm) }),
    nonEmpty("actors"),
  ),
  [`${NS.badge}.searchBadgeDefinitions`]: withSeed(
    (s) => ({ search: need(s.badgeTerm) }),
    nonEmpty("badgeDefinitions"),
  ),
  [`${NS.claim}.searchActivities`]: withSeed(
    (s) => ({ search: need(s.activityTerm) }),
    nonEmpty("activities"),
  ),
  [`${NS.collection}.searchCollections`]: withSeed(
    (s) => ({ search: need(s.collectionTerm) }),
    nonEmpty("collections"),
  ),
  [`${NS.collection}.listCollectionItems`]: withSeed((s) => ({
    collection: need(s.collection),
    limit: 5,
  })),
  [`${NS.graph}.getFollow`]: withSeed((s) => ({
    actor: need(s.follower),
    subject: need(s.followed),
  })),
  [`${NS.graph}.getFollows`]: withSeed((s) => ({
    actor: need(s.follower),
    subjects: [need(s.followed)],
  })),
  [`${NS.graph}.getFollowerCounts`]: withSeed((s) => ({
    subjects: [need(s.followed), need(s.follower)],
  })),
  [`${NS.graph}.listActorFollowers`]: withSeed((s) => ({ actor: need(s.followed), limit: 5 })),
  [`${NS.graph}.listActorFollowing`]: withSeed((s) => ({ actor: need(s.follower), limit: 5 })),
  [`${NS.graph}.listEntityFollowers`]: withSeed((s) => ({
    entity: need(s.entity ?? s.collection),
    limit: 5,
  })),
  [`${NS.graph}.listEntityFollowing`]: withSeed((s) => ({
    actor: need(s.entityFollower ?? s.follower),
    limit: 5,
  })),
  [`${NS.graph}.getEntityFollow`]: withSeed((s) => ({
    actor: need(s.entityFollower),
    entity: need(s.entity),
  })),
  [`${NS.graph}.getEntityFollows`]: withSeed((s) => ({
    actor: need(s.entityFollower),
    entities: [need(s.entity)],
  })),
  [`${NS.feed}.getLikes`]: withSeed((s) => ({ subject: need(s.activity), limit: 5 })),
  [`${NS.feed}.getReposts`]: withSeed((s) => ({ subject: need(s.activity), limit: 5 })),
  [`${NS.feed}.getReactionCounts`]: withSeed((s) => ({ subjects: [need(s.activity)] })),
  [`${NS.feed}.getActorLikes`]: withSeed((s) => ({ actor: need(s.follower), limit: 5 })),
  [`${NS.feed}.getActorReposts`]: withSeed((s) => ({ actor: need(s.follower), limit: 5 })),
  [`${NS.feed}.getActorReactions`]: withSeed((s) => ({
    actor: need(s.follower),
    subjects: [need(s.activity)],
  })),
  [`${NS.context}.getCommentCounts`]: withSeed((s) => ({ subjects: [need(s.activity)] })),
};

/** Throws (caught by withSeed → skip) when a seed was not discovered. */
function need(value) {
  if (value === undefined || value === null || value === "") throw new Error("missing seed");
  return value;
}

/**
 * Entity follows have no list endpoint of their own, so take one from the recent-follows feed
 * (it mixes account and entity follows). Returns no seeds when the feed has none; dependent
 * cases then skip. A failed request is returned as `error` so it is reported, not skipped.
 * @param {(nsid: string, params: QueryParams) => Promise<{ status: number; json: any; error?: string }>} get
 * @returns {Promise<{ seeds: Seeds; error?: string }>}
 */
export async function discoverEntityFollow(get) {
  const res = await get(`${NS.graph}.listRecentFollows`, { limit: 100 });
  if (res.status !== 200 || !Array.isArray(res.json?.follows)) {
    const why = res.status === 0 ? res.error : `HTTP ${res.status}`;
    return { seeds: {}, error: `listRecentFollows discovery failed: ${why ?? "no follows array"}` };
  }
  const follow = res.json.follows.find(
    (f) => f.record?.$type === "app.certified.graph.entityFollow" && f.record?.subject?.uri,
  );
  return { seeds: follow ? { entity: follow.record.subject.uri, entityFollower: follow.did } : {} };
}
