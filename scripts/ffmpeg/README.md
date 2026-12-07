# Windows FFmpeg release build

Official Windows packages use the FFmpeg 6.1.1 source tarball and the exact x264/x265 commits in [source-lock.json](source-lock.json). The release build is a static UCRT64 build with GPLv3 enabled, libx264 enabled for SDR trimming, and multilib libx265 enabled for 8-, 10-, and 12-bit video, LAME for MP3 encoding, and zlib for PNG previews.

The Windows workflow prepares FFmpeg in a separate dependency job. An exact recipe and installed-toolchain cache hit reuses the verified binaries and version-neutral source archive; a miss builds and smoke-tests them. The manifest is bound to the app version and verified again after transfer to the application job. Cache scope, eviction, or toolchain changes may require a rebuild; a miss never bypasses verification. It retains the exact corresponding source archives, licenses, build recipe, source-lock file, generated toolchain manifest and SHA-256 checksums as release assets.

For an exact source rebuild, use the Downbound source tag for the release, unpack that release's `Downbound-FFmpeg-Corresponding-Source.zip` into `work/ffmpeg-source-bundle`, open the MSYS2 UCRT64 shell at the repository root, and run:

```sh
bash scripts/ffmpeg/build-mingw.sh --offline-bundle work/ffmpeg-source-bundle
```

The source script refuses other MSYS2 environments, verifies the FFmpeg archive hash, pins x264 and x265 by commit, smoke-tests H.264, 10-bit H.265, MP3 and PNG encoding, and rejects executable dependencies on the non-system MinGW runtime DLLs.
