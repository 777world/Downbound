"use strict";

const assert = require("node:assert/strict");
const { chromium, expect } = require("@playwright/test");
const { launchOptions } = require("./browser-launch");

async function run() {
  const base = process.env.DOWNBOUND_PREVIEW_URL;
  if (!base || new URL(base).hostname !== "127.0.0.1")
    throw new Error("Use the isolated loopback Downbound preview.");
  const browser = await chromium.launch(await launchOptions());
  const page = await browser.newPage({ viewport: { width: 1320, height: 860 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const invoke = async (channel, ...args) => {
    const response = await page.request.post(base + "/__downbound/invoke", {
      headers: { "X-Downbound-Preview": "1" },
      data: { channel, args },
    });
    const result = await response.json();
    if (result.error) throw new Error(result.error);
    return result.value;
  };
  const name = "Queue UI " + Date.now();
  const url = "https://example.invalid/" + encodeURIComponent(name) + ".zip";
  let queueId, itemId;
  const nav = label => page.locator(".sidebar").getByRole("button", { name: new RegExp("^" + label) });
  const queueState = async () => (await invoke("download-queues:list")).find(queue => queue.id === queueId);
  const itemState = async () => (await invoke("download:get-all")).find(item => item.id === itemId);
  try {
    for (const [key, value] of Object.entries({
      language: "en", firstRunCompleted: true, welcomeCompleted: true,
      autoStartDownloads: false, scheduleEnabled: false,
    })) await invoke("settings:set", { key, value });

    await page.goto(base);
    await nav("Downloads").click();
    await page.getByRole("button", { name: "Manage queues", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Manage queues" });
    await dialog.locator("#queue-create-name").fill(name);
    await dialog.getByRole("button", { name: "Create queue", exact: true }).click();
    await expect.poll(async () => (await invoke("download-queues:list")).some(queue => queue.name === name)).toBe(true);
    queueId = (await invoke("download-queues:list")).find(queue => queue.name === name).id;
    await expect(dialog.locator("#queue-current")).toHaveValue(queueId);
    await dialog.locator("#queue-concurrency").fill("2");
    await dialog.getByLabel("Start queued downloads automatically").uncheck();
    await dialog.getByRole("button", { name: "Save settings", exact: true }).click();
    await expect.poll(async () => (await queueState()).settings.maxConcurrentDownloads).toBe(2);
    await expect.poll(async () => (await queueState()).settings.automaticProgression).toBe(false);
    await dialog.getByRole("button", { name: "Pause queue", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Resume queue", exact: true })).toBeVisible();
    assert.equal((await queueState()).paused, true);
    await dialog.getByRole("button", { name: "Resume queue", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Pause queue", exact: true })).toBeVisible();
    assert.equal((await queueState()).paused, false);
    await dialog.locator("#queue-rename-name").fill(name + " renamed");
    await dialog.getByRole("button", { name: "Rename queue", exact: true }).click();
    await expect.poll(async () => (await queueState()).name).toBe(name + " renamed");
    await dialog.getByRole("button", { name: "Done", exact: true }).click();

    await page.locator(".sidebar").getByRole("button", { name: "New download", exact: true }).click();
    const add = page.getByRole("dialog");
    await add.locator("#download-url").fill(url);
    await add.locator("#add-download-queue").selectOption(queueId);
    await add.locator('button[type="submit"]').click();
    await expect(add).toHaveCount(0);
    await expect.poll(async () => (await invoke("download:get-all")).some(item => item.url === url)).toBe(true);
    const created = (await invoke("download:get-all")).find(item => item.url === url);
    itemId = created.id;
    assert.equal(created.queueId, queueId);
    assert.equal(created.status, "paused");
    await nav("Paused").click();
    await page.getByRole("combobox", { name: "Download queue", exact: true }).selectOption(queueId);
    const row = page.locator('[data-download-row="' + itemId + '"]');
    await expect(row).toBeVisible();
    await expect(row).toContainText(name + " renamed");
    await row.getByRole("checkbox").click();
    await page.getByRole("button", { name: "Move selected downloads", exact: true }).click();
    await dialog.locator("#queue-current").selectOption("default");
    await dialog.getByRole("button", { name: "Move to queue", exact: true }).click();
    await expect.poll(async () => (await itemState()).queueId).toBe("default");
    assert.equal((await itemState()).status, "paused");
    await dialog.locator("#queue-current").selectOption(queueId);
    await dialog.getByRole("button", { name: "Delete queue", exact: true }).click();
    const confirm = dialog.getByRole("group", { name: "Delete queue" });
    await confirm.getByRole("button", { name: "Delete queue", exact: true }).click();
    await expect.poll(async () => !(await queueState())).toBe(true);
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    assert.deepEqual(errors, []);
    console.log("Verified real named queue UI: creation, settings, pause/resume, rename, add, filter, move, delete.");
  } finally {
    if (itemId) await invoke("download:remove", { id: itemId, deleteFile: false }).catch(() => {});
    if (queueId && await queueState()) await invoke("download-queues:delete", queueId).catch(() => {});
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
