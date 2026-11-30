import { create } from "zustand";
import { api } from "../api";
import { ensureLocale } from "../i18n";
const useSettingsStore = create((set) => ({
  settings: {},
  setSettings: (settings) => set({ settings }),
  save: async (key, value) => {
    if (key === "language") await ensureLocale(value);
    const settings = await api.invoke("settings:set", { key, value });
    set({ settings });
    return settings;
  },
}));
export default useSettingsStore;
