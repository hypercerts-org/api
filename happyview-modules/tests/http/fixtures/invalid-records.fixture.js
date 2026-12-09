// Records hidden by the record validator. The rows are ordinary indexed
// records; `invalidRecords` lists what hc_validation.invalid_records holds for
// them, the way the validator would write it. A listed row hides a record only
// when its cid equals the record's cid: the `stale` rows carry another cid and
// must stay visible.
import { encode } from "@atcute/cbor";
import * as CID from "@atcute/cid";
import { seedRows as contributorInformationRows } from "./contributor-information.fixture.js";

const indexedAt = "2025-05-01T00:00:00.000Z";
const createdAt = "2025-05-01T00:00:00.000Z";
const staleCid = "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const EVALUATION = "org.hypercerts.context.evaluation";
const ACTIVITY = "org.hypercerts.claim.activity";
const ATTACHMENT = "org.hypercerts.context.attachment";
const CONTRIBUTOR_INFORMATION = "org.hypercerts.claim.contributorInformation";
const FOLLOW = "app.certified.graph.follow";
const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";

export const hiddenDids = {
  evaluations: "did:web:hide-evaluations.invalid",
  badProfile: "did:web:hide-profile-bad.invalid",
  goodProfile: "did:web:hide-profile-ok.invalid",
  activity: "did:web:hide-activity.invalid",
  badOrganization: "did:web:hide-org-bad.invalid",
  goodOrganization: "did:web:hide-org-ok.invalid",
  contributors: "did:web:hide-contributors.invalid",
  commenter: "did:web:hide-commenter.invalid",
  commentTarget: "did:web:hide-comment-target.invalid",
  followed: "did:web:hide-followed.invalid",
  followerValid: "did:web:hide-follower-valid.invalid",
  followerInvalid: "did:web:hide-follower-invalid.invalid",
  followerStale: "did:web:hide-follower-stale.invalid",
};

export const commentSubject = `at://${hiddenDids.commentTarget}/${ACTIVITY}/3hidecomment0`;

async function row(collection, did, rkey, fields) {
  const record = { $type: collection, ...fields };
  return {
    uri: `at://${did}/${collection}/${rkey}`,
    did,
    collection,
    rkey,
    cid: CID.toString(await CID.create(0x71, encode(record))),
    indexedAt,
    record,
  };
}

const evaluation = (summary) => ({
  evaluators: [{ did: hiddenDids.goodProfile }],
  summary,
  createdAt,
  subject: { uri: commentSubject, cid: staleCid },
});
const activity = (title, extra = {}) => ({
  title,
  shortDescription: `${title} fixture`,
  createdAt,
  ...extra,
});
const comment = () => ({
  title: "Comment",
  createdAt,
  contentType: "comment",
  subjects: [{ uri: commentSubject, cid: staleCid }],
});

// A valid contributor-information record already seeded for another suite; only
// the invalid one is new, and a hidden record never shows up in that suite's list.
const [contributorValid] = contributorInformationRows;
const contributorInvalid = await row(
  CONTRIBUTOR_INFORMATION,
  hiddenDids.contributors,
  "3hidecibad00",
  { identifier: hiddenDids.badProfile, displayName: "Invalid contributor", createdAt },
);
const reference = ({ uri, cid }) => ({ contributorIdentity: { uri, cid } });

export const records = {
  evaluationValid: await row(
    EVALUATION,
    hiddenDids.evaluations,
    "3hideeval0",
    evaluation("Valid evaluation"),
  ),
  evaluationInvalid: await row(
    EVALUATION,
    hiddenDids.evaluations,
    "3hideeval1",
    evaluation("Invalid evaluation"),
  ),
  evaluationStale: await row(
    EVALUATION,
    hiddenDids.evaluations,
    "3hideeval2",
    evaluation("Newer than its failure"),
  ),
  evaluationBadProfile: await row(
    EVALUATION,
    hiddenDids.badProfile,
    "3hideeval3",
    evaluation("Bad profile"),
  ),
  evaluationGoodProfile: await row(
    EVALUATION,
    hiddenDids.goodProfile,
    "3hideeval4",
    evaluation("Good profile"),
  ),
  badProfile: await row(PROFILE, hiddenDids.badProfile, "self", { displayName: "Bad", createdAt }),
  goodProfile: await row(PROFILE, hiddenDids.goodProfile, "self", {
    displayName: "Good",
    createdAt,
  }),
  activityValid: await row(
    ACTIVITY,
    hiddenDids.activity,
    "3hideactiv00",
    activity("Valid activity"),
  ),
  activityInvalid: await row(
    ACTIVITY,
    hiddenDids.activity,
    "3hideactiv01",
    activity("Invalid activity"),
  ),
  activityStale: await row(
    ACTIVITY,
    hiddenDids.activity,
    "3hideactiv02",
    activity("Stale failure"),
  ),
  activityBadOrganization: await row(
    ACTIVITY,
    hiddenDids.badOrganization,
    "3hideactiv03",
    activity("Organization failed validation"),
  ),
  activityGoodOrganization: await row(
    ACTIVITY,
    hiddenDids.goodOrganization,
    "3hideactiv04",
    activity("Organization is valid"),
  ),
  badOrganization: await row(ORGANIZATION, hiddenDids.badOrganization, "self", {
    legalName: "Bad Org",
    createdAt,
  }),
  goodOrganization: await row(ORGANIZATION, hiddenDids.goodOrganization, "self", {
    legalName: "Good Org",
    createdAt,
  }),
  contributorInvalid,
  activityContributors: await row(
    ACTIVITY,
    hiddenDids.contributors,
    "3hideactiv05",
    activity("Contributors", {
      contributors: [
        { ...reference(contributorValid), contributionWeight: "valid" },
        { ...reference(contributorInvalid), contributionWeight: "invalid" },
      ],
    }),
  ),
  commentValid: await row(ATTACHMENT, hiddenDids.commenter, "3hidecomment1", comment()),
  commentInvalid: await row(ATTACHMENT, hiddenDids.commenter, "3hidecomment2", comment()),
  commentStale: await row(ATTACHMENT, hiddenDids.commenter, "3hidecomment3", comment()),
  followValid: await row(FOLLOW, hiddenDids.followerValid, "3hidefollow0", {
    subject: hiddenDids.followed,
    createdAt,
  }),
  followInvalid: await row(FOLLOW, hiddenDids.followerInvalid, "3hidefollow1", {
    subject: hiddenDids.followed,
    createdAt,
  }),
  followStale: await row(FOLLOW, hiddenDids.followerStale, "3hidefollow2", {
    subject: hiddenDids.followed,
    createdAt,
  }),
};

export const seedRows = Object.values(records);
export const visibleContributorInformation = contributorValid;

const failed = (record, cid = record.cid) => ({
  uri: record.uri,
  cid,
  collection: record.collection,
});

export const invalidRecords = [
  failed(records.evaluationInvalid),
  failed(records.evaluationStale, staleCid),
  failed(records.badProfile),
  failed(records.activityInvalid),
  failed(records.activityStale, staleCid),
  failed(records.badOrganization),
  failed(records.contributorInvalid),
  failed(records.commentInvalid),
  failed(records.commentStale, staleCid),
  failed(records.followInvalid),
  failed(records.followStale, staleCid),
];
