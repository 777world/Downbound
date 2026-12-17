// Horizontal tablists: only the selected tab participates in the tab order.
// Selection follows keyboard navigation, with direction-aware left/right keys.
export function navigateTabs(event) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const list = event.currentTarget;
  const tabs = [...list.querySelectorAll('[role="tab"]')].filter(tab => !tab.disabled && tab.closest('[role="tablist"]') === list);
  const current = tabs.indexOf(event.target);
  if (current < 0 || !tabs.length) return;
  const rtl = getComputedStyle(list).direction === "rtl";
  const delta = (event.key === "ArrowRight" ? 1 : -1) * (rtl ? -1 : 1);
  const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + delta + tabs.length) % tabs.length;
  event.preventDefault();
  event.stopPropagation();
  tabs[next].focus();
  tabs[next].click();
}

