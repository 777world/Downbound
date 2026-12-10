import test from "node:test";
import assert from "node:assert/strict";
import { applyProgressBatch } from "./progress-batch.mjs";

test("batch merges progress once, preserving other rows and metadata", () => {
  const a = { speed: 5, downloadedSize: 1 };
  const b = { speed: 2 };
  const state = { downloadsById: new Map([["a", {}], ["b", {}]]), progressById: { a, b } };
  const result = applyProgressBatch(state, [{ id: "a", downloadedSize: 2 }, { id: "a", speed: 9 }, { id: "missing", speed: 1 }]);
  assert.deepEqual(result.progressById.a, { speed: 9, downloadedSize: 2 });
  assert.equal(result.progressById.b, b);
  assert.equal(state.progressById.a, a);
  assert.equal(state.progressById.a.downloadedSize, 1);
  assert.equal(Object.hasOwn(result.progressById, "missing"), false);
  assert.equal(Object.hasOwn(result, "downloadsById"), false);
});

test("empty, unknown and identical batches never notify subscribers", () => {
  const state = { downloadsById: new Map([["a", {}]]), progressById: { a: { speed: 1 } } };
  assert.equal(applyProgressBatch(state, []), state);
  assert.equal(applyProgressBatch(state, [{ id: "missing", speed: 1 }, { id: "a", speed: 1 }]), state);
});

test("an own progress key cannot mutate the index prototype", () => {
  const state = { downloadsById: new Map([["__proto__", {}]]), progressById: {} };
  const result = applyProgressBatch(state, [{ id: "__proto__", speed: 10 }]);
  assert.equal(Object.getPrototypeOf(result.progressById), Object.prototype);
  assert.deepEqual(result.progressById["__proto__"], { speed: 10 });
});
