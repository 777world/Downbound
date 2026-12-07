"use strict";

(() => {
  const suggestions = Object.freeze({
    play: "Play the intended video, then refresh Website resources.",
    post: "Open the video's own post and scan again there.",
    match: "Play only the intended video, then try matching the active player again.",
    refresh: "Refresh the website scan after the player finishes loading.",
    unavailable: "Refresh the page and reopen Downbound's browser popup.",
    siteAccess: "Check Downbound’s site access in your browser, then reload the page and scan again.",
    playbackFailed: "Try playing the video on the page. Once it plays, scan again.",
    protected: "The browser reported protected playback. Use the site's own viewing or download options.",
    analyze: "Check the public page for video sources in Downbound Media Studio.",
    wait: "Watch the current page briefly for the player to finish loading.",
  });
  /** @typedef {keyof typeof suggestions} Suggestion */
  /** @typedef {{outcome:string,canAnalyzePublic:boolean,playerCount?:number,loadingCount?:number,activeCount?:number,protectedCount?:number}} ScanFacts */
  /** @typedef {{id:"rescan"|"analyze"|"wait",label:string}} ScanAction */
  const outcomes = Object.freeze({
    empty: { fact: "The scan did not detect a downloadable media resource.", choices: /** @type {const} */ (["play", "post"]) },
    unresolved: { fact: "The scan detected a player, but could not verify a downloadable resource for it.", choices: /** @type {const} */ (["match", "post"]) },
    truncated: { fact: "The scan reached its resource limit before matching this video.", choices: /** @type {const} */ (["post", "play"]) },
    failed: { fact: "The browser could not complete the scan.", choices: /** @type {const} */ (["unavailable", "refresh"]) },
    "scan-unavailable": { fact: "The browser could not reach the page scanner.", choices: /** @type {const} */ (["siteAccess"]) },
    "playback-failed": { fact: "The browser reported a playback error.", choices: /** @type {const} */ (["playbackFailed"]) },
    protected: { fact: "The browser identified protected playback.", choices: /** @type {const} */ (["protected"]) },
  });

  /** @param {unknown} value @returns {number|undefined} */
  const count = value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 720) : undefined;

  /** @param {ScanFacts} input */
  function plan(input) {
    const key = Object.hasOwn(outcomes, input.outcome) ? /** @type {keyof typeof outcomes} */ (input.outcome) : "failed";
    const { fact, choices } = outcomes[key];
    const players = count(input.playerCount);
    const loading = count(input.loadingCount) ?? 0;
    const active = count(input.activeCount) ?? 0;
    const protectedPlayers = count(input.protectedCount) ?? 0;
    /** @type {Suggestion[]} */
    const options = [...choices];
    let preferred = options[0];
    let decisive = options.length === 1 || key === "failed";
    const publicPage = input.canAnalyzePublic === true && protectedPlayers === 0 && !decisive;
    if (publicPage) options.push("analyze");
    const canWait = key === "unresolved" && players === 1 && loading === 1 && protectedPlayers === 0 && active === 0;
    if (canWait) {
      options.unshift("wait");
      preferred = "wait";
      decisive = true;
    } else if (key === "unresolved" && (active > 1 || protectedPlayers > 0)) {
      preferred = "match";
      decisive = true;
    } else if (key === "empty" && players === 0 && publicPage) {
      preferred = "analyze";
      decisive = true;
    }
    const evidence = players === undefined ? fact : `${fact} Observed players: ${players}. Active: ${active}. Loading: ${loading}. Protected: ${protectedPlayers}.`;
    return { evidence, options, preferred, decisive };
  }

  /** @param {ReturnType<typeof plan>} recovery @param {Suggestion} choice @param {boolean} usedModel */
  function present(recovery, choice, usedModel) {
    /** @type {ScanAction[]} */
    const actions = [];
    if (choice === "wait") actions.push({id:"wait", label:"Watch for the video"});
    if (choice === "analyze") actions.push({id:"analyze", label:"Analyze in Media Studio"});
    if (choice !== "protected") actions.push({id:"rescan", label:"Scan this page again"});
    if (choice !== "analyze" && recovery.options.includes("analyze")) actions.push({id:"analyze", label:"Analyze in Media Studio"});
    return { text:suggestions[choice], usedModel, actions };
  }

  const api = Object.freeze({ plan, present, suggestions });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.defineProperty(globalThis, "DownboundScanRecoveryPolicy", {value:api});
})();
