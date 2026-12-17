import { create } from "zustand";
import { applyProgressBatch } from "./progress-batch.mjs";
import { reconcileDownloadSnapshot } from "./download-snapshot.mjs";
import { captureActivity } from "../features/experience/actions.mjs";

// Download metadata changes infrequently. Keep high-frequency transfer values
// separate so a progress tick only notifies the row that owns that transfer.
const useDownloadStore = create((set) => ({
  downloads: [],
  downloadsById: new Map(),
  progressById: {},
  activityById: new Map(),
  setDownloads: (downloads) => set(state => {
    const result=reconcileDownloadSnapshot(state,downloads);
    const activityById=captureActivity(state.downloadsById,downloads,state.activityById);
    return result===state && activityById===state.activityById ? state : {...result,activityById};
  }),
  update: (id, data) =>
    set((state) => applyProgressBatch(state, [{ ...data, id }])),
  updateBatch: (updates) =>
    set((state) => applyProgressBatch(state, updates)),
}));

export default useDownloadStore;
