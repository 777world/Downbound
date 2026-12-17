# Windows FFmpeg release build

Official Windows packages use the FFmpeg 6.1.1 source tarball and the exact x264/x265 commits in [source-lock.json](source-lock.json). The release build is a static UCRT64 build with GPLv3 enabled, libx264 enabled for SDR trimming, and multilib libx265 enabled for 8-, 10-, and 12-bit video, LAME for MP3 encoding, zlib for PNG previews, and dav1d for CPU-based AV1 decoding.

The Windows workflow prepares FFmpeg in a separate dependency job. An exact recipe and installed-toolchain cache hit reuses the verified binaries and version-neutral source archive; a miss builds and smoke-tests them. The manifest is bound to the app version and verified again after transfer to the application job. Cache scope, eviction, or toolchain changes may require a rebuild; a miss never bypasses verification. It retains the exact corresponding source archives, licenses, build recipe, source-lock file, generated toolchain manifest and SHA-256 checksums as release assets.

For an exact source rebuild, use the Downbound source tag for the release, unpack that release's `Downbound-FFmpeg-Corresponding-Source.zip` into `work/ffmpeg-source-bundle`, open the MSYS2 UCRT64 shell at the repository root, and run:

```sh
bash scripts/ffmpeg/build-mingw.sh --offline-bundle work/ffmpeg-source-bundle
```

The source build explicitly enables Windows SChannel for HTTPS/TLS input. Before replacing the working binaries, the build verifies the required input protocols in the new executable. A configuration flag alone does not establish live-stream compatibility; the rebuilt binaries still require actual HTTPS and media regression tests.

The source script refuses other MSYS2 environments, verifies the FFmpeg archive hash, pins x264 and x265 by commit, smoke-tests H.264, 10-bit H.265, MP3 and PNG encoding, decodes an AV1 fixture and verifies an AV1/AAC merge, and rejects executable dependencies on the non-system MinGW runtime DLLs.

The synthetic AV1 fixture contains only a one-second test pattern, generated with FFmpeg (libaom-av1):

    ffmpeg -v error -f lavfi -i testsrc2=size=64x48:rate=5 -t 1 -c:v libaom-av1 -cpu-used 8 -crf 40 -an -threads 1 -movflags +faststart av1-smoke.mp4

The release smoke test must decode frames using the default decoder (as the application does), not merely list AV1 in codec capabilities. It also stream-copies the AV1 video with separately generated AAC audio and validates both decoded tracks.
