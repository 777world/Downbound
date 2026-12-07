# Website compatibility

**Downbound does not promise universal website compatibility.**

A site can still refuse a direct transfer for reasons this application cannot
address: a human challenge, a client fingerprint check, a signed link that
expires before a resume, or a download that only exists as a POST response. The
supported response to those is to finish the transfer through the browser, not
to imitate a browser in ways the site has explicitly rejected.

Every row below cites a test or a measurement that can be repeated on this
machine. A row without evidence does not belong in this table.

## Results

| Scenario | Transport | Result | How measured | Date |
| --- | --- | --- | --- | --- |
| Direct download with no caller identity | Node `http`/`https` | Sends a desktop Chromium user-agent and an interface-derived `Accept-Language` instead of the application identity | `src/main/engine/http.test.js`, `src/main/engine/request-identity.test.js` | 2026-12-06 |
| Wikimedia Commons provider download | Node `https` | Keeps the identifiable application user-agent; the provider flow never receives the browser identity | `src/main/engine/public-transfer-policy.test.js` | 2026-12-06 |
| Browser hand-off that redirects to another host | Node `http`/`https` | Each hop receives only the cookies its own domain, path and scheme allow; with a jar, the legacy single `Cookie` header is not sent | `src/main/engine/http.test.js`, `src/main/engine/cookie-jar.test.js`, `tests/interceptor.test.js` | 2026-12-06 |
| HTTPS with a certificate the device does not trust | Node `https` | Refused with `CERTIFICATE_ERROR`, naming the certificate problem; no bytes are published | `src/main/engine/http.test.js`, `src/main/engine/tls-certificates.test.js` | 2026-12-06 |

## Baseline test suite

This is the reference measurement for judging whether a change made the suite
worse. Rerun the same command on the same kind of machine before comparing.

| Item | Value |
| --- | --- |
| Date | 2026-12-06 |
| Operating system | Windows (win32 x64) |
| Node.js / npm | v24.20.0 / 11.19.0 |
| Electron | 45.2.1 (Node 24.22.1, Chromium 156.0.8078.75) |
| Command | `npm test` (`node --test --test-concurrency=1`) |
| Tests | 985 |
| Passed | 985 |
| Failed | 0 |
| Skipped | 0 |
| Duration | 216 s |

Environment preparation followed `docs/INSTALL_WINDOWS.md`: `npm ci`, then the
post-install steps npm 11 no longer runs implicitly
(`node node_modules/electron/install.js`, `npm rebuild better-sqlite3`), then
`npm run build-extension`, `npm run prepare:tools`, `npm run download-ytdlp`,
`npx playwright install chromium` and `npm run build:network-guard`.
`npm run audit:locales -- --strict` and `npm run build:network-guard` both pass.

Limitations of this record: one machine, one run. It is not evidence about any
individual website, transfer speed, or a Windows certificate store modified by a
third-party TLS inspector.

## Windows certificate store (manual check)

The certificate bundle is assembled from the runtime's roots plus the ones
installed on the device, and that assembly is unit-tested. Whether a specific
antivirus product's root is readable is a property of the machine, so it stays a
manual check:

1. Install the TLS-inspecting product (or add a test root to *Trusted Root
   Certification Authorities* with `certutil -addstore Root <file>.cer`).
2. Keep **Settings → Downloads → Trust certificates from the Windows store** on
   and download an HTTPS file. The transfer should complete.
3. Turn the setting off and retry. The download should fail with a
   `CERTIFICATE_ERROR` that names the certificate problem.
4. Remove the test root with `certutil -delstore Root <thumbprint>`.
