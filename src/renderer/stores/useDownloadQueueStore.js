import { create } from "zustand";
import { api } from "../api";
import { createQueueLoader } from "./queue-loader.mjs";

const useDownloadQueueStore = create((set, get) => {
  const load = createQueueLoader({
    invoke: () => api.invoke("download-queues:list"),
    get,
    set,
  });
  return {
    queues: [],
    loading: false,
    loaded: false,
    error: "",
    setQueues: (queues) =>
      set({
        queues: Array.isArray(queues) ? queues : [],
        loaded: true,
        loading: false,
        error: "",
      }),
    load,
  };
});

export default useDownloadQueueStore;