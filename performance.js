(() => {
  const datasetSelect = document.querySelector("#benchmark-dataset");
  const profileSelect = document.querySelector("#benchmark-profile");
  const results = document.querySelector("#benchmark-results");
  const summary = document.querySelector("#benchmark-summary");
  const scope = document.querySelector("#benchmark-scope");
  const status = document.querySelector("#benchmark-status");
  const host = document.querySelector("#benchmark-host");
  if (!datasetSelect || !profileSelect || !results || !summary || !scope || !status) return;

  const labels = {
    "loopback": "Loopback",
    "bandwidth-limited": "Bandwidth-limited",
    "latency-and-bandwidth": "Latency + bandwidth",
    "bandwidth-limited-equal-aggregate": "Bandwidth-limited · equal aggregate cap",
    "latency-and-bandwidth-equal-aggregate": "Latency + bandwidth · equal aggregate cap"
  };
  const formatTime = value => (value / 1000).toFixed(3) + " s";
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  let datasets = [];

  function addStat(value, label) {
    const card = make("div", "benchmark-stat");
    card.append(make("strong", "", value), make("span", "", label));
    summary.append(card);
  }

  function addBar(card, app, value, max) {
    const row = make("div", "benchmark-bar-row");
    row.append(make("span", "", app));
    const track = make("div", "benchmark-bar-track");
    const fill = make("span", "benchmark-bar-fill" + (app === "Downbound" ? " downbound" : ""));
    fill.style.width = (value / max * 100).toFixed(3) + "%";
    track.append(fill);
    row.append(track, make("strong", "", formatTime(value)));
    card.querySelector(".benchmark-bars").append(row);
  }

  function renderRuns(details, dataset, profile, bytes) {
    const rows = dataset.rows.filter(row => row.profile === profile && row.bytes === bytes)
      .slice().sort((a, b) => a.run - b.run || a.app.localeCompare(b.app));
    const table = make("table");
    const thead = make("thead");
    const headRow = make("tr");
    ["Application", "Run", "Time", "Integrity"].forEach(label => headRow.append(make("th", "", label)));
    thead.append(headRow);
    const tbody = make("tbody");
    rows.forEach(row => {
      const tr = make("tr");
      tr.append(
        make("td", "", row.app),
        make("td", "", String(row.run)),
        make("td", "", formatTime(row[dataset.metric])),
        make("td", "", row.passed ? "Passed" : "Failed")
      );
      tbody.append(tr);
    });
    table.append(thead, tbody);
    details.append(table);
  }

  function render() {
    const dataset = datasets[Number(datasetSelect.value)] || datasets[0];
    if (!dataset) return;
    const profiles = [...new Set(dataset.summary.map(row => row.profile))];
    const previous = profileSelect.value;
    profileSelect.replaceChildren(make("option", "", "All workloads"));
    profileSelect.options[0].value = "all";
    profiles.forEach(profile => {
      const option = make("option", "", dataset.summary.find(row => row.profile === profile)?.display || labels[profile] || profile);
      option.value = profile;
      profileSelect.append(option);
    });
    if (profiles.includes(previous)) profileSelect.value = previous;
    else profileSelect.value = "all";

    const chosen = profileSelect.value;
    const visible = dataset.summary.filter(row => chosen === "all" || row.profile === chosen);
    const visibleRuns = dataset.rows.filter(row => chosen === "all" || row.profile === chosen);
    const passed = visibleRuns.filter(row => row.passed).length;
    summary.replaceChildren();
    addStat(String(visible.length), "workload conditions shown");
    addStat(String(visibleRuns.length), "individual recorded runs");
    addStat(passed + " / " + visibleRuns.length, "runs passed recorded integrity checks");
    scope.textContent = dataset.scope;
    if (host) {
      const cpu = dataset.host && dataset.host.cpu ? dataset.host.cpu : "Windows test host";
      host.textContent = [cpu, dataset.host?.logicalCpus ? dataset.host.logicalCpus + " logical CPUs" : "", dataset.host?.ram || "Approximately 8 GiB RAM (historical VM)", "MDM " + dataset.mdmVersion, dataset.startedAt.slice(0,10)].filter(Boolean).join(" · ");
    }

    results.replaceChildren();
    const max = Math.max(...dataset.summary.flatMap(item => [item.downboundMs, item.mdmMs]));
    visible.forEach(item => {
      const card = make("article", "benchmark-result-card");
      const head = make("div", "benchmark-result-head");
      const titleWrap = make("div");
      titleWrap.append(make("h3", "", (item.display || labels[item.profile] || item.profile) + " · " + Number(item.MiB.toFixed(2)) + " MiB"));
      titleWrap.append(make("p", "", "Median of " + item.runsPerApp + " runs per application"));
      const downboundWins = item.downboundMs < item.mdmMs;
      const mdmWins = item.mdmMs < item.downboundMs;
      const winner = downboundWins ? "Downbound lower median" : mdmWins ? "MDM lower median" : "Equal median";
      head.append(titleWrap, make("span", "benchmark-winner", winner));
      card.append(head);

      const bars = make("div", "benchmark-bars");
      card.append(bars);
      addBar(card, "Downbound", item.downboundMs, max);
      addBar(card, "MDM " + dataset.mdmVersion.replace(/ CLI$/, "") + " CLI", item.mdmMs, max);

      const faster = Math.min(item.downboundMs, item.mdmMs);
      const slower = Math.max(item.downboundMs, item.mdmMs);
      const delta = slower > 0 ? ((slower - faster) / slower * 100).toFixed(1) : "0.0";
      const who = downboundWins ? "Downbound" : mdmWins ? "MDM" : "Neither";
      card.append(make("p", "benchmark-delta", who + (who === "Neither" ? " has the same median." : " median was " + delta + "% lower in this controlled workload.")));

      const details = make("details", "benchmark-runs");
      details.append(make("summary", "", "Inspect all recorded runs (" + item.runsPerApp * 2 + ")"));
      renderRuns(details, dataset, item.profile, item.bytes || item.MiB * 1024 * 1024);
      card.append(details);
      results.append(card);
    });

    const metric = dataset.metric === "durableCompletionMs"
      ? "Durable completion time, including the separately measured external file sync."
      : dataset.metric === "transferWindowMs"
      ? "Transfer window from first HTTP request through download-process exit; checksum verification followed the timer."
      : "Completed-file timer; checksum verification followed the timer."
    status.textContent = "Metric: " + metric + " Lower is better. Shared chart scale: 0–" + formatTime(max) + ". Recorded workload measurements, not current-release certification.";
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
      status.textContent = passed + " of " + allRows.length + " recorded transfers passed the original integrity checks. Loading comparison details…";
      datasetSelect.replaceChildren();
      datasets.forEach((dataset, index) => {
        const option = make("option", "", dataset.label);
        option.value = String(index);
        datasetSelect.append(option);
      });
      const requested = new URLSearchParams(location.search).get("matrix");
      const index = datasets.findIndex(dataset => dataset.id === requested);
      datasetSelect.value = String(index >= 0 ? index : 0);
      render();
    })
    .catch(() => {
      status.textContent = "The interactive dataset could not be loaded. You can still inspect the complete raw results and methodology using the links below.";
      results.replaceChildren(make("p", "fine-print", "Benchmark data unavailable in this session."));
    });

  datasetSelect.addEventListener("change", render);
  profileSelect.addEventListener("change", render);
})();