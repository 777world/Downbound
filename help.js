(() => {
  const search = document.querySelector("#faq-search");
  const list = document.querySelector("#faq-list");
  const empty = document.querySelector("#faq-empty");
  if (!search || !list || !empty) return;
  const items = [...list.querySelectorAll(".faq-item")];
  search.addEventListener("input", () => {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    items.forEach(item => {
      const haystack = (item.textContent + " " + (item.dataset.search || "")).toLowerCase();
      const match = !query || haystack.includes(query);
      item.hidden = !match;
      if (match) visible++;
    });
    empty.hidden = visible !== 0;
  });
})();