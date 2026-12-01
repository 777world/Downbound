(() => {
  const button = document.querySelector(".menu-toggle");
  const navigation = document.querySelector("#primary-nav");
  if (!button || !navigation) return;

  const setOpen = open => {
    button.setAttribute("aria-expanded", String(open));
    button.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
    navigation.classList.toggle("is-open", open);
  };

  button.addEventListener("click", () => {
    setOpen(button.getAttribute("aria-expanded") !== "true");
  });
  navigation.querySelectorAll("a").forEach(link => {
    link.addEventListener("click", () => setOpen(false));
  });
  document.addEventListener("pointerdown", event => {
    if (!navigation.contains(event.target) && !button.contains(event.target)) setOpen(false);
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") setOpen(false);
  });
})();
