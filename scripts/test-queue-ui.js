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
  await require("./compiled-preview-bridge").installCompiledPreviewBridge(page,base);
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

    await page.goto(base, {waitUntil:"domcontentloaded",timeout:60000});
    await nav("Downloads").click();
    await page.getByRole("button", {name:"Filters",exact:true}).click();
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
    // Real paused download and live controls, tested with the same isolated profile.
    const evidence = require("node:path").resolve(".downbound-work", "responsive-refinement");
    await require("node:fs/promises").mkdir(evidence, {recursive:true});
    for (const width of [1024,760,480]) {
      await page.setViewportSize({width,height:800});
      await expect(row).toBeVisible();
      const metrics=await row.evaluate(el=>{
        const rect=n=>{const r=n.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
        const status=el.querySelector(".status-badge"), actions=el.querySelector(".row-actions");
        return {row:rect(el),status:rect(status),actions:rect(actions),
          label:rect(status.querySelector(".row-status-text")),
          buttons:[...actions.querySelectorAll("button")].map(rect)};
      });
      assert.ok(metrics.label.width>=20, "Status text must have usable width at "+width);
      assert.ok(metrics.status.right<=metrics.actions.left+1 || metrics.status.bottom<=metrics.actions.top+1 || metrics.actions.bottom<=metrics.status.top+1, "Status and actions overlap at "+width);
      for(const b of metrics.buttons) {
        assert.ok(b.width>=29 && b.height>=29, "Action target too small at "+width);
        assert.ok(b.left>=metrics.row.left-1 && b.right<=metrics.row.right+1, "Clipped row action at "+width);
      }
      await page.screenshot({path:require("node:path").join(evidence,"paused-"+width+".png")});
      console.log("Verified responsive paused row at "+width+"px: "+JSON.stringify(metrics));
    }
    for (const width of [1024,760,480]) {
      await page.setViewportSize({width,height:800});
      await nav("Media studio").click();
      const form=page.locator(".media-search");
      await expect(form.locator("#media-url")).toBeVisible();
      const metrics=await form.evaluate(el=>{
        const rect=n=>{const r=n.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
        return {form:rect(el),input:rect(el.querySelector("input")),buttons:[...el.querySelectorAll(":scope > button")].map(rect)};
      });
      assert.equal(metrics.buttons.length,2);
      assert.ok(metrics.input.width>=100, "Media input too narrow at "+width);
      for(const b of metrics.buttons)assert.ok(b.left>=metrics.form.left-1 && b.right<=metrics.form.right+1 && b.width>=50 && b.height>=29,"Media control clipped at "+width);
      const [a,b]=metrics.buttons;
      assert.ok(a.right<=b.left+1 || b.right<=a.left+1 || a.bottom<=b.top+1 || b.bottom<=a.top+1,"Media controls overlap at "+width);
      await page.screenshot({path:require("node:path").join(evidence,"media-"+width+".png")});
      console.log("Verified responsive media intake at "+width+"px: "+JSON.stringify(metrics));
    }
    await page.setViewportSize({width:1320,height:860});
    await nav("Paused").click();
    await page.getByRole("combobox", {name:"Download queue", exact:true}).selectOption(queueId);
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
