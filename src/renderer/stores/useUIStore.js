import { create } from "zustand";
let toastId = 0;
const useUIStore = create((set) => ({
  activeTab: "all",
  tabHistory: [],
  setActiveTab: (activeTab) =>
    set((state) =>
      state.activeTab === activeTab
        ? { activeTab }
        : {
            activeTab,
            tabHistory: [...state.tabHistory, state.activeTab].slice(-20),
          },
    ),
  goBack: () =>
    set((state) => {
      const previous = state.tabHistory[state.tabHistory.length - 1];
      if (!previous) return {};
      return {
        activeTab: previous,
        tabHistory: state.tabHistory.slice(0, -1),
      };
    }),
  addModal: null,
  setAddModal: (addModal) => set({ addModal }),
  inspector: null,
  setInspector: inspector => set({inspector}),
  quickLook: null,
  setQuickLook: quickLook => set({quickLook}),
  focusMode: false,
  toggleFocusMode: () => set(state => ({focusMode: !state.focusMode})),
  pulse: false,
  togglePulse: () => set(state => ({pulse: !state.pulse})),
  details: null,
  highlightedDownload: null,
  highlightDownload: (id) => {
    set({ highlightedDownload: id });
    setTimeout(
      () =>
        set((state) =>
          state.highlightedDownload === id ? { highlightedDownload: null } : {},
        ),
      6000,
    );
  },
  setDetails: (details) => set({ details }),
  toasts: [],
  notify: (message, type = "success", undoToken = null) => {
    const id = ++toastId;
    set((state) => ({
      toasts: [...state.toasts.slice(-1), { id, message, type, undoToken }],
    }));
    setTimeout(
      () =>
        set((state) => ({
          toasts: state.toasts.filter((toast) => toast.id !== id),
        })),
      undoToken ? 11000 : type === "error" ? 7000 : 3500,
    );
  },
  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((toast) => toast.id !== id),
    })),
  browserRequests: [],
  addRequest: (request) =>
    set((state) => ({
      browserRequests: state.browserRequests.some(
        (item) => item.id === request.id,
      )
        ? state.browserRequests
        : [...state.browserRequests, request],
    })),
  removeRequest: (id) =>
    set((state) => ({
      browserRequests: state.browserRequests.filter((item) => item.id !== id),
    })),
  mediaUrl: "",
  mediaQueueId: "default",
  mediaRequest: 0,
  setMediaUrl: (mediaUrl) => set({ mediaUrl }),
  setMediaQueueId: (mediaQueueId) => set({ mediaQueueId }),
  openMedia: (url, mediaQueueId = "default") =>
    set((state) => ({
      activeTab: "media",
      tabHistory:
        state.activeTab === "media"
          ? state.tabHistory
          : [...state.tabHistory, state.activeTab].slice(-20),
      mediaUrl: url,
      mediaQueueId,
      mediaRequest: state.mediaRequest + 1,
    })),
}));
export default useUIStore;
