import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createHttpClient,
  parseFlags,
  renderSummary,
  resolveBaseUrl,
  writeFailedChecks,
  writeStepSummary,
} from "./smoke-core.js";

/**
 * Deep, read-only checks on live data: pagination walks, 100-subject batches and loose
 * cross-endpoint count invariants. Ported from the one-off Python e2e run.
 *
 * Live data keeps changing, so no check pins a number. Counts are compared with `near`
 * (a small absolute/relative drift allowance) and everything else is >=, <= or non-empty.
 * Requests are sequential and paced; invalid-input behaviour is deliberately not tested here.
 */

const PACE_MS = 300;
const TIMEOUT_MS = 30_000;
const MAX_PAGES = 60;
const FAKE_DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const FAKE_URI = `at://${FAKE_DID}/org.hypercerts.collection/3zzzzzzzzzzzz`;
const GRAPH = "app.certified.graph";
const FEED = "app.certified.feed";
const FC = `${GRAPH}.getFollowerCounts`;
const CC = "org.hypercerts.context.getCommentCounts";
const LB = "app.certified.badge.listBadgeAwards";

/** Counts from two live reads may differ by a little between requests. */
export function near(a, b) {
  return Math.abs(a - b) <= Math.max(3, 0.02 * Math.max(a, b));
}

/** Thrown to mark a check as not applicable in this environment. */
export class Skip extends Error {}
const need = (value, what) => {
  if (value === undefined || value === null || (Array.isArray(value) && !value.length))
    throw new Skip(`no ${what} in this environment`);
  return value;
};
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};

/**
 * @param {ReturnType<typeof createHttpClient>["get"]} get
 * @param {string} nsid @param {Record<string, any>} params @param {string} key @param {number} limit
 */
export async function walk(get, nsid, params, key, limit = 100, maxPages = MAX_PAGES) {
  const items = [];
  const totals = new Set();
  let cursor;
  let pages = 0;
  do {
    const res = await get(nsid, { ...params, limit, ...(cursor ? { cursor } : {}) });
    expect(res.status === 200, `${nsid} page ${pages + 1} returned HTTP ${res.status}`);
    pages += 1;
    if (typeof res.json.totalCount === "number") totals.add(res.json.totalCount);
    items.push(...res.json[key]);
    cursor = res.json.cursor;
  } while (cursor && pages < maxPages);
  return { items, pages, totals: [...totals], complete: !cursor };
}

const unique = (xs) => new Set(xs).size === xs.length;

/** Core of every walk check: no duplicates, and (when complete) totalCount agrees with the walk. */
function expectConsistentWalk(w, idOf, label) {
  const ids = w.items.map(idOf);
  expect(unique(ids), `${label}: duplicate items across pages`);
  if (w.complete && w.totals.length) {
    const last = w.totals[w.totals.length - 1];
    expect(near(last, ids.length), `${label}: totalCount ${last} vs ${ids.length} items walked`);
  }
  return `walked ${ids.length} in ${w.pages} page(s)${w.complete ? "" : " (capped)"}`;
}

// HappyView can proxy unknown methods to the authority's PDS. On older
// deployments that PDS returns AuthMissing even though searchActors is public.
function unavailableMethod({ status, json }) {
  if (status === 401) {
    return json?.error === "AuthMissing" && json?.message === "Authentication Required";
  }
  return (
    (status === 400 || status === 404) &&
    (json?.error === "MethodNotImplemented" || json?.message === "Unknown method")
  );
}

export function buildChecks(get) {
  /** @type {Record<string, any>} */
  const s = {};
  /** @type {Array<[string, () => Promise<string>]>} */
  const checks = [];
  const check = (name, fn) => checks.push([name, fn]);
  const getOk = async (nsid, params) => {
    const res = await get(nsid, params);
    expect(res.status === 200, `${nsid} returned HTTP ${res.status}`);
    return res.json;
  };
  // Nightly runs main's checks against every environment. One that has not
  // deployed a parameter yet rejects it as unknown: skip the check there.
  const getOkIfSupported = async (nsid, params, { probeMethod = false } = {}) => {
    const res = await get(nsid, params);
    if (probeMethod && unavailableMethod(res)) {
      throw new Skip(`${nsid} is not available here yet`);
    }
    if (res.status !== 200 && String(res.json?.message ?? "").includes("unknown query parameter")) {
      throw new Skip(`${nsid.split(".").at(-1)} does not accept these parameters here yet`);
    }
    expect(res.status === 200, `${nsid} returned HTTP ${res.status}`);
    return res.json;
  };

  check("discover: recent follows", async () => {
    const w = await walk(get, `${GRAPH}.listRecentFollows`, {}, "follows", 100, 3);
    const dids = w.items
      .map((f) => f.record?.subject)
      .filter((x) => typeof x === "string" && x.startsWith("did:"));
    const tally = new Map();
    for (const d of dids) tally.set(d, (tally.get(d) ?? 0) + 1);
    s.actors = [...tally]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([d]) => d);
    s.entities = [...new Set(w.items.map((f) => f.record?.subject?.uri).filter(Boolean))].slice(
      0,
      4,
    );
    s.entityFollower = w.items.find((f) => f.record?.subject?.uri)?.did;
    need(s.actors, "followed accounts");
    return `${s.actors.length} accounts, ${s.entities.length} entities`;
  });

  check(
    "getFollowerCounts: mixed batch keeps order, unknowns are 0, duplicates repeated",
    async () => {
      const subjects = [
        ...s.entities.slice(0, 2),
        ...need(s.actors, "followed accounts"),
        FAKE_DID,
        FAKE_URI,
        s.actors[0],
      ];
      const { counts } = await getOk(FC, { subjects });
      expect(
        JSON.stringify(counts.map((c) => c.subject)) === JSON.stringify(subjects),
        "counts not in request order",
      );
      expect(
        counts.every((c) => Number.isInteger(c.followerCount) && c.followerCount >= 0),
        "followerCount not a non-negative integer",
      );
      const byKey = new Map(counts.map((c) => [c.subject, c.followerCount]));
      expect(
        byKey.get(FAKE_DID) === 0 && byKey.get(FAKE_URI) === 0,
        "unknown subjects should count 0",
      );
      expect(
        counts.at(-1).followerCount === counts[s.entities.slice(0, 2).length].followerCount,
        "duplicate subject got a different count",
      );
      s.followerCounts = byKey;
      return `${counts.length} counts`;
    },
  );

  check("getFollowerCounts: every recently followed account has >= 1 follower", async () => {
    const { counts } = await getOk(FC, { subjects: need(s.actors, "followed accounts") });
    const zero = counts.filter((c) => c.followerCount < 1).map((c) => c.subject);
    expect(
      !zero.length,
      `accounts from the recent-follows feed with 0 followers: ${zero.join(", ")}`,
    );
    return `${counts.length} accounts`;
  });

  check("getFollowerCounts: 100 DIDs in one request", async () => {
    const subjects = Array.from(
      { length: 100 },
      (_, i) => `did:plc:${String(i).padStart(24, "0")}`,
    );
    const { counts } = await getOk(FC, { subjects });
    expect(counts.length === 100, `expected 100 counts, got ${counts.length}`);
    return "100 counts";
  });

  check("getActors: 100 DID occurrences preserve order and duplicates", async () => {
    // Exercise the occurrence limit without triggering 50 serial upstream lookups.
    const dids = need(s.actors, "followed accounts").slice(0, 2);
    const requested = Array.from({ length: 100 }, (_, i) => dids[i % dids.length]);
    const { actors } = await getOk("app.certified.actor.getActors", { actors: requested });
    expect(
      JSON.stringify(actors.map(({ did }) => did)) === JSON.stringify(requested),
      "actors not in request order",
    );
    expect(
      JSON.stringify(actors[0]) === JSON.stringify(actors[dids.length]),
      "duplicate DID got a different view",
    );
    return "100 actor views";
  });

  check("getFollowerCounts: 50 realistic entity URIs in one request", async () => {
    const subjects = Array.from(
      { length: 50 },
      (_, i) =>
        `at://did:plc:${"a".repeat(24)}/org.hypercerts.collection/3mvnvx${String(i).padStart(7, "0")}`,
    );
    const { counts } = await getOk(FC, { subjects });
    expect(
      counts.length === 50 && counts.every((c) => c.followerCount === 0),
      "unknown entities should all count 0",
    );
    return "50 counts";
  });

  check(
    "listEntityFollowing: all relationships and resolved project totals match walks",
    async () => {
      const actor = need(s.entityFollower, "entity follower");
      const endpoint = `${GRAPH}.listEntityFollowing`;
      const params = { actor, includeTotal: "true" };
      const all = await walk(get, endpoint, params, "entities");
      const projects = await walk(
        get,
        endpoint,
        { ...params, collectionTypes: ["project"] },
        "entities",
      );
      const isProject = ({ entity }) =>
        entity?.$type === "org.hypercerts.collection.getCollection#collectionView" &&
        entity.record.type === "project";
      expect(projects.items.every(isProject), "non-project in filtered walk");
      expect(all.totals.length && projects.totals.length, "missing entity following totals");
      if (all.complete && projects.complete)
        expect(
          near(all.items.filter(isProject).length, projects.items.length),
          "project walk disagrees with all follows",
        );
      return [all, projects].map((w) => expectConsistentWalk(w, (f) => f.uri, endpoint)).join("; ");
    },
  );

  check("getActorLikes and getActorReposts: opt-in totals match walks", async () => {
    const actor = need(s.entityFollower, "entity follower");
    const notes = [];
    for (const [nsid, key] of [
      [`${FEED}.getActorLikes`, "likes"],
      [`${FEED}.getActorReposts`, "reposts"],
    ]) {
      const off = await getOkIfSupported(nsid, { actor, limit: 1, includeTotal: "false" });
      expect(!("totalCount" in off), `${nsid}: totalCount present with includeTotal=false`);
      const w = await walk(get, nsid, { actor, includeTotal: "true" }, key);
      expect(w.totals.length, `${nsid}: includeTotal=true gave no totalCount`);
      notes.push(expectConsistentWalk(w, (r) => r.uri, nsid));
    }
    return notes.join("; ");
  });

  check("listEntityFollowers walk vs getFollowerCounts", async () => {
    const entity = need(s.entities, "followed entity")[0];
    const w = await walk(get, `${GRAPH}.listEntityFollowers`, { entity }, "followers");
    const note = expectConsistentWalk(w, (f) => f.did, "listEntityFollowers");
    s.entityFollowersWalk = w;
    const count = s.followerCounts?.get(entity);
    if (w.complete && count !== undefined)
      expect(near(count, w.items.length), `getFollowerCounts ${count} vs ${w.items.length} walked`);
    return note;
  });

  check("listEntityFollowers small pages (limit=7) match the large-page walk", async () => {
    const entity = need(s.entities, "followed entity")[0];
    const small = await walk(get, `${GRAPH}.listEntityFollowers`, { entity }, "followers", 7);
    const note = expectConsistentWalk(small, (f) => f.did, "limit=7");
    expect(
      small.totals.length <= 2,
      `totalCount changed ${small.totals.length} times during the walk`,
    );
    const large = s.entityFollowersWalk;
    if (small.complete && large?.complete) {
      const largeIds = new Set(large.items.map((f) => f.did));
      const shared = small.items.filter((f) => largeIds.has(f.did)).length;
      const most = Math.max(small.items.length, large.items.length);
      // Live data can change between walks, so allow the same drift as near().
      expect(
        near(shared, most),
        `limit=7 and limit=100 walks share ${shared} of ${most} followers`,
      );
    }
    return note;
  });

  check("listActorFollowers walks vs getFollowerCounts", async () => {
    const actors = need(s.actors, "followed accounts").slice(0, 3);
    const notes = [];
    for (const actor of actors) {
      const w = await walk(get, `${GRAPH}.listActorFollowers`, { actor }, "followers");
      notes.push(
        expectConsistentWalk(w, (f) => f.did ?? f.uri, `listActorFollowers ${actor.slice(-6)}`),
      );
      const count = s.followerCounts?.get(actor);
      if (w.complete && count !== undefined)
        expect(
          near(count, w.items.length),
          `${actor.slice(-6)}: count ${count} vs ${w.items.length} walked`,
        );
    }
    return notes.join("; ");
  });

  check("discover: commented subjects", async () => {
    const w = await walk(
      get,
      "org.hypercerts.context.listAttachments",
      { contentTypes: "comment" },
      "attachments",
      100,
      5,
    );
    const tally = new Map();
    for (const a of w.items)
      for (const sub of a.record?.subjects ?? [])
        if (sub.uri) tally.set(sub.uri, (tally.get(sub.uri) ?? 0) + 1);
    s.commented = [...tally]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([u]) => u);
    need(s.commented, "comment attachments");
    return `${s.commented.length} subjects`;
  });

  check("getCommentCounts: batch order, unknown = 0, >= 1 for commented subjects", async () => {
    const subjects = [...need(s.commented, "commented subjects"), FAKE_URI, s.commented[0]];
    const { counts } = await getOk(CC, { subjects });
    expect(
      JSON.stringify(counts.map((c) => c.subject)) === JSON.stringify(subjects),
      "counts not in request order",
    );
    const bySubject = new Map(counts.map((c) => [c.subject, c.commentCount]));
    expect(bySubject.get(FAKE_URI) === 0, "unknown subject should count 0");
    const low = s.commented.filter((u) => (bySubject.get(u) ?? 0) < 1);
    expect(
      !low.length,
      `subjects with comment attachments but commentCount < 1: ${low.join(", ")}`,
    );
    s.commentCounts = bySubject;
    return `${counts.length} counts`;
  });

  check("getCommentCounts vs listAttachments walk (limit=1)", async () => {
    const notes = [];
    for (const subject of need(s.commented, "commented subjects").slice(0, 3)) {
      const w = await walk(
        get,
        "org.hypercerts.context.listAttachments",
        { subjects: subject, contentTypes: "comment" },
        "attachments",
        1,
        30,
      );
      expect(unique(w.items.map((a) => a.uri)), "duplicate attachments across pages");
      const count = s.commentCounts?.get(subject);
      if (w.complete && count !== undefined)
        expect(near(count, w.items.length), `count ${count} vs ${w.items.length} walked`);
      notes.push(`${w.items.length}`);
    }
    return `walked ${notes.join("/")}`;
  });

  // 100 realistic ~80-character activity URIs hit a server-side limit (HTTP 500 on Test), so
  // this check stays at 50; do not raise it without checking the current limit.
  check("getCommentCounts: 50 subjects in one request", async () => {
    const subjects = Array.from(
      { length: 50 },
      (_, i) =>
        `at://did:plc:${"a".repeat(24)}/org.hypercerts.claim.activity/3mzfw${String(i).padStart(8, "0")}`,
    );
    const { counts } = await getOk(CC, { subjects });
    expect(counts.length === 50, `expected 50 counts, got ${counts.length}`);
    return "50 counts";
  });

  for (const [nsid, key] of [
    [LB, "badgeAwards"],
    ["org.hypercerts.claim.listActivities", "activities"],
    ["org.hypercerts.collection.listCollections", "collections"],
    ["org.hypercerts.funding.listReceipts", "receipts"],
    ["app.certified.actor.listProfiles", "profiles"],
    ["app.certified.badge.listBadgeDefinitions", "badgeDefinitions"],
    ["app.certified.badge.listBadgeResponses", "badgeResponses"],
    ["app.certified.location.listLocations", "locations"],
    ["org.hypercerts.context.listAttachments", "attachments"],
    ["org.hypercerts.context.listEvaluations", "evaluations"],
    ["org.hypercerts.context.listMeasurements", "measurements"],
    ["org.hypercerts.context.listAcknowledgements", "acknowledgements"],
    ["org.hypercerts.entity.listFeatures", "features"],
    ["org.hypercerts.claim.listContributions", "contributions"],
    ["org.hypercerts.claim.listContributorInformation", "contributorInformation"],
    ["org.hypercerts.claim.listRights", "rights"],
    ["app.certified.link.listEvmLinks", "evmLinks"],
    ["org.hypercerts.vocab.listVocabTags", "vocabTags"],
    ["org.hypercerts.workscope.listWorkscopeTags", "workscopeTags"],
    ["app.certified.actor.listOrganizations", "actors"],
  ]) {
    check(`${nsid.split(".").at(-1)}: totalCount only when includeTotal=true`, async () => {
      const plain = await getOk(nsid, { limit: 5 });
      expect(!("totalCount" in plain), "totalCount present without includeTotal");
      if (!nsid.startsWith("app.certified.actor.") && plain[key].length) {
        const uris = plain[key].map((record) => record.uri);
        const batch = await getOkIfSupported(nsid, {
          uris: [...uris].reverse().concat(uris[0]),
          includeTotal: "true",
          limit: uris.length,
        });
        expect(batch.totalCount === uris.length, "URI batch should count each record once");
        expect(
          batch[key].map((record) => record.uri).join() === uris.join(),
          "URI batch did not preserve list order",
        );
      }
      const off = await getOkIfSupported(nsid, { limit: 5, includeTotal: "false" });
      expect(!("totalCount" in off), "totalCount present with includeTotal=false");
      const on = await getOkIfSupported(nsid, { limit: 1, includeTotal: "true" });
      expect(
        Number.isSafeInteger(on.totalCount) && on.totalCount >= on[key].length,
        "includeTotal=true gave no usable totalCount",
      );
      const hasMore = on.totalCount > on[key].length;
      // Evaluations may issue a scan continuation even if all remaining rows are unrepresentable.
      if (key !== "evaluations" || hasMore) {
        expect(Boolean(on.cursor) === hasMore, "totalCount disagrees with cursor");
      }
      return `total ${on.totalCount}`;
    });
  }

  check("listBadgeDefinitions: awardCount matches listBadgeAwards totals", async () => {
    const plain = await getOk("app.certified.badge.listBadgeDefinitions", { limit: 5 });
    expect(
      plain.badgeDefinitions.every((definition) => !("awardCount" in definition)),
      "awardCount present without includeAwardCount",
    );
    const { badgeDefinitions } = await getOkIfSupported(
      "app.certified.badge.listBadgeDefinitions",
      {
        limit: 5,
        includeAwardCount: "true",
      },
    );
    need(badgeDefinitions, "badge definitions");
    for (const definition of badgeDefinitions) {
      // Certified's rule: the allowed issuers are the entries' DIDs; none means anyone.
      const list = definition.record.allowedIssuers;
      const authors = (Array.isArray(list) ? list : []).flatMap((issuer) =>
        typeof issuer?.did === "string" ? [issuer.did] : [],
      );
      const awards = await getOk(LB, {
        badgeUris: definition.uri,
        ...(authors.length > 0 && { authors }),
        responses: ["accepted", "unanswered"],
        includeTotal: "true",
        limit: 1,
      });
      expect(
        near(definition.awardCount, awards.totalCount),
        `${definition.uri}: awardCount ${definition.awardCount} vs listBadgeAwards ${awards.totalCount}`,
      );
    }
    return `${badgeDefinitions.length} definitions`;
  });

  check(
    "listProfiles: hasOrganizationRecord splits the total, excludeUnlisted never adds",
    async () => {
      const profiles = "app.certified.actor.listProfiles";
      const count = async (params) =>
        (await getOkIfSupported(profiles, { ...params, includeTotal: "true", limit: 1 }))
          .totalCount;
      const all = await count({});
      const withOrganization = await count({ hasOrganizationRecord: "true" });
      const without = await count({ hasOrganizationRecord: "false" });
      const listed = await count({ excludeUnlisted: "true" });
      expect(
        near(all, withOrganization + without),
        `${all} profiles vs ${withOrganization} + ${without}`,
      );
      expect(listed <= all, `excludeUnlisted counted ${listed} of ${all}`);
      const { actors } = await getOkIfSupported("app.certified.actor.listOrganizations", {
        excludeUnlisted: "true",
        limit: 100,
      });
      expect(
        actors.every((actor) => actor.organization?.record.visibility !== "unlisted"),
        "excludeUnlisted returned an unlisted organization",
      );
      return `${all} profiles: ${withOrganization} with an organization record, ${listed} listed`;
    },
  );

  check(
    "searchCollections: relevance walk ranks every match once, best first, and counts them",
    async () => {
      const search = "org.hypercerts.collection.searchCollections";
      const { collections } = await getOk("org.hypercerts.collection.listCollections", {
        limit: 5,
      });
      const term = need(
        collections
          .flatMap((collection) =>
            String(collection.record?.title ?? "")
              .toLowerCase()
              .split(/\s+/),
          )
          .find((word) => /^[a-z0-9]{4,}$/.test(word)),
        "collection title word",
      );
      const counted = { search: term, includeTotal: "true" };
      await getOkIfSupported(search, { ...counted, sortBy: "relevance", limit: 1 });
      const ranked = await walk(
        get,
        search,
        { ...counted, sortBy: "relevance" },
        "collections",
        25,
        8,
      );
      const plain = await walk(get, search, counted, "collections", 25, 8);
      expectConsistentWalk(ranked, (c) => c.uri, "relevance walk");
      expectConsistentWalk(plain, (c) => c.uri, "createdAt walk");
      if (ranked.complete && plain.complete) {
        const sorted = (w) =>
          w.items
            .map((c) => c.uri)
            .sort()
            .join();
        expect(
          sorted(ranked) === sorted(plain),
          "relevance and createdAt returned different matches",
        );
      }
      // The API's rank for the title; description-only matches rank lowest.
      const rank = (title) => {
        const name = String(title ?? "").toLowerCase();
        if (name.trim() === term) return 5;
        if (name.trim().startsWith(term)) return 4;
        if ([..." -_.@/"].some((boundary) => name.includes(boundary + term))) return 3;
        return name.includes(term) ? 2 : 1;
      };
      const ranks = ranked.items.map((c) => rank(c.record?.title));
      expect(
        ranks.every((value, index) => index === 0 || value <= ranks[index - 1]),
        `ranks not in order for "${term}": ${ranks.join(",")}`,
      );
      return `"${term}": ${ranked.items.length} matches, best rank ${ranks[0] ?? "none"}`;
    },
  );

  check(
    "searchActors: one view per account in both sort modes, and totals split by organization record",
    async () => {
      const search = "app.certified.actor.searchActors";
      const { profiles } = await getOk("app.certified.actor.listProfiles", { limit: 5 });
      const term = need(
        profiles
          .flatMap((profile) =>
            String(profile.record?.displayName ?? "")
              .toLowerCase()
              .split(/\s+/),
          )
          .find((word) => /^[a-z0-9]{4,}$/.test(word)),
        "profile display name word",
      );
      const counted = { search: term, includeTotal: "true" };
      const { totalCount: all } = await getOkIfSupported(
        search,
        { ...counted, sortBy: "relevance", limit: 1 },
        { probeMethod: true },
      );
      const count = async (params) =>
        (await getOkIfSupported(search, { ...counted, ...params, limit: 1 })).totalCount;
      const notes = [];
      for (const sortBy of ["createdAt", "relevance"]) {
        const w = await walk(get, search, { ...counted, sortBy }, "actors", 25, 8);
        notes.push(expectConsistentWalk(w, (actor) => actor.did, `${sortBy} walk`));
      }
      const organizations = await count({ hasOrganizationRecord: "true" });
      const others = await count({ hasOrganizationRecord: "false" });
      expect(near(all, organizations + others), `${all} accounts vs ${organizations} + ${others}`);
      expect((await count({ excludeUnlisted: "true" })) <= all, "excludeUnlisted added accounts");
      return `"${term}": ${all} accounts, ${organizations} organizations; ${notes.join("; ")}`;
    },
  );

  check("listBadgeAwards: unknown author → empty page with totalCount 0", async () => {
    const j = await getOk(LB, { authors: FAKE_DID, includeTotal: "true" });
    expect(
      j.totalCount === 0 && j.badgeAwards.length === 0 && !j.cursor,
      `expected an empty result, got ${JSON.stringify(j).slice(0, 120)}`,
    );
    return "empty";
  });

  check("listBadgeAwards: per-author walks at limit 7 and 100 agree with totalCount", async () => {
    const page = await getOk(LB, { limit: 100 });
    const authors = [...new Set(page.badgeAwards.map((a) => a.did))].slice(0, 3);
    need(authors, "badge award authors");
    const notes = [];
    for (const author of authors) {
      const walks = [];
      for (const [limit, maxPages] of [
        [7, 25],
        [100, MAX_PAGES],
      ]) {
        const w = await walk(
          get,
          LB,
          { authors: author, includeTotal: "true" },
          "badgeAwards",
          limit,
          maxPages,
        );
        notes.push(
          expectConsistentWalk(w, (a) => a.uri, `author ${author.slice(-6)} limit=${limit}`),
        );
        walks.push(w);
      }
      const [small, large] = walks;
      if (small?.complete && large?.complete)
        expect(
          near(small.items.length, large.items.length),
          `author ${author.slice(-6)}: limit=7 walked ${small.items.length}, limit=100 walked ${large.items.length}`,
        );
    }
    return notes.length ? `${authors.length} authors` : "";
  });

  check("listBadgeAwards: sortDirection=asc walk reverses desc walk", async () => {
    const page = await getOk(LB, { limit: 100 });
    const author = need(page.badgeAwards, "badge awards")[0].did;
    const desc = await walk(get, LB, { authors: author, sortDirection: "desc" }, "badgeAwards");
    const asc = await walk(get, LB, { authors: author, sortDirection: "asc" }, "badgeAwards");
    if (!desc.complete || !asc.complete) throw new Skip("walk was capped");
    expect(
      near(desc.items.length, asc.items.length),
      `desc ${desc.items.length} vs asc ${asc.items.length} items`,
    );
    if (desc.items.length === asc.items.length)
      expect(
        JSON.stringify(desc.items.map((a) => a.uri)) ===
          JSON.stringify(asc.items.map((a) => a.uri).reverse()),
        "asc is not the reverse of desc",
      );
    return `${desc.items.length} items`;
  });

  check("listBadgeAwards: responses=rejected walk agrees with totalCount", async () => {
    const w = await walk(get, LB, { responses: "rejected", includeTotal: "true" }, "badgeAwards");
    return expectConsistentWalk(w, (a) => a.uri, "responses=rejected");
  });

  for (const [nsid, key] of [
    ["org.hypercerts.claim.listActivities", "activities"],
    ["org.hypercerts.collection.listCollections", "collections"],
    ["org.hypercerts.context.listAttachments", "attachments"],
  ]) {
    check(
      `${nsid}: small-page walk has no duplicates; asc and desc differ at the ends`,
      async () => {
        const w = await walk(get, nsid, {}, key, 7, 12);
        const note = expectConsistentWalk(w, (i) => i.uri, nsid);
        const desc = await getOk(nsid, { limit: 1, sortDirection: "desc" });
        const asc = await getOk(nsid, { limit: 1, sortDirection: "asc" });
        if (desc[key][0] && asc[key][0] && w.items.length > 1)
          expect(desc[key][0].uri !== asc[key][0].uri, "asc and desc start with the same record");
        return note;
      },
    );
  }

  return checks;
}

/** @param {string[]} argv */
export async function main(argv) {
  if (argv.includes("--help")) {
    console.log(
      "Usage: pnpm e2e [--base-url <url>]\nRead-only deep checks; API_BASE_URL is used when --base-url is not given.",
    );
    return 0;
  }
  const baseUrl = resolveBaseUrl(parseFlags(argv, ["base-url"]));
  const client = createHttpClient({ baseUrl, timeoutMs: TIMEOUT_MS, retries: 3, paceMs: PACE_MS });
  const started = Date.now();
  /** @type {import("./smoke-core.js").CheckResult[]} */
  const results = [];
  for (const [name, fn] of buildChecks(client.get)) {
    const t = Date.now();
    try {
      results.push({ name, status: "pass", ms: Date.now() - t, detail: await fn() });
    } catch (error) {
      const skipped = error instanceof Skip;
      results.push({
        name,
        status: skipped ? "skip" : "fail",
        ms: Date.now() - t,
        detail: /** @type {Error} */ (error).message,
      });
    }
    const last = results.at(-1);
    console.log(`${last?.status.toUpperCase().padEnd(4)} ${name}: ${last?.detail}`);
  }
  const markdown = renderSummary("Nightly e2e", results, {
    baseUrl,
    requests: client.requestCount,
    seconds: (Date.now() - started) / 1000,
  });
  await writeStepSummary(markdown);
  await writeFailedChecks(results);
  return results.some((r) => r.status === "fail") ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(/** @type {Error} */ (error).message);
    process.exitCode = 1;
  }
}
