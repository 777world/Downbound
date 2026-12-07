"use strict";

(() => {
  /** @typedef {Parameters<typeof import('./scan-assistant').recommendScan>} PlanArgs */
  /** @typedef {Awaited<ReturnType<typeof import('./scan-assistant').recommendScan>>['actions'][number]['id']} ActionId */
  /** @param {{help:HTMLButtonElement,advice:HTMLElement,actions:HTMLElement,recommend:typeof import('./scan-assistant').recommendScan,feedback:(text:string,error?:boolean)=>void}} deps */
  function makeRecoveryControls({help,advice,actions,recommend,feedback}) {
    let controller = new AbortController();
    function reset() {
      controller.abort();
      controller = new AbortController();
      help.hidden = true;
      help.disabled = false;
      help.onclick = null;
      advice.textContent = "";
      advice.hidden = true;
      actions.replaceChildren();
      actions.hidden = true;
    }
    /** @param {PlanArgs[0]} facts @param {PlanArgs[1]} model @param {(id:ActionId,signal:AbortSignal)=>Promise<void>} dispatch */
    function offer(facts, model, dispatch) {
      const {signal} = controller;
      help.hidden = false;
      help.onclick = async () => {
        if (signal.aborted || help.disabled) return;
        help.disabled = true;
        const modelWork = new AbortController();
        let dispatching = false;
        /** @param {Awaited<ReturnType<typeof recommend>>} plan */
        function show(plan) {
          advice.textContent = plan.usedModel ? `On-device AI suggestion. ${plan.text}` : plan.text;
          advice.hidden = false;
          actions.replaceChildren();
          for (const action of plan.actions) {
            const button = actions.ownerDocument.createElement("button");
            button.type = "button";
            button.className = "text-button";
            button.textContent = action.label;
            button.onclick = async () => {
              if (signal.aborted || dispatching) return;
              dispatching = true;
              modelWork.abort();
              help.disabled = true;
              for (const control of actions.querySelectorAll("button")) control.disabled = true;
              try {
                await dispatch(action.id, signal);
              } catch {
                if (!signal.aborted) feedback("The recovery step could not finish. Try scanning the current page again.", true);
              } finally {
                dispatching = false;
                if (!signal.aborted) {
                  for (const control of actions.querySelectorAll("button")) control.disabled = false;
                  help.disabled = false;
                }
              }
            };
            actions.append(button);
          }
          actions.hidden = !plan.actions.length;
        }
        try {
          const fallback = await recommend(facts, undefined, signal);
          if (signal.aborted) return;
          show(fallback);
          if (!model) return;
          const modelSignal = AbortSignal.any([signal, modelWork.signal, AbortSignal.timeout(4500)]);
          const refined = await recommend(facts, model, modelSignal);
          if (refined.usedModel && !modelSignal.aborted && !actions.contains(actions.ownerDocument.activeElement))
            show(refined);
        } catch {
          if (!signal.aborted && !modelWork.signal.aborted)
            feedback("Scan advice is unavailable. Try refreshing Website resources.", true);
        } finally {
          if (!signal.aborted && !dispatching) help.disabled = false;
        }
      };
    }
    return {reset,offer};
  }
  Object.defineProperty(globalThis, "DownboundScanRecoveryControls", {value:makeRecoveryControls});
})();
