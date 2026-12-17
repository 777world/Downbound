import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPlaylistSelection,
  filterPlaylistEntries,
  normalizePlaylistQuality,
  selectedPlaylistEntries,
  playlistQualities,
} from "./playlist-selection.mts";

const entries = [
  { title: "Intro", url: "same" },
  { title: "MÉDIA", url: "second" },
  { title: "Intro", url: "same" },
  { title: "Finale", url: "last" },
];

test("filter preserves source indices and duplicate identity", () => {
  assert.deepEqual(filterPlaylistEntries(entries, " INTRO ").map(row => row.index), [0, 2]);
  assert.deepEqual(filterPlaylistEntries(entries, "me\u0301dia").map(row => row.index), [1]);
  assert.equal(filterPlaylistEntries(entries, "   ").length, 4);
  assert.deepEqual(filterPlaylistEntries(entries, "missing"), []);
  assert.deepEqual(filterPlaylistEntries([{ title: null }], "null"), []);
});

test("bulk selection preserves hidden entries and does not mutate input", () => {
  const initial = new Set([0, 1, 3]);
  const rows = filterPlaylistEntries(entries, "intro");
  assert.deepEqual([...applyPlaylistSelection(initial, rows, "select")], [0, 1, 3, 2]);
  assert.deepEqual([...applyPlaylistSelection(initial, rows, "deselect")], [1, 3]);
  assert.deepEqual([...applyPlaylistSelection(initial, rows, "invert")], [1, 3, 2]);
  assert.deepEqual([...initial], [0, 1, 3]);
});

test("empty results and invalid indices cannot change selection", () => {
  const initial = new Set([1]);
  assert.deepEqual(applyPlaylistSelection(initial, [], "invert"), initial);
  assert.deepEqual(applyPlaylistSelection(initial, [{ index: -1 }, { index: NaN }, { index: 0.5 }], "select"), initial);
});

test("queue ordering follows original playlist, independent of selection order", () => {
  assert.deepEqual(selectedPlaylistEntries(entries, new Set([3, 0, 99, 2])), [entries[0], entries[2], entries[3]]);
});

test("quality accepts every configured resolution and rejects invalid values", () => {
  for (const quality of playlistQualities) {
    assert.equal(normalizePlaylistQuality(quality), quality);
    if (quality !== "highest") assert.equal(normalizePlaylistQuality(Number(quality)), quality);
  }
  for (const value of [null, undefined, 0, -1, 123, NaN, {}, "invalid"]) {
    assert.equal(normalizePlaylistQuality(value), "highest");
  }
});

test("large playlists preserve exact selection and source positions", () => {
  const large = Array.from({ length: 12000 }, (_, index) => ({ title: "Item " + index }));
  const rows = filterPlaylistEntries(large, "Item 11999");
  const selection = applyPlaylistSelection(new Set([0]), rows, "select");
  assert.deepEqual([...selection], [0, 11999]);
  assert.equal(selectedPlaylistEntries(large, selection).length, 2);
});

