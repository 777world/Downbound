import assert from "node:assert/strict";
import test from "node:test";
import { createQueueLoader } from "./queue-loader.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function harness() {
  const state = {
    queues: [],
    loading: false,
    loaded: false,
    error: "",
  };
  const pending = [];
  const loader = createQueueLoader({
    invoke: () => {
      const next = deferred();
      pending.push(next);
      return next.promise;
    },
    get: () => state,
    set: (changes) => Object.assign(state, changes),
  });
  return { state, pending, loader };
}

test("forced queue refresh supersedes an older in-flight response", async () => {
  const { state, pending, loader } = harness();
  const initial = loader();
  await Promise.resolve();
  const refresh = loader(true);
  await Promise.resolve();

  assert.equal(pending.length, 2);
  pending[1].resolve([{ id: "fresh" }]);
  assert.deepEqual(await refresh, [{ id: "fresh" }]);
  pending[0].resolve([{ id: "stale" }]);
  assert.deepEqual(await initial, [{ id: "stale" }]);

  assert.deepEqual(state.queues, [{ id: "fresh" }]);
  assert.equal(state.loaded, true);
  assert.equal(state.loading, false);
  assert.equal(state.error, "");
});

test("ordinary concurrent loads share one request", async () => {
  const { pending, loader } = harness();
  const first = loader();
  const second = loader();
  await Promise.resolve();

  assert.equal(pending.length, 1);
  pending[0].resolve([{ id: "default" }]);
  assert.deepEqual(await Promise.all([first, second]), [
    [{ id: "default" }],
    [{ id: "default" }],
  ]);
});

test("a failed queue load exposes its error and permits a later retry", async () => {
  const { state, pending, loader } = harness();
  const failed = loader();
  await Promise.resolve();
  pending[0].reject(new Error("Temporary offline error."));
  await assert.rejects(failed, /Temporary offline error/);
  assert.equal(state.loading, false);
  assert.equal(state.error, "Temporary offline error.");

  const retried = loader(true);
  await Promise.resolve();
  pending[1].resolve([{ id: "default" }]);
  assert.deepEqual(await retried, [{ id: "default" }]);
  assert.equal(state.error, "");
  assert.equal(state.loaded, true);
});
