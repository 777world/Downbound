"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { explainScan, recommendScan } = require("../src/extension/scan-assistant");

test("popup recovery can dispatch its built-in action while the model is waiting", { timeout: 2000 }, async () => {
  const context = vm.createContext({ AbortSignal, AbortController });
  const uiFile = path.join(__dirname, "../src/extension/scan-recovery-ui.js");
  vm.runInContext(fs.readFileSync(uiFile, "utf8"), context, { filename: uiFile });

  const help = { hidden: true, disabled: false };
  const advice = { hidden: true, textContent: "" };
  const buttons = [];
  const actions = {
    hidden: true,
    ownerDocument: { activeElement: null, createElement: () => ({ disabled: false }) },
    replaceChildren: () => { buttons.length = 0; },
    append: (button) => buttons.push(button),
    querySelectorAll: () => buttons,
    contains: (element) => buttons.includes(element),
  };
  let releaseAvailability;
  const availability = new Promise((resolve) => { releaseAvailability = resolve; });
  let markAvailabilityStarted;
  const availabilityStarted = new Promise((resolve) => { markAvailabilityStarted = resolve; });
  const model = {
    availability() { markAvailabilityStarted(); return availability; },
    create() { assert.fail("A completed action must cancel pending model work"); },
  };
  const dispatched = [];
  const controls = context.DownboundScanRecoveryControls({
    help, advice, actions, recommend: recommendScan, feedback: assert.fail,
  });
  controls.offer({ outcome: "unresolved", canAnalyzePublic: false }, model, async (action) => {
    dispatched.push(action);
  });
  const pending = help.onclick();
  await Promise.race([
    availabilityStarted,
    pending.then(() => { assert.fail("Expected a pending model check"); }),
  ]);
  assert.equal(actions.hidden, false);
  assert.equal(buttons[0].disabled, false);
  assert.match(advice.textContent, /matching the active player/);
  await buttons[0].onclick();
  releaseAvailability("available");
  await pending;
  assert.deepEqual(dispatched, ["rescan"]);
  assert.equal(help.disabled, false);
  assert.doesNotMatch(advice.textContent, /AI suggestion/);
});

test("the local model selects only a supported action ID and frees its session", async () => {
  let destroyed = false;
  const model = {
    availability: async () => "available",
    create: async () => ({
      async prompt(text, options) {
        assert.match(text, /could not verify/);
        assert.deepEqual(options.responseConstraint.enum, ["match", "post"]);
        return '"post"';
      },
      destroy() { destroyed = true; },
    }),
  };
  assert.deepEqual(await explainScan("unresolved", model), {
    text: "Open the video's own post and scan again there.", usedModel: true,
  });
  assert.equal(destroyed, true);
});

test("unavailable, invalid and protected cases retain fixed local advice", async () => {
  const baseline = await explainScan("empty");
  const unavailable = { availability: async () => "downloadable", create() { assert.fail("must not download a model"); } };
  const invalid = { availability: async () => "available", create: async () => ({ prompt: async () => '"invented"', destroy() {} }) };
  assert.deepEqual(await explainScan("empty", unavailable), baseline);
  assert.deepEqual(await explainScan("empty", invalid), baseline);
  assert.deepEqual(await explainScan("empty", invalid, AbortSignal.abort()), baseline);
  assert.equal((await explainScan("protected", unavailable)).usedModel, false);
});

test("leaving the scan cancels a pending model availability check", async () => {
  const controller = new AbortController();
  const model = {
    availability: () => new Promise(() => {}),
    create() { assert.fail("cancelled scan must not create a model session"); },
  };
  const pending = explainScan("empty", model, controller.signal);
  controller.abort();
  assert.deepEqual(await pending, await explainScan("empty"));
});

test("AI can rank public analysis first without receiving page data or taking action", async () => {
  const model = {
    availability: async () => "available",
    create: async () => ({
      async prompt(text, options) {
        assert.doesNotMatch(text, /private\.example|token/);
        assert.deepEqual(options.responseConstraint.enum, ["match", "post", "analyze"]);
        return '"analyze"';
      },
      destroy() {},
    }),
  };
  const plan = await recommendScan({outcome:"unresolved",canAnalyzePublic:true,page:"https://private.example/?token=secret"}, model);
  assert.equal(plan.usedModel, true);
  assert.deepEqual(plan.actions.map(action => action.id), ["analyze", "rescan"]);
  assert.deepEqual((await recommendScan({outcome:"protected",canAnalyzePublic:true}, model)).actions, []);
});

test("public analysis is offered only for eligible evidence, even with an invented model choice", async () => {
  const model = {availability:async()=>"available",create:async()=>({prompt:async()=>'"analyze"',destroy(){}})};
  assert.deepEqual((await recommendScan({outcome:"empty",canAnalyzePublic:false},model)).actions.map(action=>action.id), ["rescan"]);
  assert.deepEqual((await recommendScan({outcome:"empty",canAnalyzePublic:true})).actions.map(action=>action.id), ["rescan","analyze"]);
});

test("the same evidence rules work without AI on any browser", async () => {
  const unavailable = {availability() { assert.fail("decisive evidence should skip the model"); }};
  for (const [facts, first] of [
    [{outcome:"unresolved",playerCount:1,loadingCount:1,activeCount:0},"wait"],
    [{outcome:"empty",playerCount:0,canAnalyzePublic:true},"analyze"],
    [{outcome:"unresolved",playerCount:2,activeCount:2,canAnalyzePublic:true},"rescan"],
    [{outcome:"unresolved",playerCount:2,protectedCount:1,canAnalyzePublic:true},"rescan"],
  ]) {
    const plan = await recommendScan(facts, unavailable);
    assert.equal(plan.actions[0].id,first);
    assert.equal(plan.usedModel,false);
    if (facts.protectedCount) assert.equal(plan.actions.some(action=>action.id==="analyze"),false);
  }
});

test("aborting a model that never returns from prompt immediately restores browser-only guidance", async () => {
  const abort = new AbortController();
  let destroyed = false;
  let promptStarted;
  const started = new Promise(resolve=>{promptStarted=resolve});
  const model = {availability:async()=>"available",create:async()=>({
    prompt() { promptStarted(); return new Promise(()=>{}); }, destroy() { destroyed = true; },
  })};
  const pending = explainScan("unresolved", model, abort.signal);
  await started;
  abort.abort();
  assert.deepEqual(await pending, await explainScan("unresolved"));
  assert.equal(destroyed,true);
});

test("playback and site-access failures require a fresh browser scan", async () => {
  const model = { availability() { assert.fail("browser failures should skip the model"); } };
  for (const [outcome, guidance] of [
    ["scan-unavailable", /site access/],
    ["playback-failed", /Once it plays/],
  ]) {
    const plan = await recommendScan({outcome,canAnalyzePublic:true},model);
    assert.match(plan.text,guidance);
    assert.deepEqual(plan.actions.map(action=>action.id),["rescan"]);
    assert.equal(plan.usedModel,false);
  }
});
