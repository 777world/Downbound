"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { WindowsWakeSchedule, settingKeys } = require("./WindowsWakeSchedule");

const enabledSettings = {
  scheduleEnabled: true,
  scheduleWakeEnabled: true,
  scheduleStartMinute: 480,
  scheduleEndMinute: 1020,
};

test("global wake schedule registers once and skips identical configurations", async () => {
  const calls = [];
  const schedule = new WindowsWakeSchedule({
    executable: "C:/Program Files/Downbound/Downbound.exe",
    run: async (...args) => calls.push(args),
  });

  await schedule.configure(enabledSettings);
  await schedule.configure({ ...enabledSettings });

  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "powershell.exe");
  assert.equal(calls[0][2].env.DOWNBOUND_WAKE_START, "480");
  assert.equal(
    calls[0][2].env.DOWNBOUND_WAKE_EXECUTABLE,
    "C:/Program Files/Downbound/Downbound.exe",
  );
  assert.equal(calls[0][2].windowsHide, true);
  assert.equal(settingKeys.has("scheduleStartMinute"), true);
  assert.equal(settingKeys.has("scheduleEndMinute"), true);
});

test("global wake schedule removes the task when disabled and retries failed updates", async () => {
  const calls = [];
  let shouldFail = true;
  const schedule = new WindowsWakeSchedule({
    executable: "C:/Downbound.exe",
    run: async (...args) => {
      calls.push(args);
      if (shouldFail) {
        shouldFail = false;
        throw new Error("Task Scheduler unavailable.");
      }
    },
  });

  await assert.rejects(schedule.configure(enabledSettings), /Task Scheduler unavailable/);
  await schedule.configure(enabledSettings);
  await schedule.configure({
    ...enabledSettings,
    scheduleWakeEnabled: false,
  });

  assert.equal(calls.length, 3);
  assert.equal(calls[1][2].env.DOWNBOUND_WAKE_START, "480");
  assert.equal(calls[2][2].env.DOWNBOUND_WAKE_START, "");
});
