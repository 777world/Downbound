# Media compatibility maintenance

## Scope

Downbound separates browser capture providers from the transfer engines. A TikTok, Facebook or Instagram change can require a capture-code or extension fix without breaking file transfers or torrents. The browser captures must continue to prove that the media belongs to the selected post. No fallback may silently download another post.

Windows x64 builds starting with the released 1.0.1 maintenance build can independently check for a maintainer-approved yt-dlp update under Settings → Media / Tools, and install it explicitly. The pinned bundled manifest is the fallback. A failed network check never prevents downloads. The catalog carries only a version, byte length, SHA-256 and validity dates, signed with Ed25519. The executable URL is constructed from the fixed official yt-dlp GitHub repository. No catalog may supply arbitrary code URLs, shell commands or provider permissions.

The existing TUF provider staging component remains disabled for remote activation. TikTok/Facebook/Instagram JavaScript changes still require a tested application or extension release. Independent browser rule packs and a constrained WASM runtime are future work, not a feature of this release.

## Maintainer operations

1. Inspect the official stable yt-dlp release and digest. Review upstream changes and licensing. Download the Windows x64 executable to a separate evidence directory. Verify its SHA-256 against the official release and validate --ignore-config --version.
2. Run the real media integration fixtures, browser attribution tests and update security tests with the candidate. Keep the bundled baseline unchanged. Do not approve a broken candidate.
3. On the authorized Windows signing workstation, run:

       node scripts/media/sign-catalog.js sign VERSION REVIEWED_BINARY APPROVED_SHA256 OUTPUT_JSON

   The signer requires the previously reviewed digest and checks the binary's version. The private Ed25519 key is encrypted with Windows DPAPI (CurrentUser), outside the repository under LocalAppData/Downbound-ReleaseKeys. The public key is pinned in src/shared/media-catalog-key.json. Never print, commit, upload or place the private key in hosted CI. Protect access to the Windows account; DPAPI is not an offline hardware signer. Losing the key requires a new application release with a new trust anchor. Keep a separately secured recovery plan.

4. Review the signed envelope and publish it as media-updates/windows-x64.json on gh-pages using the authorized repository connection. Do not overwrite the released EXEs or tag. Catalog offers expire after at most 90 days. Refresh an approved catalog before expiry; expired offers cannot be installed, but already installed signed versions can operate offline.
5. Verify the published catalog with the pinned key and test download/activation in an isolated profile. Keep the previous version intact; only forward updates can be selected remotely. Failed installation never replaces the old executable. On restart, invalid cached binaries are rejected and the highest valid cached version (or bundled baseline) is used. Up to 32 immutable version directories are retained; prune old versions only with Downbound and its media processes closed, keeping the current and last known-good versions. Corrupt version directories are quarantined during repair. A user-account compromise is outside the protection provided by this catalog. An intentionally signed bad release requires a newer corrected release; automatic semantic rollback is not implemented.

The daily GitHub workflow runs deterministic social capture tests and reports the approved catalog, its UTC expiration date and remaining days, and the official upstream stable version. A warning is emitted when renewal is due within 14 days. If the catalog cannot be verified, the report distinguishes the bundled baseline from an approved catalog. Network diagnostics are separate from fixture results. It does not log private URLs, sign releases or auto-publish. Live authenticated social playback must be tested separately with authorized media.

## Recovery and compatibility

No change is made to installed user data or the existing public release by building this maintenance branch. New application binaries must pass the full Windows installer/portable lifecycle, source checks and release verification before distribution. The initial public 1.0.0 release does not know about this new channel. A compatible application update must be installed first.
