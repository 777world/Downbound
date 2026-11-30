"use strict";

const MAX_SELECTION = 2000;

class DownloadTagsService {
  constructor({ manager, repository }) {
    this.manager = manager;
    this.repository = repository;
  }

  list() {
    return this.repository.list();
  }

  create(name) {
    return this.repository.create(name);
  }

  rename(id, name) {
    return this.repository.rename(id, name);
  }

  delete(id) {
    const removed = this.repository.delete(id);
    if (removed) {
      for (const item of this.manager.items.values())
        item.downloadTagIds = (item.downloadTagIds || []).filter((tagId) => tagId !== id);
      this.manager.snapshot();
    }
    return removed;
  }

  selected(downloadIds) {
    if (!Array.isArray(downloadIds) || downloadIds.length > MAX_SELECTION)
      throw new Error("Invalid download selection.");
    const ids = [...new Set(downloadIds)];
    if (ids.some((id) => typeof id !== "string" || !id || id.length > 128))
      throw new Error("Invalid download selection.");
    return ids.map((id) => {
      const item = this.manager.requireItem(id);
      if (item.privateSession)
        throw new Error("Tags cannot be saved for private-window downloads.");
      return item;
    });
  }

  syncAssignments(downloadIds) {
    if (downloadIds === undefined) {
      const assignments = this.repository.getAllAssignments();
      for (const item of this.manager.items.values())
        item.downloadTagIds = assignments.get(item.id) || [];
    } else {
      const ids = [...new Set(downloadIds)];
      const assignments = this.repository.getAssignmentsForDownloads(ids);
      for (const id of ids) {
        const item = this.manager.items.get(id);
        if (item) item.downloadTagIds = assignments.get(id) || [];
      }
    }
    this.manager.snapshot();
  }

  assign(downloadIds, tagIds) {
    const items = this.selected(downloadIds);
    const changed = this.repository.assign(items.map((item) => item.id), tagIds);
    this.syncAssignments(items.map((item) => item.id));
    return changed;
  }

  unassign(downloadIds, tagIds) {
    const items = this.selected(downloadIds);
    const changed = this.repository.unassign(items.map((item) => item.id), tagIds);
    this.syncAssignments(items.map((item) => item.id));
    return changed;
  }

  exportData() {
    return this.repository.exportData();
  }

  importData(data) {
    const result = this.repository.importData(data);
    this.syncAssignments();
    return result;
  }
}

module.exports = { DownloadTagsService };