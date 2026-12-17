export type PlaylistSelectionAction = "select" | "deselect" | "invert";
export type PlaylistQuality = "480" | "720" | "1080" | "1440" | "2160" | "4320" | "highest";
export type IndexedPlaylistEntry<T> = T & { index: number };

export const playlistQualities: readonly PlaylistQuality[] = [
  "4320", "2160", "1440", "1080", "720", "480", "highest",
];

export function normalizePlaylistQuality(value: unknown): PlaylistQuality {
  const normalized = typeof value === "number" || typeof value === "string" ? String(value) : "";
  return playlistQualities.find(quality => quality === normalized) ?? "highest";
}

function normalizeText(value: unknown): string {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().toLocaleLowerCase()
    : "";
}

export function filterPlaylistEntries<T extends { title?: unknown }>(
  entries: readonly T[],
  query: string,
): IndexedPlaylistEntry<T>[] {
  const term = normalizeText(query);
  const rows: IndexedPlaylistEntry<T>[] = [];
  entries.forEach((entry, index) => {
    if (!term || normalizeText(entry.title).includes(term)) {
      rows.push({ ...entry, index });
    }
  });
  return rows;
}

export function applyPlaylistSelection(
  initial: ReadonlySet<number>,
  rows: readonly { index: number }[],
  action: PlaylistSelectionAction,
): Set<number> {
  const result = new Set(initial);
  for (const { index } of rows) {
    if (!Number.isSafeInteger(index) || index < 0) continue;
    if (action === "select" || (action === "invert" && !initial.has(index))) {
      result.add(index);
    } else {
      result.delete(index);
    }
  }
  return result;
}

export function selectedPlaylistEntries<T>(
  entries: readonly T[],
  selection: ReadonlySet<number>,
): T[] {
  return entries.filter((_, index) => selection.has(index));
}

