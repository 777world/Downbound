const test = require("node:test");
const assert = require("node:assert/strict");
const { validateRepresentation } = require("./transfer-integrity");

const originalChecksum = "a".repeat(64);
const originalDigest = `sha-256=:${Buffer.from(originalChecksum, "hex").toString("base64")}:`;

function response(headers = {}, statusCode = 206) {
  return {
    headers,
    statusCode,
    destroyed: false,
    destroy() {
      this.destroyed = true;
    },
  };
}

test("a range response cannot omit the checksum used to identify its source", () => {
  const range = response();
  assert.throws(
    () =>
      validateRepresentation(range, {
        etag: null,
        sha256: originalChecksum,
        responseChecksum: true,
      }),
    (error) => error.code === "SOURCE_CHANGED",
  );
  assert.equal(range.destroyed, true);
});

test("a range response with the matching representation digest is accepted", () => {
  const range = response({ "repr-digest": originalDigest });
  assert.doesNotThrow(() =>
    validateRepresentation(range, {
      etag: null,
      sha256: originalChecksum,
      responseChecksum: true,
    }),
  );
  assert.equal(range.destroyed, false);
});

test("a range response with a changed representation digest is rejected", () => {
  const changedChecksum = "b".repeat(64);
  const changedDigest = `sha-256=:${Buffer.from(changedChecksum, "hex").toString("base64")}:`;
  const range = response({ "repr-digest": changedDigest });
  assert.throws(
    () =>
      validateRepresentation(range, {
        etag: null,
        sha256: originalChecksum,
        responseChecksum: true,
      }),
    (error) => error.code === "SOURCE_CHANGED",
  );
  assert.equal(range.destroyed, true);
});
