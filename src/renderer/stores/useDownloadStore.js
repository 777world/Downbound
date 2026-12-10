import { create } from "zustand";
import { applyProgressBatch } from "./progress-batch.mjs";
import { reconcileDownloadSnapshot } from "./download-snapshot.mjs";

// Download metadata changes infrequently. Keep high-frequency transfer values
// separate so a progress tick only notifies the row that owns that transfer.
const useDownloadStore = create((set) => ({
  downloads: [],
  downloadsById: new Map(),
  progressById: {},
  setDownloads: (downloads) =>
    set((state) => reconcileDownloadSnapshot(state, downloads)),
  update: (id, data) =>
    set((state) => applyProgressBatch(state, [{ ...data, id }])),
  updateBatch: (updates) =>
    set((state) => applyProgressBatch(state, updates)),
}));

export default useDownloadStore;
