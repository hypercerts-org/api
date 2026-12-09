import { describe, expect, it } from "vitest";
import { parseNotification } from "../../src/payload.js";

const valid = {
  v: 1,
  uri: "at://did:plc:a/org.hypercerts.claim.activity/1",
  cid: "bafy",
  collection: "org.hypercerts.claim.activity",
  op: "insert",
};

describe("parseNotification", () => {
  it("accepts a v1 payload", () => {
    expect(parseNotification(JSON.stringify(valid))).toEqual({
      uri: valid.uri,
      cid: valid.cid,
      collection: valid.collection,
      op: "insert",
    });
  });

  it.each([
    ["a newer payload version", JSON.stringify({ ...valid, v: 2 })],
    ["an unknown op", JSON.stringify({ ...valid, op: "delete" })],
    ["a missing uri", JSON.stringify({ ...valid, uri: undefined })],
    ["malformed JSON", "{nope"],
    ["an empty payload", undefined],
  ])("returns null for %s instead of throwing", (_name, payload) => {
    expect(parseNotification(payload)).toBeNull();
  });
});
