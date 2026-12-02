# Frequently asked questions

## Where can I install Downbound?

Download the official installer or portable launcher from the [latest GitHub release](https://github.com/777world/Downbound/releases/latest). Verify the matching SHA-256 checksum before execution. See the [Windows installation guide](INSTALL_WINDOWS.md) for setup and source builds. The Windows packages are unsigned, so SmartScreen may warn.

## Which systems are supported?

The current desktop target is Windows 10/11 x64. No Linux or macOS release is promised.

## Does every media website work?

No. Website changes, media availability, browser sessions and authorization affect transfers. Downbound does not bypass DRM. See the [product gallery](SHOWCASE.md).

## Can I resume a transfer?

HTTP resume depends on server range support and matching representations. Media continuation depends on the provider and format. Torrents recheck retained pieces.

## What about browser cookies?

Cookie forwarding is configurable per site and enabled by default for matching HTTP(S) hosts. Authorized session headers may be retained locally in an encrypted vault for up to 12 hours for unfinished ordinary transfers. Read the [privacy policy](../PRIVACY.md).

## What do the measurements mean?

Historical controlled HTTP comparisons and individual social or local fixture transfers are not universal internet-speed guarantees. See [methodology](PERFORMANCE_BENCHMARKS.md).

## What happens during uninstall?

The documented default preserves download history and downloaded files. Remove browser add-ons through their browser interface. See [installation](INSTALL_WINDOWS.md).

## How do I report a bug?

Use [Issues](https://github.com/777world/Downbound/issues) for ordinary defects. Follow the [security policy](../SECURITY.md) for vulnerabilities.
