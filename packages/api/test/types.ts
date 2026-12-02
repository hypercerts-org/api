// Type-level tests for the built package: compiled by `pnpm test`
// (tsconfig.test.json), never run. Each @ts-expect-error must stay an error.
import { Client, type l } from "@atproto/lex";
import { app, org } from "@hypercerts-org/api";
import type { org as records } from "@hypercerts-org/lexicon";

const api = new Client("https://api.example");
const uri = "at://did:plc:abc123/org.hypercerts.claim.activity/3k2abc" as const;

type ActivityView = org.hypercerts.claim.getActivity.ActivityView;

export async function views(): Promise<ActivityView> {
  const { activity } = await api.call(org.hypercerts.claim.getActivity, { uri });
  return activity;
}

// Records in the API tree are the modules of @hypercerts-org/lexicon.
export const record = (view: ActivityView): records.hypercerts.claim.activity.Main => view.record;
export const sameRecord = (
  activity: records.hypercerts.claim.activity.Main,
): org.hypercerts.claim.activity.Main => activity;

export const params: org.hypercerts.claim.getActivity.$Params = { uri };
export const profile = (view: org.hypercerts.api.defs.ProfileView): string => view.did;
export type BadgeDefinitionView = app.certified.badge.getBadgeDefinition.BadgeDefinitionView;

export async function awards() {
  const { badgeAwards } = await api.call(app.certified.badge.listBadgeAwards, { limit: 5 });
  return badgeAwards;
}

// A person's memberships: awards to their DID from the definition's own author, with consent
// matched by award URI so it survives the award being edited to end the membership, and the
// definition's latest version so a renamed group keeps its members.
export async function memberships(did: l.DidString) {
  const { badgeAwards } = await api.call(app.certified.badge.listBadgeAwards, {
    subjects: [did],
    badgeTypes: ["membership"],
    issuedByDefinitionAuthor: true,
    responseMatch: "uri",
    definitionMatch: "uri",
    responses: ["accepted"],
  });
  return badgeAwards.map((award) => ({
    organization: award.did,
    group: award.badge?.record.title,
    role: award.record.note,
    validFrom: award.record.validFrom,
    validUntil: award.record.validUntil,
    status: award.responseStatus,
  }));
}

const awardUri = "at://did:plc:abc123/app.certified.badge.award/3k2abc" as const;
export const membershipAward = () =>
  api.call(app.certified.badge.getBadgeAward, {
    uri: awardUri,
    responseMatch: "uri",
    definitionMatch: "uri",
  });

export const unknownResponseMatch = () =>
  // @ts-expect-error responseMatch is exact or uri
  api.call(app.certified.badge.getBadgeAward, { uri: awardUri, responseMatch: "cid" });

export const unknownDefinitionMatch = () =>
  // @ts-expect-error definitionMatch is exact or uri
  api.call(app.certified.badge.getBadgeAward, { uri: awardUri, definitionMatch: "latest" });

export async function actorViews(did: l.DidString): Promise<org.hypercerts.api.defs.ActorView[]> {
  const { actor } = await api.call(app.certified.actor.getActor, { actor: did });
  const { actors } = await api.call(app.certified.actor.getActors, { actors: [did, did] });
  return [actor, ...actors];
}

export async function organizationRecordFromActor(did: l.DidString) {
  const { actor } = await api.call(app.certified.actor.getOrganization, { actor: did });
  return actor.organization?.record;
}

export function uncheckedOrganizationUri(actor: org.hypercerts.api.defs.ActorView) {
  // @ts-expect-error shared ActorView types require narrowing the nullable sidecar
  return actor.organization.uri;
}

// @ts-expect-error unknown parameter
export const unknownParam = () => api.call(org.hypercerts.claim.getActivity, { uri, nope: 1 });

// @ts-expect-error uri is required
export const missingUri = () => api.call(org.hypercerts.claim.getActivity, {});
