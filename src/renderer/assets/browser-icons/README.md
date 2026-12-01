# Bundled browser marks

`chromium.png` is the Chromium project product icon, included locally for the browser connection popover:

- Source: https://github.com/chromium/chromium/blob/main/chrome/app/theme/chromium/product_logo_64.png

The other browser marks are bundled as tree-shaken inline SVGs from the existing `react-icons` dependency. No browser icon is fetched at runtime.

Helium: Simple Icons `SiHeliumbrowser` (existing dependency). Comet: monochrome symbol extracted from the official Comet wordmark at https://www.perplexity.ai/comet on 2026-12-01, used for browser identification. The brand marks belong to their respective owners. Both views share `components/BrowserBrandIcons.jsx`.
