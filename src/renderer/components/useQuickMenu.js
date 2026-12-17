import { useEffect, useId, useRef, useState } from "react";

// Shared titlebar menu behavior. Keep pointer dismissal, keyboard navigation and
// focus restoration identical for language, theme and interface density.
export default function useQuickMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const menuId = useId();
  const edge = useRef(null);
  const items = () => [...(root.current?.querySelectorAll('[role="menuitem"], [role="menuitemradio"]') || [])].filter(el => !el.disabled);
  const close = (restore = false) => {
    setOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!open) return;
    const options = items();
    if (edge.current) {
      (edge.current === "last" ? options.at(-1) : options[0])?.focus();
      edge.current = null;
    } else {
      (options.find(el => el.getAttribute("aria-checked") === "true") || options[0])?.focus();
    }
    const outside = e => { if (!root.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const onKeyDown = e => {
    if (!open && e.target === trigger.current && ["ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault(); edge.current = e.key === "ArrowUp" ? "last" : "first"; setOpen(true); return;
    }
    if (!open) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === "Tab") { close(true); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const options = items();
    if (!options.length) return;
    e.preventDefault();
    const index = options.indexOf(document.activeElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 :
      (Math.max(index, 0) + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    options[next]?.focus();
  };
  return { open, root, close, onKeyDown, menuId, triggerProps: {
    ref: trigger, "aria-haspopup": "menu", "aria-expanded": open,
    "aria-controls": open ? menuId : undefined, onClick: () => open ? close(true) : setOpen(true)
  }};
}

