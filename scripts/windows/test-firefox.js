// Real Firefox, its supported TEMPORARY developer add-on API, the installed
// Electron application and provisioned direct bridge. No signature/policy/profile bypass.
const { chromium, expect } = require("@playwright/test");
const { Builder, By } = require("selenium-webdriver");
const firefox = require("selenium-webdriver/firefox");
const { Select } = require("selenium-webdriver/lib/select");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const path = require("node:path");
const { zipSync } = require("fflate");
const { fixtureServer, waitFor, checksum } = require("../../tests/helpers");
const { mediaFixture } = require("../../tests/media-fixture");
const { prepareTestExtension } = require("./prepare-test-extension");
const exec = promisify(execFile);
(async () => {
  const [executable, root, firefoxExe, geckoExe] = process.argv.slice(2);
  await fs.mkdir(root, { recursive: true });
  const work = path.join(
      process.env.RUNNER_TEMP,
      `downbound-firefox-${process.pid}`,
    ),
    userData = path.join(work, "app-data");
  await fs.mkdir(work, { recursive: true });
  const cleanups = [],
    t = {
      after: (fn) => cleanups.push(fn),
      skip: (reason) => {
        throw new Error(reason);
      },
    };
  const imageBytes=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#445566"/></svg>');
  const fixture = await fixtureServer(t, { size: 1024 * 1024,extra(req,res,url){
    if(url.pathname==="/gallery"){res.writeHead(200,{"Content-Type":"text/html"});res.end('<!doctype html><img src="/gallery.svg" alt="Landscape"><img src="/gallery.svg" alt="Duplicate">');return true;}
    if(url.pathname==="/gallery.svg"){res.writeHead(200,{"Content-Type":"image/svg+xml","Content-Length":imageBytes.length});res.end(req.method==="HEAD"?undefined:imageBytes);return true;}
    return false;
  }}),
    media = await mediaFixture(t);
  const app = spawn(
    executable,
    ["--test-user-data", userData, "--remote-debugging-port=9223"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let logs = "",
    electron,
    driver;
  app.stdout.on("data", (chunk) => {
    logs += chunk;
  });
  app.stderr.on("data", (chunk) => {
    logs += chunk;
  });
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
      "Electron debugging",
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
      "installed renderer",
    );
    await page.waitForSelector(".sidebar");
    const invoke = (channel, ...args) =>
      page.evaluate(
        ([ch, args]) => window.downbound.invoke(ch, ...args),
        [channel, args],
      );
    for (const [key, value] of Object.entries({
      firstRunCompleted: true,
      defaultDownloadPath: path.join(work, "downloads"),
    }))
      await invoke("settings:set", { key, value });
    const prepared = await prepareTestExtension(executable,userData,"firefox",invoke),
      entries = {};
    for (const file of await fs.readdir(prepared.path, { recursive: true })) {
      if ((await fs.stat(path.join(prepared.path, file))).isFile())
        entries[file.replaceAll("\\", "/")] = new Uint8Array(
          await fs.readFile(path.join(prepared.path, file)),
        );
    }
    const addon = path.join(work, "temporary-addon.zip");
    await fs.writeFile(addon, zipSync(entries));
    driver = await new Builder()
      .forBrowser("firefox")
      .setFirefoxOptions(
        new firefox.Options().setBinary(firefoxExe).addArguments("-headless"),
      )
      // Firefox 138+ refuses privileged WebDriver context through browser
      // capabilities. Geckodriver's explicit test-process flag is the supported
      // opt-in and applies only to this disposable automation session.
      .setFirefoxService(
        new firefox.ServiceBuilder(geckoExe).addArguments(
          "--allow-system-access",
        ),
      )
      .build();
    await driver.manage().setTimeouts({ pageLoad: 30000, script: 15000 });
    const addonId = await driver.installAddon(addon, true);
    if (addonId !== "downbound@downbound.app")
      throw new Error(`Wrong Firefox add-on ID ${addonId}`);
    await waitFor(
      async () =>
        (await invoke("browser:status")).websocket.sessions.some(
          (session) =>
            session.browserId === "firefox" &&
            session.transport === "websocket" &&
            session.credential === "provisioned",
        ),
      30000,
      "actual Firefox provisioned direct connection",
    );
    // Modern Firefox requires explicit WebDriver system access to inspect an
    // extension page. This flag applies ONLY to our new automation profile; it
    // does not disable add-on signing or grant a production extension permission.
    // Read the UUID Firefox actually assigned, without modifying prefs/files.
    await driver.setContext(firefox.Context.CHROME);
    const uuid = await driver.executeScript(function (id) {
      const prefs = Components.classes[
        "@mozilla.org/preferences-service;1"
      ].getService(Components.interfaces.nsIPrefBranch);
      return JSON.parse(prefs.getStringPref("extensions.webextensions.uuids"))[
        id
      ];
    }, addonId);
    await driver.setContext(firefox.Context.CONTENT);
    if (!/^[0-9a-f-]{36}$/i.test(uuid))
      throw new Error("Firefox did not assign a valid extension UUID");
    const base = `moz-extension://${uuid}`;
    await driver.get(base + "/popup.html");
    const popupHandle = await driver.getWindowHandle();
    await driver.wait(
      async () =>
        (await driver.findElement(By.id("status")).getText()).includes(
          "Connected · Secure local bridge",
        ),
      25000,
    );
    await driver.findElement(By.id("url")).sendKeys(fixture.url + "/file.bin");
    await driver.findElement(By.id("send")).click();
    await driver.wait(
      async () =>
        (await driver.findElement(By.id("message")).getText()) ===
        "Download queued in Downbound.",
      15000,
    );
    await waitFor(
      async () =>
        (await invoke("download:get-all")).some(
          (item) =>
            item.url === fixture.url + "/file.bin" &&
            item.status === "completed",
        ),
      20000,
      "Firefox file download",
    );
    const item = (await invoke("download:get-all")).find(
      (item) => item.url === fixture.url + "/file.bin",
    );
    if (
      checksum(await fs.readFile(item.filePath)) !==
      checksum(fixture.state.data)
    )
      throw new Error("Firefox download hash mismatch");
    await driver.switchTo().newWindow("tab");
    await driver.get(media.server.url + "/watch.html");
    await driver.findElement(By.css("video"));
    const ordinaryUrl = fixture.url + "/file.bin?ordinary-firefox=1";
    await driver.executeScript(function (url) {
      document.cookie = "downbound_e2e=firefox-cookie; SameSite=Lax";
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "ordinary-firefox.bin";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }, ordinaryUrl);
    await driver.switchTo().window(popupHandle);
    await waitFor(
      () =>
        driver.executeAsyncScript(function (url, done) {
          (async () => {
            const tabs = (await browser.tabs.query({})).filter(
              (tab) => tab.url === url,
            );
            for (const tab of tabs) {
              const result = await browser.runtime.sendMessage({
                type: "detected",
                tabId: tab.id,
              });
              if (result.items.some((item) => item.url.includes("/video.mp4")))
                return true;
            }
            return false;
          })().then(done, () => done(false));
        }, media.server.url + "/watch.html"),
      15000,
      "Firefox content-script media detection",
    );
    await waitFor(
      async () =>
        (await invoke("download:get-all")).some(
          (item) => item.url === ordinaryUrl && item.status === "completed",
        ),
      30000,
      "ordinary Firefox download interception",
    );
    const ordinary = (await invoke("download:get-all")).find(
      (item) => item.url === ordinaryUrl,
    );
    if (!ordinary.browserTransferId || ordinary.browserSource !== "firefox")
      throw new Error("Firefox ordinary download lacks handoff identity");
    if (
      checksum(await fs.readFile(ordinary.filePath)) !==
      checksum(fixture.state.data)
    )
      throw new Error("Firefox intercepted download hash mismatch");
    const desktopProbe = fixture.state.requests.find(
      (request) =>
        request.url.includes("ordinary-firefox=1") &&
        request.range === "bytes=0-0",
    );
    if (!desktopProbe?.cookie?.includes("downbound_e2e=firefox-cookie"))
      throw new Error("Firefox handoff did not forward the browser cookie");
    // The desktop completing the file and Firefox acknowledging its
    // cancel+erase operation happen asynchronously. Verify eventual cleanup
    // against the *real browser history* rather than racing a single query.
    // Query failures do not count as successful cleanup.
    await waitFor(
      async () =>
        driver.executeAsyncScript(function (url, done) {
          browser.downloads.search({}).then(
            (downloads) =>
              done(!downloads.some(
                (item) => (item.finalUrl || item.url) === url,
              )),
            () => done(false),
          );
        }, ordinaryUrl),
      16000,
      "Firefox native entry was not cancelled and erased after handoff",
    );
    const directVideo=media.server.url+"/video.mp4";
    const urlInput = await driver.findElement(By.id("url"));
    await urlInput.clear();
    await urlInput.sendKeys(directVideo);
    await new Select(await driver.findElement(By.id("kind"))).selectByValue("file");
    await driver.findElement(By.id("send")).click();
    await waitFor(async()=>{
      const item=(await invoke("download:get-all")).find(row=>row.url===directVideo);
      if(item?.status==="failed")throw Error(item.error);
      return item?.status==="completed";
    },30000,"Firefox local video file transfer");
    const video=(await invoke("download:get-all")).find(row=>row.url===directVideo);
    if(checksum(await fs.readFile(video.filePath))!==checksum(await fs.readFile(path.join(media.dir,"video.mp4"))))throw Error("Firefox video SHA-256 mismatch");
    await fs.writeFile(
      path.join(root, "firefox-popup.png"),
      Buffer.from(await driver.takeScreenshot(), "base64"),
    );
    await page.screenshot({
      path: path.join(root, "installed-firefox-download.png"),
    });
    // Exercise the actual image collection content script and gallery on Firefox.
    await driver.switchTo().newWindow("tab");
    await driver.get(fixture.url+"/gallery");
    await driver.wait(()=>driver.executeScript(()=>[...document.images].every(i=>i.complete&&i.naturalWidth>0)),15000);
    await driver.switchTo().window(popupHandle);
    const galleryUrl=fixture.url+"/gallery";
    const scan=await driver.executeAsyncScript(function(url,done){
      (async()=>{
        const tab=(await browser.tabs.query({})).find(t=>t.url===url);
        if(!tab)throw Error("Gallery tab not found");
        const data=await browser.tabs.sendMessage(tab.id,{type:"downbound:collect-images"},{frameId:0});
        if(data?.items?.length!==1)throw Error("Firefox did not deduplicate the image");
        await browser.tabs.update(tab.id,{active:true});
        document.querySelector('[data-view="images"]').click();
        return {tabId:tab.id,item:data.items[0]};
      })().then(done,e=>done({error:e.message}));
    },galleryUrl);
    if(scan.error||scan.item?.width!==1200||scan.item?.height!==800)throw Error(scan.error||"Wrong Firefox image dimensions");
    await driver.wait(async()=>await driver.findElements(By.css(".image-tile")).then(items=>items.length===1),15000);
    await new Select(await driver.findElement(By.id("image-orientation"))).selectByValue("portrait");
    await driver.wait(async()=>await driver.findElements(By.css(".image-tile")).then(items=>items.length===0),10000);
    await new Select(await driver.findElement(By.id("image-orientation"))).selectByValue("landscape");
    await driver.findElement(By.id("select-images")).click();
    await driver.findElement(By.id("save-images")).click();
    await driver.wait(async()=>(await driver.findElement(By.id("image-note")).getText()).includes("1 queued"),30000);
    const imageUrl=fixture.url+"/gallery.svg";
    await waitFor(async()=>{const row=(await invoke("download:get-all")).find(x=>x.url===imageUrl);if(row?.status==="failed")throw Error(row.error);return row?.status==="completed";},30000,"Firefox actual gallery download");
    const image=(await invoke("download:get-all")).find(x=>x.url===imageUrl);
    if(checksum(await fs.readFile(image.filePath))!==checksum(imageBytes))throw Error("Firefox image SHA-256 mismatch");
    await fs.writeFile(path.join(root,"firefox-image-gallery.png"),Buffer.from(await driver.takeScreenshot(),"base64"));
    const capabilities = await driver.getCapabilities();
    await fs.writeFile(
      path.join(root, "browser-report.json"),
      JSON.stringify(
        {
          passed: true,
          browser: "Mozilla Firefox",
          browserVersion: capabilities.get("browserVersion"),
          temporary: true,
          transport:
            "Firefox extension → browser-specific credential → authenticated loopback WebSocket → installed Electron → SQLite/download engine",
          checks: [
            "Actual Firefox supported temporary add-on install",
            "Verified provisioned direct WebSocket handshake in popup and desktop",
            "Popup-origin HTTP download SHA-256 verified",
            "Ordinary Firefox download intercepted with cookie forwarding, desktop hash verification and native-entry cleanup",
            "Actual content-script media detection",
            "Actual local video-file handoff and SHA-256 verification",
            "Actual Firefox image collection, orientation filter, gallery selection and SHA-256 download",
          ],
          limitations: [
            "Temporary development installation, not a signed permanent XPI.",
            "Fresh test profile, not a personal browser profile or a store update/restart certification.",
          ],
          date: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
    await driver.quit();
    driver = null;
    await invoke("app:quit");
    await waitFor(() => app.exitCode !== null, 15000, "desktop quit");
  } catch (error) {
    await fs.writeFile(
      path.join(root, "browser-report.json"),
      JSON.stringify(
        { passed: false, browser: "Mozilla Firefox", error: error.stack, logs },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    await driver?.quit().catch(() => {});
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
