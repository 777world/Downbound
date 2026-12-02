# Downbound — Product website

The official static showcase for Downbound. Built with plain HTML, CSS and JavaScript; no framework, build pipeline, analytics, tracking scripts or external font requests.

## Local preview

From this folder:

```powershell
py -m http.server 4173 --bind 127.0.0.1
```

Open http://127.0.0.1:4173.

## GitHub Pages

This site is designed to be served directly from the `gh-pages` branch of the public `777world/Downbound` repository.

- Pages source: `gh-pages` branch, `/` (root)
- Build command: none
- GitHub Actions: not required for deployment
- Cloudflare: not used
- Paid hosting, Workers, R2 or add-ons: not used
- Custom domain: optional; no domain purchase is required

The expected free address is https://777world.github.io/Downbound/.

## Evidence policy

- Screenshots and the animated demonstration are captured from the real Downbound application and browser extension.
- Benchmarks are shown with their test scope and limitations.
- The 1 GiB comparison is a source-engine loopback test against the MDM command-line client, not the graphical MDM app or a packaged Downbound release.
- The public-media timings are individual historical transfers with different file sizes, not a comparative platform ranking.
- No unverified compatibility, speed, user-count, award or release claims are made.
- Official installer and portable availability are determined by the GitHub Releases page.

## Project

- Application source: https://github.com/777world/Downbound
- License: GPL-3.0-only
- Brand policy: [TRADEMARKS.md](TRADEMARKS.md)

Benchmark data includes the December 1 fresh-process source-engine HTTP, single-stream and public HTTPS matrices, alongside the historical candidate datasets. The complete methodology and earlier-source baseline runs are in the main branch.
