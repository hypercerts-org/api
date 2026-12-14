import { encode } from "@atcute/cbor";
import * as CID from "@atcute/cid";

const did = (i) => `did:web:bench${i}.invalid`;
const ref = ({ uri, cid }) => ({ uri, cid });

async function row(collection, owner, rkey, i, fields) {
  // Tied sort keys exercise the URI tie-breaker on later pages.
  const indexedAt = new Date(Date.UTC(2025, 0, 1, 0, 0, Math.floor(i / 10))).toISOString();
  const record = { $type: collection, createdAt: indexedAt, ...fields };
  const cid = CID.toString(await CID.create(0x71, encode(record)));
  return {
    uri: `at://${owner}/${collection}/${rkey}`,
    did: owner,
    collection,
    rkey,
    cid,
    indexedAt,
    record,
  };
}

// Build CIDs concurrently within each batch, preserving deterministic insertion order.
async function seedSeries(seed, count, makeRows) {
  const size = 1_000;
  await Array.fromAsync({ length: Math.ceil(count / size) }, async (_, batch) => {
    const start = batch * size;
    const length = Math.min(size, count - start);
    const rows = await Promise.all(Array.from({ length }, (_item, i) => makeRows(start + i + 1)));
    seed(rows.flat());
  });
}

export async function seedBenchmark({ seed, execute }, scale) {
  await seedSeries(seed, 20_000 * scale, (i) =>
    row("app.certified.actor.profile", did(i), "self", i, {
      displayName: `Account ${i}`,
      description: `Community project participant ${i}`,
    }),
  );
  await seedSeries(seed, 7_000 * scale, (i) => {
    const owner = i % 11 === 0 ? did(`org${i}`) : did(i);
    return row("app.certified.actor.organization", owner, "self", i, {
      legalName: `Organization ${i}`,
      organizationType: [i % 50 === 0 ? "community" : "nonprofit"],
      ...(i % 7 === 0 ? {} : { visibility: i % 5 === 0 ? "unlisted" : "public" }),
    });
  });
  const badge = await row("app.certified.badge.definition", did(1), "badge", 0, {
    title: "Community recognition",
    badgeType: "recognition",
  });
  seed([badge]);
  await seedSeries(seed, 17_000 * scale, async (i) => {
    const issuer = i % 5 === 0 ? did(2 + (i % 101)) : did(1);
    const award = await row("app.certified.badge.award", issuer, `award${i}`, i, {
      badge: ref(badge),
      subject: { $type: "app.certified.defs#did", did: did(i) },
    });
    if (i % 4 !== 0) return [award];
    const response = await row("app.certified.badge.response", did(i), `response${i}`, i + 10, {
      badgeAward: { $type: "com.atproto.repo.strongRef", ...ref(award) },
      response: i % 12 === 0 ? "rejected" : "accepted",
    });
    return [award, response];
  });
  // Hide one record per collection, including its exact version, as the validator would.
  execute(`
    INSERT INTO hc_validation.invalid_records (uri, cid, collection, errors, lexicon_rev)
    SELECT DISTINCT ON (collection) uri, cid, collection, '[]'::jsonb, 'benchmark'
    FROM happyview_records WHERE collection <> 'app.certified.badge.definition'
    ORDER BY collection, uri DESC;
    ANALYZE;`);
}
