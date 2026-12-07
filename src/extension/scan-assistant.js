"use strict";

(() => {
  const policy = typeof module !== "undefined" && module.exports
    ? /** @type {typeof import("./scan-recovery-policy")} */ (require("./scan-recovery-policy"))
    : /** @type {typeof import("./scan-recovery-policy")} */ (Object.getOwnPropertyDescriptor(globalThis, "DownboundScanRecoveryPolicy")?.value);

  /** @typedef {ReturnType<typeof policy.plan>["preferred"]} Suggestion */
  /** @typedef {{prompt(text:string, options:{signal:AbortSignal,responseConstraint:{type:"string",enum:Suggestion[]}}):Promise<string>,destroy():void}} ModelSession */
  /** @typedef {{availability():Promise<string>,create(options:{signal:AbortSignal}):Promise<ModelSession>}} LocalLanguageModel */

  /** @template T @param {Promise<T>} operation @param {AbortSignal} signal @returns {Promise<T|undefined>} */
  async function beforeAbort(operation, signal) {
    let stop = () => {};
    const promise = /** @type {Promise<undefined>} */ (new Promise(resolve=>{stop=()=>resolve(undefined)}));
    signal.addEventListener("abort", stop, {once:true});
    if (signal.aborted) stop();
    try {
      return await Promise.race([operation, promise]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** @param {ModelSession|undefined} session */
  function dispose(session) {
    try { session?.destroy(); } catch {
      // Some adapters already destroy the session when the signal aborts.
    }
  }

  /** @param {Parameters<typeof policy.plan>[0]} facts @param {LocalLanguageModel|undefined} model @param {AbortSignal} [signal] */
  async function recommendScan(facts, model, signal = AbortSignal.timeout(4500)) {
    const plan = policy.plan(facts);
    const fallback = policy.present(plan, plan.preferred, false);
    if (!model || plan.decisive || signal.aborted) return fallback;
    /** @type {ModelSession|undefined} */
    let session;
    try {
      if (await beforeAbort(model.availability(), signal) !== "available" || signal.aborted) return fallback;
      const opening = model.create({signal}).then(opened => {
        if (signal.aborted) {
          dispose(opened);
          return undefined;
        }
        session = opened;
        return opened;
      });
      const active = await beforeAbort(opening, signal);
      if (!active || signal.aborted) return fallback;
      const options = plan.options.map(choice => choice + ": " + policy.suggestions[choice]).join("\n");
      const raw = await beforeAbort(active.prompt(
        plan.evidence + "\nRank one next step based only on the observations. Return its ID.\n" + options,
        {signal,responseConstraint:{type:"string",enum:plan.options}},
      ),signal);
      if (signal.aborted || typeof raw !== "string" || raw.length > 64) return fallback;
      const selected = /** @type {unknown} */ (JSON.parse(raw));
      const choice = plan.options.find(candidate=>candidate===selected);
      return choice ? policy.present(plan, choice, true) : fallback;
    } catch {
      return fallback;
    } finally {
      dispose(session);
    }
  }

  /** @param {string} outcome @param {LocalLanguageModel} [model] @param {AbortSignal} [signal] */
  async function explainScan(outcome, model, signal) {
    const {text,usedModel} = await recommendScan({outcome,canAnalyzePublic:false},model,signal);
    return {text,usedModel};
  }

  const api = { explainScan, recommendScan, beforeAbort };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.defineProperty(globalThis, "DownboundScanAssistant", {value:api});
})();
