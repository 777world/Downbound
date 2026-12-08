// Runs the REAL unpacked Chromium extension in a real browser against the
// INSTALLED Electron app and its provisioned authenticated direct bridge.
// Native bootstrap/cold start is exercised separately. No fake browser API.
// Vivaldi can advertise guest tabs as CDP "other" targets.
if (process.argv[4] === "vivaldi") process.env.PW_CHROMIUM_ATTACH_TO_OTHER = "1";
const { chromium, expect } = require("@playwright/test");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const net = require("node:net");
const fs = require("node:fs/promises");
const path = require("node:path");
const { fixtureServer, waitFor, checksum } = require("../../tests/helpers");
const { mediaFixture } = require("../../tests/media-fixture");
const { prepareTestExtension } = require("./prepare-test-extension");
const { CHROMIUM_ID } = require("../../src/main/browser-integration/catalog");
const exec = promisify(execFile);
async function availableLoopbackPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()),
  );
  return port;
}
(async () => {
  const [executable, root, browserId = "chromium", browserExecutable] =
    process.argv.slice(2);
  if (!executable || !root)
    throw new Error(
      "Usage: node test-extension.js installed.exe report-folder",
    );
  await fs.mkdir(root, { recursive: true });
  const work = path.join(
    process.env.RUNNER_TEMP || require("node:os").tmpdir(),
    `downbound-browser-${process.pid}`,
  );
  await fs.mkdir(work, { recursive: true });
  const userData = path.join(work, "extension-app-data"),
    cleanups = [];
  const browserPort = await availableLoopbackPort();
  const t = {
    after: (fn) => cleanups.push(fn),
    skip: (reason) => {
      throw new Error(reason);
    },
  };
  const chromeFamily = ["chrome", "edge"].includes(browserId);
  const fixture = await fixtureServer(t, { size: 1024 * 1024, delay: 5 }),
    media = await mediaFixture(t);
  let app;
  let logs = "";
  const startApp = () => {
    app = spawn(
      executable,
      ["--test-user-data", userData, "--test-browser-port", String(browserPort), "--remote-debugging-port=9223"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    app.stdout.on("data", (chunk) => {
      logs += chunk;
    });
    app.stderr.on("data", (chunk) => {
      logs += chunk;
    });
    return app;
  };
  startApp();
  let electron,
    browser,
    externalBrowser,
    externalProcess,
    externalPid,
    externalError,
    baseline,
    failureCategory;
  const closeBrowser = async () => {
    if (externalBrowser) {
      console.log("[vivaldi] closing headed browser process tree");
      // Vivaldi's launcher PID and real browser PID differ. Browser.close and
      // Playwright's CDP close can both wait forever after the headed process
      // begins shutting down, so every graceful operation is bounded and the
      // verified CDP browser process tree is always reaped afterward.
      if (externalBrowser.isConnected()) {
        const session = await Promise.race([
          externalBrowser.newBrowserCDPSession().catch(() => null),
          new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
        ]);
        if (session)
          await Promise.race([
            session.send("Browser.close").catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 2000)),
          ]);
      }
      for (const pid of new Set([externalPid, externalProcess?.pid])) {
        if (pid)
          await exec("taskkill.exe", ["/pid", String(pid), "/T", "/F"], {
            timeout: 15000,
          }).catch(() => {});
      }
      await Promise.race([
        externalBrowser.close().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      externalBrowser = null;
      externalProcess = null;
      externalPid = null;
      browser = null;
      console.log("[vivaldi] headed browser process tree closed");
    } else if (browser) {
      await browser.close();
      browser = null;
    }
  };
  try {
    await waitFor(
      async () => {
        try {
          return (await fetch("http://127.0.0.1:9223/json/version")).ok;
        } catch {
          return false;
        }
      },
      30000,
      "installed Electron remote debugging",
    );
    electron = await chromium.connectOverCDP("http://127.0.0.1:9223");
    let page;
    await waitFor(
      () => {
        page = electron
          .contexts()[0]
          ?.pages()
          .find((page) => page.url().startsWith("file://"));
        return !!page;
      },
      30000,
      "installed renderer page",
    );
    await page.waitForSelector(".sidebar");
    let invoke = (channel, ...args) =>
      page.evaluate(
        ([channel, args]) => window.downbound.invoke(channel, ...args),
        [channel, args],
      );
    await invoke("settings:set", { key: "firstRunCompleted", value: true });
    await invoke("settings:set", {
      key: "defaultDownloadPath",
      value: path.join(work, "browser-downloads"),
    });
    const prepared = await prepareTestExtension(executable,userData,browserId,invoke,browserPort);
    if (browserId === "vivaldi") {
      // Vivaldi exited before CDP with the generic Playwright launch flags.
      // Compare a normal baseline WITHOUT Downbound before testing its extension;
      // a clean-browser startup failure is unverified, not an invented app pass.
      const openVivaldi = async (withExtension) => {
        console.log(
          `[vivaldi] launching ${withExtension ? "extension" : "clean baseline"} profile`,
        );
        externalError = undefined;
        externalProcess = spawn(
          browserExecutable,
          [
            `--user-data-dir=${path.join(work, withExtension ? "chromium-profile" : "vivaldi-baseline-profile")}`,
            "--remote-debugging-port=9224",
            ...(withExtension ? [`--load-extension=${prepared.path}`] : []),
            // Vivaldi may expose no initial page target to Playwright and
            // ignore Target.createTarget even while its extension worker runs.
            // Open the genuine installed extension popup as a browser startup
            // tab instead; the checks below still require the real bridge.
            withExtension
              ? `chrome-extension://${CHROMIUM_ID}/popup.html`
              : "about:blank",
          ],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
        externalProcess.on("error", (error) => {
          externalError = error;
        });
        for (const stream of [externalProcess.stdout, externalProcess.stderr])
          stream.on("data", (chunk) => {
            logs += "Vivaldi: " + chunk.toString();
          });
        await waitFor(
          async () => {
            if (externalError) throw externalError;
            if (
              externalProcess.exitCode !== null &&
              externalProcess.exitCode !== 0
            )
              throw new Error(
                `Vivaldi exited ${externalProcess.exitCode} before CDP connection`,
              );
            try {
              return (await fetch("http://127.0.0.1:9224/json/version")).ok;
            } catch {
              return false;
            }
          },
          30000,
          "normal headed Vivaldi debugging endpoint",
        );
        externalBrowser = await chromium.connectOverCDP(
          "http://127.0.0.1:9224",
          {
            timeout: 30000,
          },
        );
        const session = await externalBrowser.newBrowserCDPSession();
        externalPid = (
          await session.send("SystemInfo.getProcessInfo")
        ).processInfo.find((info) => info.type === "browser")?.id;
        await session.detach();
        if (!externalPid)
          throw new Error(
            "Vivaldi did not expose a browser PID for safe test-only cleanup",
          );
        browser = externalBrowser.contexts()[0];
        console.log(
          `[vivaldi] ${withExtension ? "extension" : "clean baseline"} CDP ready`,
        );
      };
      try {
        await openVivaldi(false);
      } catch (error) {
        baseline = { passed: false, error: error.message };
        failureCategory = "browser-baseline";
        throw error;
      }
      baseline = { passed: true, version: externalBrowser.version() };
      await closeBrowser();
      await waitFor(
        async () => {
          try {
            return !(
              await fetch("http://127.0.0.1:9224/json/version", {
                signal: AbortSignal.timeout(700),
              })
            ).ok;
          } catch {
            return true;
          }
        },
        10000,
        "clean Vivaldi baseline closed",
      );
      await openVivaldi(true);
    } else {
      browser = await chromium.launchPersistentContext(
        path.join(work, "chromium-profile"),
        {
          ...(browserExecutable
            ? { executablePath: browserExecutable }
            : { channel: "chromium" }),
          // Vivaldi's Windows headless process crashed before extension loading.
          // Exercise its real headed UI; Chrome also needs its normal approval UI.
          headless: !chromeFamily,
          timeout: 60000,
          ignoreDefaultArgs: ["--disable-extensions"],
          args:
            chromeFamily
              ? ["--enable-unsafe-extension-debugging"]
              : [
                  `--disable-extensions-except=${prepared.path}`,
                  `--load-extension=${prepared.path}`,
                ],
        },
      );
    }
    if (chromeFamily) {
      // Use the browser's supported DevTools install operation in the fresh
      // profile. This tests integration without editing a user's profile or
      // using enterprise policy. The native picker is a separate manual check.
      const session = await browser.browser().newBrowserCDPSession();
      try {
        const installed = await session.send("Extensions.loadUnpacked", { path: prepared.path });
        if (installed.id !== CHROMIUM_ID)
          throw new Error("Unexpected extension ID from the browser's developer installer");
      } finally {
        await session.detach();
      }
    }
    let worker;
    console.log(`[${browserId}] waiting for Downbound service worker`);
    const workerProbe = waitFor(
      () => {
        worker = browser
          .serviceWorkers()
          .find((candidate) => new URL(candidate.url()).host === CHROMIUM_ID);
        return !!worker;
      },
      30000,
      `Downbound service worker in ${browserId} (not a browser's built-in extension)`,
    );
    if (browserId === "vivaldi") {
      // Vivaldi can keep a live CDP TCP connection while an extension-target
      // query is permanently stalled. A hard deadline leaves reproducible
      // evidence instead of consuming the entire six-minute browser job.
      let timeout;
      try {
        await Promise.race([
          workerProbe,
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Vivaldi extension target discovery blocked for 45 seconds after healthy headed CDP startup.")),
              45000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    } else {
      await workerProbe;
    }
    console.log(`[${browserId}] Downbound service worker verified`);
    const assertId = new URL(worker.url()).host;
    if (assertId !== CHROMIUM_ID)
      throw new Error(`Unexpected extension ID ${assertId}`);
    console.log(`[${browserId}] opening extension popup`);
    const popupUrl = 'chrome-extension://' + CHROMIUM_ID + '/popup.html';
    async function openVivaldiTab(url) {
      const tabId = await worker.evaluate(async (address) => {
        const tab = await chrome.tabs.create({ url: address, active: true });
        return tab.id;
      }, url);
      if (!Number.isInteger(tabId)) throw new Error("Vivaldi returned no tab ID");
      // Vivaldi can open a genuine tab without advertising it in the first
      // Playwright context. Search every context, then try a browser-owned
      // blank tab before reporting a real failure.
      const pages = () => externalBrowser.contexts().flatMap((context) => context.pages());
      let result;
      try {
        await waitFor(() => {
          result = pages().find((candidate) => candidate.url() === url);
          return Boolean(result);
        }, 6500, "real Vivaldi tab " + url);
      } catch (firstError) {
        const cdp = await externalBrowser.newBrowserCDPSession();
        try {
          const { targetInfos } = await cdp.send("Target.getTargets");
          console.log("[vivaldi] tab " + tabId + " target snapshot: " +
            JSON.stringify(targetInfos.filter((target) =>
              target.url.includes(CHROMIUM_ID) || target.url.includes("127.0.0.1") ||
              target.url.startsWith("about:") || target.type === "page"
            ).slice(0, 25).map((target) => ({
              type: target.type, attached: target.attached,
              url: target.url.slice(0, 160),
            }))));
        } finally {
          await cdp.detach();
        }
        const blank = pages().find((candidate) =>
          candidate.url() === "about:blank" || candidate.url().startsWith("vivaldi://"));
        if (blank) {
          await blank.goto(url, { waitUntil: "domcontentloaded", timeout: 12000 });
          result = blank;
          console.log("[vivaldi] navigated an existing browser-owned tab to the requested URL");
        } else {
          await waitFor(() => {
            result = pages().find((candidate) => candidate.url() === url);
            return Boolean(result);
          }, 12000, "real Vivaldi tab " + url);
        }
      }
      return result;
    }
    const popup = browserId === "vivaldi"
      ? browser.pages().find((candidate) => candidate.url() === popupUrl) ||
        await openVivaldiTab(popupUrl)
      : await browser.newPage();
    await popup.goto(`chrome-extension://${CHROMIUM_ID}/popup.html`, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    console.log(`[${browserId}] extension popup DOM loaded`);
    await expect(popup.locator("#status")).toHaveText(
      /Connected · Secure local bridge/,
      { timeout: 30000 },
    );
    console.log(`[${browserId}] secure bridge visible in popup`);
    const status = await invoke("browser:status");
    if (
      !status.websocket.sessions.some(
        (session) =>
          session.browserId === browserId &&
          session.transport === "websocket" &&
          session.credential === "provisioned",
      )
    )
      throw new Error(`No verified provisioned direct ${browserId} session`);
    await popup.locator("#url").fill(fixture.url + "/file.bin");
    await popup.locator("#send").click();
    await expect(popup.locator("#message")).toHaveText(
      "Download queued in Downbound.",
      { timeout: 20000 },
    );
    await waitFor(
      async () =>
        (await invoke("download:get-all")).some(
          (item) =>
            item.url === fixture.url + "/file.bin" &&
            item.status === "completed",
        ),
      20000,
      "browser-origin file download",
    );
    const item = (await invoke("download:get-all")).find(
      (item) => item.url === fixture.url + "/file.bin",
    );
    if (
      checksum(await fs.readFile(item.filePath)) !==
      checksum(fixture.state.data)
    )
      throw new Error("Browser download hash mismatch");

    // Keep the browser and extension worker alive while the installed desktop
    // exits and starts again. The saved browser-scoped capability must reconnect
    // directly; this is the user-visible recovery path after a desktop restart.
    await invoke("app:quit");
    await waitFor(() => app.exitCode !== null, 15000, "desktop restart stop");
    await electron.close().catch(() => {});
    electron = null;
    await waitFor(
      async () => {
        try {
          return !(await fetch("http://127.0.0.1:9223/json/version")).ok;
        } catch {
          return true;
        }
      },
      10000,
      "old desktop debugging endpoint closed",
    );
    startApp();
    await waitFor(
      async () => {
        try {
          return (await fetch("http://127.0.0.1:9223/json/version")).ok;
        } catch {
          return false;
        }
      },
      30000,
      "restarted installed Electron debugging endpoint",
    );
    electron = await chromium.connectOverCDP("http://127.0.0.1:9223");
    page = null;
    await waitFor(
      () => {
        page = electron
          .contexts()[0]
          ?.pages()
          .find((candidate) => candidate.url().startsWith("file://"));
        return !!page;
      },
      30000,
      "restarted installed renderer page",
    );
    await page.waitForSelector(".sidebar");
    invoke = (channel, ...args) =>
      page.evaluate(
        ([invokeChannel, invokeArgs]) =>
          window.downbound.invoke(invokeChannel, ...invokeArgs),
        [channel, args],
      );
    await expect(popup.locator("#status")).toHaveText(
      /Connected · Secure local bridge/,
      { timeout: 45000 },
    );
    await waitFor(
      async () => {
        const restartedStatus = await invoke("browser:status");
        return restartedStatus.websocket.sessions.some(
          (session) =>
            session.browserId === browserId &&
            session.transport === "websocket" &&
            session.credential === "provisioned",
        );
      },
      45000,
      "extension direct reconnect after desktop restart",
    );
    const restartUrl = fixture.url + "/file.bin?desktop-restart=1";
    await popup.locator("#url").fill(restartUrl);
    await popup.locator("#send").click();
    await expect(popup.locator("#message")).toHaveText(
      "Download queued in Downbound.",
      { timeout: 20000 },
    );
    await waitFor(
      async () =>
        (await invoke("download:get-all")).some(
          (download) =>
            download.url === restartUrl && download.status === "completed",
        ),
      30000,
      "download handoff after automatic direct reconnect",
    );

    const siteUrl = media.server.url + "/watch.html";
    const site = browserId === "vivaldi" ? await openVivaldiTab(siteUrl) : await browser.newPage();
    if (browserId !== "vivaldi") await site.goto(siteUrl);
    await waitFor(
      () =>
        worker.evaluate(() =>
          Array.from(detected.values()).some((items) =>
            items.some(
              (item) =>
                item.url.includes("/fixture.mp4") ||
                item.url.includes("/video.mp4"),
            ),
          ),
        ),
      15000,
      "content-script media detection",
    );
    const ordinaryUrl = fixture.url + "/file.bin?ordinary-browser=1";
    await site.evaluate(() => {
      document.cookie = "downbound_e2e=browser-cookie; SameSite=Lax";
    });
    await site.evaluate((url) => {
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "ordinary-browser.bin";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }, ordinaryUrl);
    await waitFor(
      async () =>
        (await invoke("download:get-all")).some(
          (item) => item.url === ordinaryUrl && item.status === "completed",
        ),
      30000,
      "ordinary browser-download interception",
    );
    const ordinary = (await invoke("download:get-all")).find(
      (item) => item.url === ordinaryUrl,
    );
    if (!ordinary.browserTransferId || ordinary.browserSource !== browserId)
      throw new Error("Ordinary download lacks browser handoff identity");
    if (
      checksum(await fs.readFile(ordinary.filePath)) !==
      checksum(fixture.state.data)
    )
      throw new Error("Ordinary intercepted download hash mismatch");
    const desktopProbe = fixture.state.requests.find(
      (request) =>
        request.url.includes("ordinary-browser=1") &&
        request.range === "bytes=0-0",
    );
    if (!desktopProbe?.cookie?.includes("downbound_e2e=browser-cookie"))
      throw new Error("Ordinary handoff did not forward the browser cookie");
    // Electron's desktop-complete event and Chromium's native cancel+erase
    // acknowledgement are two asynchronous processes. Require both, not an
    // immediate empty search that races the correctly queued cleanup command.
    try {
      await waitFor(
        async () =>
          worker.evaluate(async (url) => {
            const downloads = await chrome.downloads.search({});
            return !downloads.some((item) => (item.finalUrl || item.url) === url);
          }, ordinaryUrl),
        16000,
        "native browser download cancelled and history erased",
      );
      await waitFor(
        async () => worker.evaluate(() => interceptor.entries.size === 0),
        8000,
        "browser handoff ownership map cleared",
      );
    } catch (error) {
      const evidence = await worker.evaluate(async (url) => ({
        native: (await chrome.downloads.search({}))
          .filter((item) => (item.finalUrl || item.url) === url)
          .map((item) => ({ id: item.id, state: item.state, paused: item.paused })),
        handoffs: [...interceptor.entries.values()].map((entry) => ({
          downloadId: entry.downloadId,
          stage: entry.stage,
          desktopQueued: entry.desktopQueued,
        })),
      }), ordinaryUrl);
      throw new Error(
        "Native browser entry not safely cancelled and erased after desktop completion: " +
          JSON.stringify(evidence),
        { cause: error },
      );
    }
    const liveMedia=process.env.DOWNBOUND_LIVE_MEDIA_TEST==="1";
    if(liveMedia){
    const publicMediaPage="https://commons.wikimedia.org/wiki/File:Big_Buck_Bunny_-_closing_credits.webm";
    await popup.locator("#url").fill(publicMediaPage);
    await popup.locator("#kind").selectOption("media");
    await popup.locator("#send").click();
    await expect(popup.locator("#message")).toContainText(
      "Media page opened in Downbound",
    );
    await expect(
      page.getByRole("heading", { name: "Media studio", exact: true }),
    ).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("radiogroup")).toBeVisible({ timeout: 30000 });
    await page
      .getByRole("button", { name: "Download video", exact: true })
      .click();
    await waitFor(async () => {
      const item=(await invoke("download:get-all")).find(row=>row.networkPolicy==="commons-public");
      if(item?.status==="failed")throw new Error("Live media transfer failed: "+item.error);
      return item?.status==="completed";
      },90000,
      "browser-origin public original media download",
    );
    const original=(await invoke("download:get-all")).find(item=>item.networkPolicy==="commons-public"&&item.status==="completed");
    if(!original || (await fs.stat(original.filePath)).size!==23016129)throw new Error("Unexpected original media byte count");
    } else {
      const directVideo=media.server.url+"/video.mp4";
      await popup.locator("#url").fill(directVideo);
      await popup.locator("#kind").selectOption("file");
      await popup.locator("#send").click();
      await expect(popup.locator("#message")).toHaveText("Download queued in Downbound.",{timeout:20000});
      await waitFor(async()=>{
        const item=(await invoke("download:get-all")).find(row=>row.url===directVideo);
        if(item?.status==="failed")throw Error(item.error);
        return item?.status==="completed";
      },30000,"browser-origin local video transfer");
      const item=(await invoke("download:get-all")).find(row=>row.url===directVideo);
      if(checksum(await fs.readFile(item.filePath))!==checksum(await fs.readFile(path.join(media.dir,"video.mp4"))))throw Error("Browser video SHA-256 mismatch");
    }
    await page.screenshot({
      path: path.join(root, "installed-extension-download.png"),
    });
    // Match the extension's fixed browser-toolbar viewport, then capture all
    // four views and the collapsed recovery controls in the real Brave build.
    await popup.setViewportSize({ width: 402, height: 620 });
    await popup.screenshot({ path: path.join(root, "chromium-popup.png") });
    for (const view of ["media", "images", "settings"]) {
      await popup.locator(`.view-tabs [data-view="${view}"]`).click();
      await expect(popup.locator(`#view-${view}`)).toBeVisible();
      await popup.screenshot({ path: path.join(root, `brave-popup-${view}.png`) });
      if (view === "settings") {
        await popup.locator(".recovery-config summary").click();
        await popup.locator("#pairing").scrollIntoViewIfNeeded();
        await expect(popup.locator("#pairing")).toBeVisible();
        await popup.screenshot({ path: path.join(root, "brave-popup-settings-advanced.png") });
      }
    }
    // With the app shut down, a script-created ordinary download must return
    // to Brave and finish there instead of being stranded or duplicated.
    await invoke("app:quit");
    await waitFor(() => app.exitCode !== null, 15000, "desktop closed for browser fallback");
    const fallbackUrl = fixture.url + "/file.bin?browser-fallback=1";
    const fallbackEvent = site.waitForEvent("download", { timeout: 30000 });
    await site.evaluate((url) => {
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "browser-fallback.bin";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }, fallbackUrl);
    const fallbackDownload = await fallbackEvent;
    const fallbackPath = path.join(work, "browser-fallback.bin");
    await fallbackDownload.saveAs(fallbackPath);
    const fallbackError = await fallbackDownload.failure();
    if (fallbackError) throw new Error("Brave fallback download failed: " + fallbackError);
    if (checksum(await fs.readFile(fallbackPath)) !== checksum(fixture.state.data))
      throw new Error("Brave fallback download hash mismatch");
    let fallbackEntries = [];
    await waitFor(async () => {
      fallbackEntries = await worker.evaluate(async (url) =>
        (await chrome.downloads.search({})).filter((entry) =>
          (entry.finalUrl || entry.url) === url,
        ).map(({ state }) => state), fallbackUrl);
      return fallbackEntries.includes("complete");
    }, 30000, "native Brave fallback download completed");
    await fs.writeFile(
      path.join(root, "browser-report.json"),
      JSON.stringify(
        {
          passed: true,
          browser:
            browserId === "chromium"
              ? "Playwright Chromium (not Google Chrome)"
              : browserId,
          browserExecutable: browserExecutable || "Playwright bundled Chromium",
          browserVersion: await browser.browser().version(),
          extensionId: CHROMIUM_ID,
          ...(baseline ? { baseline } : {}),
          installation:
            chromeFamily
              ? "Browser DevTools developer installation in a disposable test profile"
              : "Unpacked developer test in a disposable profile",
          headless: !chromeFamily && browserId !== "vivaldi",
          transport:
            "Browser extension → browser-specific credential → authenticated loopback WebSocket → installed Electron → SQLite/download engine (no native-host lookup)",
          liveMedia,
          checks: [
            "Extension loads with stable ID",
            "Provisioned direct WebSocket handshake shown in popup and desktop",
            "Extension automatically reconnects directly after installed desktop restart and completes another handoff",
            "Popup-origin HTTP download hash verified",
"Ordinary browser download intercepted with cookie forwarding, desktop hash verification and native-entry cleanup",
            "Script-created browser download returns to Brave and completes with a verified hash after Downbound exits",
            "Content script detects actual HTML5 media",
            liveMedia ? "Live Commons page analyzes and downloads original video through desktop UI" : "Real local video file handoff verifies exact SHA-256",
          ],
          scope:
            "One real browser binary with a new isolated test profile. Direct bridge only; not proof of permanent/store installation or other browser brands.",
          date: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
    await closeBrowser();
    if (app.exitCode === null) await invoke("app:quit");
    await waitFor(() => app.exitCode !== null, 15000, "app quit");
  } catch (error) {
    await fs.writeFile(
      path.join(root, "browser-report.json"),
      JSON.stringify(
        {
          passed: false,
          browser: browserId,
          date: new Date().toISOString(),
          ...(baseline ? { baseline } : {}),
          ...(failureCategory ? { failureCategory } : {}),
          error: error.stack,
          logs,
        },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    await closeBrowser().catch(() => {});
    if (externalProcess && externalProcess.exitCode === null)
      await exec("taskkill.exe", [
        "/pid",
        String(externalProcess.pid),
        "/T",
        "/F",
      ]).catch(() => {});
    await electron?.close().catch(() => {});
    if (app.exitCode === null)
      await exec("taskkill.exe", ["/pid", String(app.pid), "/T", "/F"]).catch(
        () => {},
      );
    if(process.env.DOWNBOUND_DIRECT_BROWSER_TEST !== "1") await exec(executable, [
      "--unregister-browser-hosts",
      "--test-user-data",
      userData,
      "--quiet",
    ]).catch(() => {});
    for (const cleanup of cleanups.reverse()) await cleanup();
    await fs.rm(work, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
