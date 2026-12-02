import { encode } from "@atcute/cbor";
import * as CID from "@atcute/cid";

const collections = {
  definition: "app.certified.badge.definition",
  award: "app.certified.badge.award",
  response: "app.certified.badge.response",
  profile: "app.certified.actor.profile",
  organization: "app.certified.actor.organization",
};

export const badgeQueryDids = {
  publisher: "did:web:badge-query-publisher.invalid",
  partner: "did:web:badge-query-partner.invalid",
  unlistedAuthor: "did:web:badge-query-unlisted-author.invalid",
  recipient: "did:web:badge-query-recipient.invalid",
  recordRecipient: "did:web:badge-query-record-recipient.invalid",
  member: "did:web:badge-query-member.invalid",
};

// Membership (TECH-959): the partner organization publishes a `membership` definition and its awards;
// the member consents in their own repository.
const organization = badgeQueryDids.partner;

const definitionCreatedAt = "2025-03-01T00:00:00.000Z";
const awardCreatedAt = "2025-03-02T00:00:00.000Z";
const responseCreatedAt = "2025-03-03T00:00:00.000Z";
const indexedAt = "2025-04-01T00:00:00.000Z";

function record(collection, did, rkey, fields) {
  return {
    uri: `at://${did}/${collection}/${rkey}`,
    did,
    collection,
    rkey,
    record: { $type: collection, ...fields },
  };
}

const definitions = {
  definitionA: record(collections.definition, badgeQueryDids.publisher, "query-badge-a", {
    title: "Cedar Query Badge A",
    badgeType: "certification",
    createdAt: definitionCreatedAt,
    description: "A query fixture for badge search and award filters.",
  }),
  definitionB: record(collections.definition, badgeQueryDids.publisher, "query-badge-b", {
    title: "Cedar Query Badge B",
    badgeType: "certification",
    createdAt: definitionCreatedAt,
  }),
  definitionC: record(collections.definition, badgeQueryDids.publisher, "query-badge-c", {
    title: "Cedar Query Badge C",
    badgeType: "certification",
    createdAt: definitionCreatedAt,
  }),
  definitionD: record(collections.definition, badgeQueryDids.publisher, "query-badge-d", {
    title: "Cedar Query Badge D",
    badgeType: "certification",
    createdAt: definitionCreatedAt,
  }),
  definitionPartner: record(collections.definition, badgeQueryDids.partner, "query-badge-partner", {
    title: "Cedar Partner Recognition",
    badgeType: "recognition",
    createdAt: "2025-03-02T00:00:00.000Z",
  }),
  definitionUnlisted: record(
    collections.definition,
    badgeQueryDids.unlistedAuthor,
    "query-badge-unlisted",
    {
      title: "Cedar Unlisted Participation",
      badgeType: "participation",
      createdAt: "2025-03-03T00:00:00.000Z",
    },
  ),
  definitionMembership: record(collections.definition, organization, "query-badge-membership", {
    title: "Cedar Partner Member",
    badgeType: "membership",
    allowedIssuers: [{ $type: "app.certified.defs#did", did: organization }],
    createdAt: "2025-03-05T00:00:00.000Z",
  }),
};

async function cidsFor(records) {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(records).map(async ([name, item]) => [
        name,
        CID.toString(await CID.create(0x71, encode(item.record))),
      ]),
    ),
  );
}

const definitionCids = await cidsFor(definitions);
const awardA = record(collections.award, badgeQueryDids.publisher, "query-award-a", {
  badge: { uri: definitions.definitionA.uri, cid: definitionCids.definitionA },
  subject: { $type: "app.certified.defs#did", did: badgeQueryDids.recipient },
  createdAt: awardCreatedAt,
});
const awardB = record(collections.award, badgeQueryDids.publisher, "query-award-b", {
  badge: { uri: definitions.definitionA.uri, cid: definitionCids.definitionA },
  subject: {
    $type: "com.atproto.repo.strongRef",
    uri: `at://${badgeQueryDids.recordRecipient}/org.hypercerts.claim.activity/claim-one`,
    cid: definitionCids.definitionA,
  },
  createdAt: awardCreatedAt,
});
const awardC = record(collections.award, badgeQueryDids.publisher, "query-award-c", {
  badge: { uri: definitions.definitionA.uri, cid: definitionCids.definitionA },
  subject: { $type: "app.certified.defs#did", did: badgeQueryDids.recipient },
  createdAt: awardCreatedAt,
});
const awardD = record(collections.award, badgeQueryDids.publisher, "query-award-d", {
  badge: { uri: definitions.definitionA.uri, cid: "bafyre-old-definition-version" },
  subject: badgeQueryDids.unlistedAuthor,
  createdAt: awardCreatedAt,
});
const awardPartner = record(collections.award, badgeQueryDids.partner, "query-award-partner", {
  badge: { uri: definitions.definitionPartner.uri, cid: definitionCids.definitionPartner },
  subject: badgeQueryDids.recordRecipient,
  createdAt: "2025-03-04T00:00:00.000Z",
});
const awardOtherAuthor = record(
  collections.award,
  badgeQueryDids.partner,
  "query-award-other-author",
  {
    badge: { uri: definitions.definitionA.uri, cid: definitionCids.definitionA },
    subject: awardB.record.subject,
    createdAt: "2025-03-03T00:00:00.000Z",
  },
);

const memberSubject = { $type: "app.certified.defs#did", did: badgeQueryDids.member };
const membershipBadge = {
  uri: definitions.definitionMembership.uri,
  cid: definitionCids.definitionMembership,
};
// The definition before the group was renamed; only the renamed version is indexed.
const { definitionMembershipBeforeRename } = await cidsFor({
  definitionMembershipBeforeRename: {
    record: { ...definitions.definitionMembership.record, title: "Cedar Partner Members" },
  },
});
// Issued before the rename, so it names the definition version that is no longer indexed.
const awardMembership = record(collections.award, organization, "query-award-membership", {
  badge: { uri: definitions.definitionMembership.uri, cid: definitionMembershipBeforeRename },
  subject: memberSubject,
  note: "Treasurer",
  validFrom: "2024-01-01T00:00:00.000Z",
  createdAt: "2025-03-05T00:00:00.000Z",
});
// Ended by setting validUntil after the member accepted, so the award's CID changed.
const awardMembershipEnded = record(
  collections.award,
  organization,
  "query-award-membership-ended",
  {
    badge: membershipBadge,
    subject: memberSubject,
    note: "Secretary",
    validFrom: "2023-01-01T00:00:00.000Z",
    validUntil: "2024-06-01T00:00:00.000Z",
    createdAt: "2025-03-06T00:00:00.000Z",
  },
);
// An unrelated account awarding the organization's membership badge.
const awardMembershipImpostor = record(
  collections.award,
  badgeQueryDids.publisher,
  "query-award-membership-impostor",
  {
    badge: membershipBadge,
    subject: memberSubject,
    createdAt: "2025-03-07T00:00:00.000Z",
  },
);
// Awards by the organization whose badge.uri names its repository but no definition in it: the issuer
// filter needs the exact at://<issuer>/app.certified.badge.definition/ prefix, not just the authority.
const awardMembershipAuthorityOnly = record(
  collections.award,
  organization,
  "query-award-membership-authority-only",
  {
    badge: { uri: `at://${organization}`, cid: definitionCids.definitionMembership },
    subject: memberSubject,
    createdAt: "2025-03-08T00:00:00.000Z",
  },
);
const awardMembershipOtherScheme = record(
  collections.award,
  organization,
  "query-award-membership-other-scheme",
  {
    badge: {
      uri: `https://${organization}/${collections.definition}/query-badge-membership`,
      cid: definitionCids.definitionMembership,
    },
    subject: memberSubject,
    createdAt: "2025-03-09T00:00:00.000Z",
  },
);

// The ended award as the member accepted it, before validUntil was set.
const { awardMembershipBeforeEnd } = await cidsFor({
  awardMembershipBeforeEnd: {
    record: Object.fromEntries(
      Object.entries(awardMembershipEnded.record).filter(([key]) => key !== "validUntil"),
    ),
  },
});

const awardCids = await cidsFor({
  awardA,
  awardB,
  awardC,
  awardD,
  awardPartner,
  awardOtherAuthor,
  awardMembership,
  awardMembershipEnded,
  awardMembershipImpostor,
  awardMembershipAuthorityOnly,
  awardMembershipOtherScheme,
});
const response = (
  did,
  rkey,
  award,
  cid,
  status,
  createdAt = responseCreatedAt,
  rowIndexedAt = indexedAt,
) => ({
  ...record(collections.response, did, rkey, {
    badgeAward: { $type: "com.atproto.repo.strongRef", uri: award.uri, cid },
    response: status,
    createdAt,
  }),
  indexedAt: rowIndexedAt,
});

const responses = {
  responseAccepted: response(
    badgeQueryDids.recipient,
    "query-response-a",
    awardA,
    awardCids.awardA,
    "accepted",
  ),
  responseOlderAwardVersion: response(
    badgeQueryDids.recipient,
    "query-response-b",
    awardA,
    "bafyre-old-award-version",
    "rejected",
    responseCreatedAt,
    "2025-04-05T00:00:00.000Z",
  ),
  responseDeferred: response(
    badgeQueryDids.recipient,
    "query-response-c",
    awardA,
    awardCids.awardA,
    "deferred",
    responseCreatedAt,
    "2025-04-06T00:00:00.000Z",
  ),
  responseForeign: response(
    badgeQueryDids.unlistedAuthor,
    "query-response-d",
    awardA,
    awardCids.awardA,
    "rejected",
    responseCreatedAt,
    "2025-04-04T00:00:00.000Z",
  ),
  responseRejected: response(
    badgeQueryDids.recipient,
    "query-response-e",
    awardA,
    awardCids.awardA,
    "rejected",
    responseCreatedAt,
    "2025-04-02T00:00:00.000Z",
  ),
  responseNewestAccepted: response(
    badgeQueryDids.recipient,
    "query-response-f",
    awardA,
    awardCids.awardA,
    "accepted",
    responseCreatedAt,
    "2025-04-03T00:00:00.000Z",
  ),
  responseRecordRecipient: response(
    badgeQueryDids.recordRecipient,
    "query-response-record-recipient",
    awardB,
    awardCids.awardB,
    "rejected",
  ),
  responseBareStringDid: response(
    badgeQueryDids.recordRecipient,
    "query-response-bare-string-did",
    awardPartner,
    awardCids.awardPartner,
    "accepted",
  ),
  responseBareStringDidWrongAuthor: response(
    badgeQueryDids.unlistedAuthor,
    "query-response-bare-string-did-wrong-author",
    awardPartner,
    awardCids.awardPartner,
    "rejected",
    responseCreatedAt,
    "2025-04-02T00:00:00.000Z",
  ),
  responseOtherAuthorAward: response(
    badgeQueryDids.recordRecipient,
    "query-response-other-author-award",
    awardOtherAuthor,
    awardCids.awardOtherAuthor,
    "accepted",
  ),
  responseWrongRecipient: response(
    badgeQueryDids.unlistedAuthor,
    "query-response-wrong-recipient",
    awardC,
    awardCids.awardC,
    "accepted",
  ),
  responseMembership: response(
    badgeQueryDids.member,
    "query-response-membership",
    awardMembership,
    awardCids.awardMembership,
    "accepted",
  ),
  responseMembershipBeforeEnd: response(
    badgeQueryDids.member,
    "query-response-membership-before-end",
    awardMembershipEnded,
    awardMembershipBeforeEnd,
    "accepted",
  ),
  // The newest response to the ended award, but the organization cannot answer for the member.
  responseMembershipByOrganization: response(
    organization,
    "query-response-membership-by-organization",
    awardMembershipEnded,
    awardCids.awardMembershipEnded,
    "rejected",
    responseCreatedAt,
    "2025-04-07T00:00:00.000Z",
  ),
  responseMembershipImpostor: response(
    badgeQueryDids.member,
    "query-response-membership-impostor",
    awardMembershipImpostor,
    awardCids.awardMembershipImpostor,
    "accepted",
  ),
};

const actors = {
  publisherProfile: record(collections.profile, badgeQueryDids.publisher, "self", {
    displayName: "Cedar Query Publisher",
    createdAt: indexedAt,
  }),
  partnerOrganization: record(collections.organization, badgeQueryDids.partner, "self", {
    organizationType: ["nonprofit"],
    visibility: "public",
    createdAt: indexedAt,
  }),
  recipientProfile: record(collections.profile, badgeQueryDids.recipient, "self", {
    displayName: "Cedar Query Recipient",
    createdAt: indexedAt,
  }),
};

export const canonicalRecords = {
  ...definitions,
  awardA,
  awardB,
  awardC,
  awardD,
  awardPartner,
  awardOtherAuthor,
  awardMembership,
  awardMembershipEnded,
  awardMembershipImpostor,
  awardMembershipAuthorityOnly,
  awardMembershipOtherScheme,
  ...responses,
  ...actors,
};

export const canonicalCids = await cidsFor(canonicalRecords);

export const seedRows = Object.entries(canonicalRecords).map(([name, item]) => ({
  ...item,
  cid: canonicalCids[name],
  indexedAt: item.indexedAt ?? indexedAt,
}));
