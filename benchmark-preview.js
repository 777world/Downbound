(() => {
  const panel = document.querySelector("#home-benchmark");
  const select = document.querySelector("#home-benchmark-dataset");
  const results = document.querySelector("#home-benchmark-results");
  if (!panel || !select || !results) return;

  const stat = name => panel.querySelector('[data-benchmark-stat="' + name + '"]');
  const labels = {
    "loopback": "Loopback",
    "bandwidth-limited": "Bandwidth limited",
    "latency-and-bandwidth": "Latency + bandwidth",
    "bandwidth-limited-equal-aggregate": "Bandwidth · equal cap",
    "latency-and-bandwidth-equal-aggregate": "Latency + bandwidth · equal cap"
  };
  const formatTime = value => (value / 1000).toFixed(3) + " s";
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  let datasets = [];
  let panelVisible = false;
  let observer;
  if ("IntersectionObserver" in window) {
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        panelVisible = true;
        panel.classList.add("is-visible");
        observer.disconnect();
      }
    }, { threshold: 0.12 });
    observer.observe(panel);
  } else {
    panelVisible = true;
    panel.classList.add("is-visible");
  }

  function renderStats() {
    const totalRows = datasets.reduce((sum, dataset) => sum + dataset.rows.length, 0);
    const passedRows = datasets.reduce((sum, dataset) => sum + dataset.rows.filter(row => row.passed).length, 0);
    if (stat("matrices")) stat("matrices").textContent = String(datasets.length);
    if (stat("transfers")) stat("transfers").textContent = String(totalRows);
    if (stat("integrity")) stat("integrity").textContent = passedRows + " / " + totalRows;
  }

  function addBar(card, label, value, max, isDownbound) {
    const row = make("div", "benchmark-preview-bar");
    row.append(make("span", "benchmark-preview-bar-label", label));
    const track = make("div", "benchmark-preview-track");
    const fill = make("span", "benchmark-preview-fill" + (isDownbound ? " downbound" : ""));
    fill.style.setProperty("--bar-width", Math.max(1, value / max * 100).toFixed(1) + "%");
    track.append(fill);
    row.append(track, make("strong", "", formatTime(value)));
    card.querySelector(".benchmark-preview-bars").append(row);
  }

  function render() {
    const dataset = datasets.find(item => item.id === select.value) || datasets[0];
    if (!dataset) return;
    panel.classList.remove("is-visible");
    results.replaceChildren();

    dataset.summary.forEach(item => {
      const card = make("article", "benchmark-preview-card");
      const head = make("div", "benchmark-preview-card-head");
      const title = make("h4");
      title.append(document.createTextNode(labels[item.profile] || item.profile));
      title.append(make("span", "", item.MiB + " MiB"));
      const downboundWins = item.downboundMs < item.mdmMs;
      const mdmWins = item.mdmMs < item.downboundMs;
      const outcome = downboundWins ? "Downbound lower median" : mdmWins ? "MDM lower median" : "Equal median";
      head.append(title, make("span", "benchmark-preview-outcome", outcome));
      const bars = make("div", "benchmark-preview-bars");
      card.append(head, bars);
      const max = Math.max(item.downboundMs, item.mdmMs);
      addBar(card, "Downbound", item.downboundMs, max, true);
      addBar(card, "MDM " + dataset.mdmVersion, item.mdmMs, max, false);
      results.append(card);
    });

    const checks = dataset.rows.filter(row => row.passed).length;
    const total = dataset.rows.length;
    const timing = dataset.metric === "durableCompletionMs"
      ? "durable completion, including the separately measured file sync"
      : "completed-file time, with checksum verification after the timer";
    const scope = dataset.scope;
    const scopeText = dataset.label + " · " + total + " recorded transfers · " + checks + "/" + total +
      " integrity checks passed · " + timing + ". " + scope;
    document.querySelector("#home-benchmark-scope").textContent = scopeText;

    requestAnimationFrame(() => {
      if (panelVisible) panel.classList.add("is-visible");
    });
    panel.setAttribute("aria-busy", "false");
  }

  fetch("assets/benchmarks/results.json")
    .then(response => {
      if (!response.ok) throw new Error("Benchmark data could not be loaded.");
      return response.json();
    })
    .then(data => {
      datasets = data;
      const allRows = datasets.flatMap(dataset => dataset.rows);
      const passed = allRows.filter(row => row.passed).length;
      if (stat("matrices")) stat("matrices").textContent = String(datasets.length);
      if (stat("transfers")) stat("transfers").textContent = String(allRows.length);
      if (stat("integrity")) stat("integrity").textContent = passed + " / " + allRows.length;

      select.replaceChildren();
      datasets.forEach(dataset => {
        const option = make("option", "", dataset.label);
        option.value = dataset.id;
        select.append(option);
      });
      const preferred = datasets.find(dataset => dataset.id === "phase1-mdm-final");
      select.value = preferred ? preferred.id : datasets[0].id;
      select.addEventListener("change", render);
      render();
    })
    .catch(() => {
      results.replaceChildren(make("p", "benchmark-load-error", "The recorded comparison could not be loaded here. The full benchmark page and raw dataset remain available."));
      panel.setAttribute("aria-busy", "false");
    });
})();
