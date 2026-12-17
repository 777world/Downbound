#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
LOCK_FILE="$SCRIPT_DIR/source-lock.json"
WORK="$ROOT/work/ffmpeg-source-build"
BIN="$ROOT/bin"
cd "$ROOT"
PACKAGE_VERSION="$(node -p "require('./package.json').version")"
SOURCE_ZIP_NAME="Downbound-FFmpeg-Corresponding-Source.zip"
SOURCE_RELEASE_URL="https://github.com/777world/Downbound/releases/download/v${PACKAGE_VERSION}/${SOURCE_ZIP_NAME}"

if [[ "${MSYSTEM:-}" != "UCRT64" ]]; then
  printf 'Run this build from the MSYS2 UCRT64 shell. Current MSYSTEM=%s\n' "${MSYSTEM:-unset}" >&2
  exit 2
fi

for tool in node git cmake meson ninja make gcc g++ nasm pkg-config tar zip sha256sum objdump strip curl nproc realpath pacman cygpath; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'Required build tool is missing: %s\n' "$tool" >&2; exit 2; }
done

mapfile -t LOCK_VALUES < <(node - "$LOCK_FILE" <<'NODE'
"use strict";
const fs = require("node:fs");
const lock = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const values = [
  lock.ffmpeg.version,
  lock.ffmpeg.url,
  lock.ffmpeg.sha256,
  lock.x264.repository,
  lock.x264.commit,
  lock.x264.archiveSha256,
  lock.x265.repository,
  lock.x265.commit,
  lock.x265.version,
  lock.x265.archiveSha256,
  lock.lame.version, lock.lame.url, lock.lame.sha256,
  lock.zlib.version, lock.zlib.url, lock.zlib.sha256,
  lock.dav1d.version, lock.dav1d.url, lock.dav1d.sha256,
  ...lock.ffmpeg.configure,
];
if (values.some((value) => typeof value !== "string" || value.length === 0)) {
  throw new Error("The FFmpeg source lock has an invalid value.");
}
for (const value of values) process.stdout.write(`${value}\n`);
NODE
)

if (( ${#LOCK_VALUES[@]} < 20 )); then
  printf 'The FFmpeg source lock is incomplete.\n' >&2
  exit 2
fi

FFMPEG_VERSION="${LOCK_VALUES[0]}"
FFMPEG_URL="${LOCK_VALUES[1]}"
FFMPEG_SHA256="${LOCK_VALUES[2]}"
X264_REPOSITORY="${LOCK_VALUES[3]}"
X264_COMMIT="${LOCK_VALUES[4]}"
X264_ARCHIVE_SHA256="${LOCK_VALUES[5]}"
X265_REPOSITORY="${LOCK_VALUES[6]}"
X265_COMMIT="${LOCK_VALUES[7]}"
X265_VERSION="${LOCK_VALUES[8]}"
X265_ARCHIVE_SHA256="${LOCK_VALUES[9]}"
LAME_VERSION="${LOCK_VALUES[10]}"
LAME_URL="${LOCK_VALUES[11]}"
LAME_SHA256="${LOCK_VALUES[12]}"
ZLIB_VERSION="${LOCK_VALUES[13]}"
ZLIB_URL="${LOCK_VALUES[14]}"
ZLIB_SHA256="${LOCK_VALUES[15]}"
DAV1D_VERSION="${LOCK_VALUES[16]}"
DAV1D_URL="${LOCK_VALUES[17]}"
DAV1D_SHA256="${LOCK_VALUES[18]}"
CONFIGURE_ARGS=("${LOCK_VALUES[@]:19}")

case "$WORK" in
  "$ROOT/work/ffmpeg-source-build") ;;
  *) printf 'Refusing unexpected FFmpeg build directory: %s\n' "$WORK" >&2; exit 2 ;;
esac
if [[ -L "$ROOT/work" || -L "$WORK" ]]; then
  printf 'Refusing to build through a symbolic link in the work directory.\n' >&2
  exit 2
fi
mkdir -p "$ROOT/work"
if [[ "$(realpath -m "$WORK")" != "$ROOT/work/ffmpeg-source-build" ]]; then
  printf 'Refusing unexpected resolved FFmpeg build path.\n' >&2
  exit 2
fi
rm -rf -- "$WORK"
mkdir -p "$WORK/downloads" "$WORK/sources" "$WORK/prefix" "$WORK/output" "$BIN"
PREFIX="$WORK/prefix"
SOURCE_ROOT="$WORK/sources"
OFFLINE_BUNDLE=""

if [[ "${1:-}" == "--offline-bundle" ]]; then
  if [[ $# -ne 2 || ! -d "$2" ]]; then
    printf 'Usage: %s [--offline-bundle <source-bundle-directory>]\n' "$0" >&2
    exit 2
  fi
  OFFLINE_BUNDLE="$(cd -- "$2" && pwd)"
elif [[ $# -ne 0 ]]; then
  printf 'Usage: %s [--offline-bundle <source-bundle-directory>]\n' "$0" >&2
  exit 2
fi

if [[ -n "$OFFLINE_BUNDLE" ]]; then
  cp "$OFFLINE_BUNDLE/ffmpeg/ffmpeg-${FFMPEG_VERSION}.tar.xz" "$WORK/downloads/"
  cp "$OFFLINE_BUNDLE/x264/x264-${X264_COMMIT}.tar" "$WORK/downloads/"
  cp "$OFFLINE_BUNDLE/x265/x265-${X265_COMMIT}.tar" "$WORK/downloads/"
else
  curl --fail --location --retry 5 --retry-delay 2 --connect-timeout 30 --max-time 600 \
    "$FFMPEG_URL" --output "$WORK/downloads/ffmpeg-${FFMPEG_VERSION}.tar.xz"
  for source in x264 x265; do
    if [[ "$source" == x264 ]]; then repository="$X264_REPOSITORY"; commit="$X264_COMMIT"; expected_source_hash="$X264_ARCHIVE_SHA256"; else repository="$X265_REPOSITORY"; commit="$X265_COMMIT"; expected_source_hash="$X265_ARCHIVE_SHA256"; fi
    clone="$WORK/${source}-git"
    git clone --filter=blob:none --no-checkout "$repository" "$clone"
    git -C "$clone" fetch --depth 1 origin "$commit"
    actual_commit="$(git -C "$clone" rev-parse FETCH_HEAD)"
    [[ "$actual_commit" == "$commit" ]] || { printf '%s source commit mismatch.\n' "$source" >&2; exit 1; }
    git -C "$clone" -c core.autocrlf=false archive --format=tar --prefix="${source}-${commit}/" "$commit" > "$WORK/downloads/${source}-${commit}.tar"
    actual_source_hash="$(sha256sum "$WORK/downloads/${source}-${commit}.tar" | cut -d' ' -f1)"
    [[ "$actual_source_hash" == "$expected_source_hash" ]] || { printf '%s source archive checksum mismatch: %s\n' "$source" "$actual_source_hash" >&2; exit 1; }
  done
fi

# Fetch and verify every additional statically linked source before building.
for dependency in lame zlib; do
  if [[ "$dependency" == lame ]]; then
    version="$LAME_VERSION"; url="$LAME_URL"; expected="$LAME_SHA256"
  else
    version="$ZLIB_VERSION"; url="$ZLIB_URL"; expected="$ZLIB_SHA256"
  fi
  name="$dependency-$version.tar.gz"
  if [[ -n "$OFFLINE_BUNDLE" ]]; then
    cp "$OFFLINE_BUNDLE/$dependency/$name" "$WORK/downloads/$name"
  else
    curl --fail --location --retry 5 --retry-delay 2 --connect-timeout 30 --max-time 600 \
      "$url" --output "$WORK/downloads/$name"
  fi
  actual="$(sha256sum "$WORK/downloads/$name" | cut -d' ' -f1)"
  [[ "$actual" == "$expected" ]] || { printf '%s source checksum mismatch: %s\n' "$dependency" "$actual" >&2; exit 1; }
  tar -xzf "$WORK/downloads/$name" -C "$SOURCE_ROOT"
done

# Fetch the pinned software AV1 decoder for both online and offline rebuilds.
DAV1D_ARCHIVE="dav1d-$DAV1D_VERSION.tar.xz"
if [[ -n "$OFFLINE_BUNDLE" ]]; then
  cp "$OFFLINE_BUNDLE/dav1d/$DAV1D_ARCHIVE" "$WORK/downloads/"
else
  curl --fail --location --retry 5 --retry-delay 2 --connect-timeout 30 --max-time 600 "$DAV1D_URL" --output "$WORK/downloads/$DAV1D_ARCHIVE"
fi
[[ "$(sha256sum "$WORK/downloads/$DAV1D_ARCHIVE" | cut -d' ' -f1)" == "$DAV1D_SHA256" ]] || { printf 'dav1d source checksum mismatch.\n' >&2; exit 1; }
tar -xJf "$WORK/downloads/$DAV1D_ARCHIVE" -C "$SOURCE_ROOT"
DAV1D_SOURCE="$SOURCE_ROOT/dav1d-$DAV1D_VERSION"

actual_ffmpeg_sha256="$(sha256sum "$WORK/downloads/ffmpeg-${FFMPEG_VERSION}.tar.xz" | cut -d' ' -f1)"
[[ "$actual_ffmpeg_sha256" == "$FFMPEG_SHA256" ]] || { printf 'FFmpeg source checksum mismatch: %s\n' "$actual_ffmpeg_sha256" >&2; exit 1; }
actual_x264_sha256="$(sha256sum "$WORK/downloads/x264-${X264_COMMIT}.tar" | cut -d' ' -f1)"
actual_x265_sha256="$(sha256sum "$WORK/downloads/x265-${X265_COMMIT}.tar" | cut -d' ' -f1)"
[[ "$actual_x264_sha256" == "$X264_ARCHIVE_SHA256" ]] || { printf 'x264 source archive checksum mismatch: %s\n' "$actual_x264_sha256" >&2; exit 1; }
[[ "$actual_x265_sha256" == "$X265_ARCHIVE_SHA256" ]] || { printf 'x265 source archive checksum mismatch: %s\n' "$actual_x265_sha256" >&2; exit 1; }
tar -xJf "$WORK/downloads/ffmpeg-${FFMPEG_VERSION}.tar.xz" -C "$SOURCE_ROOT"
tar -xf "$WORK/downloads/x264-${X264_COMMIT}.tar" -C "$SOURCE_ROOT"
tar -xf "$WORK/downloads/x265-${X265_COMMIT}.tar" -C "$SOURCE_ROOT"
FFMPEG_SOURCE="$SOURCE_ROOT/ffmpeg-${FFMPEG_VERSION}"
X264_SOURCE="$SOURCE_ROOT/x264-${X264_COMMIT}"
X265_SOURCE="$SOURCE_ROOT/x265-${X265_COMMIT}"
[[ -f "$FFMPEG_SOURCE/configure" && -f "$X264_SOURCE/configure" && -f "$X265_SOURCE/build/msys/multilib.sh" ]] || { printf 'Pinned source archive is incomplete.\n' >&2; exit 1; }

export CFLAGS="-O2 -pipe"
export CXXFLAGS="-O2 -pipe"
export PKG_CONFIG_PATH="$(cygpath -m "$PREFIX/lib/pkgconfig")"
export PKG_CONFIG_LIBDIR="$(cygpath -m "$PREFIX/lib/pkgconfig")"
export PKG_CONFIG_SYSROOT_DIR=""

# Static libraries for the actual application's MP3 and PNG workloads.
mkdir -p "$PREFIX/lib" "$PREFIX/include"
LAME_SOURCE="$SOURCE_ROOT/lame-$LAME_VERSION"
ZLIB_SOURCE="$SOURCE_ROOT/zlib-$ZLIB_VERSION"
pushd "$ZLIB_SOURCE" >/dev/null
make -f win32/Makefile.gcc -j"$(nproc)" libz.a
cp libz.a "$PREFIX/lib/"
cp zlib.h zconf.h "$PREFIX/include/"
popd >/dev/null
pushd "$LAME_SOURCE" >/dev/null
CFLAGS="-O2 -pipe -std=gnu11" ./configure --prefix="$PREFIX" --enable-static --disable-shared --disable-frontend --disable-decoder --disable-dependency-tracking
make -j"$(nproc)"
make install
popd >/dev/null
[[ -s "$PREFIX/lib/libz.a" && -s "$PREFIX/lib/libmp3lame.a" ]] || { printf 'Static MP3 or PNG dependency missing.\n' >&2; exit 1; }

# Build the software AV1 decoder statically; retain both bit depths and SIMD.
CC=gcc CXX=g++ meson setup "$WORK/dav1d-build" "$DAV1D_SOURCE" --prefix "$(cygpath -m "$PREFIX")" --libdir lib --buildtype release --default-library static -Denable_tools=false -Denable_tests=false
meson compile -C "$WORK/dav1d-build"
meson install -C "$WORK/dav1d-build"
[[ -s "$PREFIX/lib/libdav1d.a" ]] && pkg-config --exists dav1d || { printf 'Static dav1d dependency missing.\n' >&2; exit 1; }

pushd "$X264_SOURCE" >/dev/null
./configure --prefix="$PREFIX" --enable-static --disable-shared --disable-cli --enable-pic --bit-depth=all
make -j"$(nproc)"
make install
popd >/dev/null

cat > "$X265_SOURCE/x265Version.txt" <<EOF
git_releasetag: ${X265_VERSION}
git_releasetagdistance: 0
git_repositorychangeset: ${X265_COMMIT}
EOF
pushd "$X265_SOURCE/build/msys" >/dev/null
node - "$X265_SOURCE/source/CMakeLists.txt" <<'NODE'
const fs = require("node:fs");
const file = process.argv[2];
let source = fs.readFileSync(file, "utf8");
for (const policy of ["CMP0025", "CMP0054"]) {
  const before = `cmake_policy(SET ${policy} OLD)`;
  if (!source.includes(before)) throw new Error(`Pinned x265 policy is missing: ${policy}`);
  source = source.replace(before, `cmake_policy(SET ${policy} NEW)`);
}
fs.writeFileSync(file, source);
NODE
makeflags="-j$(nproc)"
CMAKE_POLICY_VERSION_MINIMUM=3.5 MAKEFLAGS="$makeflags" sh -e ./multilib.sh
popd >/dev/null
X265_BUILD="$X265_SOURCE/build/msys/8bit"
mkdir -p "$PREFIX/include" "$PREFIX/lib/pkgconfig"
cp "$X265_SOURCE/source/x265.h" "$X265_BUILD/x265_config.h" "$PREFIX/include/"
cp "$X265_BUILD/libx265.a" "$PREFIX/lib/"
cat > "$PREFIX/lib/pkgconfig/x265.pc" <<EOF
prefix=${PREFIX}
exec_prefix=\${prefix}
libdir=\${exec_prefix}/lib
includedir=\${prefix}/include

Name: x265
Description: H.265/HEVC video encoder
Version: ${X265_VERSION}
Libs: -L\${libdir} -lx265
Libs.private: -lstdc++ -lm -lwinpthread
Cflags: -I\${includedir}
EOF

pkg-config --exists x264 || { printf 'The pinned x264 package was not installed correctly.\n' >&2; exit 1; }
pkg-config --exists x265 || { printf 'The pinned x265 package was not installed correctly.\n' >&2; exit 1; }

pushd "$FFMPEG_SOURCE" >/dev/null
./configure \
  --prefix="$PREFIX" \
  --arch=x86_64 \
  --target-os=mingw32 \
  --cc=gcc --cxx=g++ --ar=ar --nm=nm --ranlib=ranlib --strip=strip \
  --pkg-config=pkg-config \
  --pkg-config-flags=--static \
  --extra-cflags="-I$PREFIX/include -std=gnu11" \
  --extra-ldflags="-L$PREFIX/lib -static -static-libgcc -static-libstdc++" \
  "${CONFIGURE_ARGS[@]}" || { tail -n 120 ffbuild/config.log >&2; exit 1; }
make -j"$(nproc)" -r
make install
popd >/dev/null

FFMPEG_EXE="$PREFIX/bin/ffmpeg.exe"
FFPROBE_EXE="$PREFIX/bin/ffprobe.exe"
[[ -s "$FFMPEG_EXE" && -s "$FFPROBE_EXE" ]] || { printf 'FFmpeg source build did not produce both Windows executables.\n' >&2; exit 1; }
"$FFMPEG_EXE" -hide_banner -version | grep -F "ffmpeg version ${FFMPEG_VERSION}" >/dev/null
"$FFMPEG_EXE" -hide_banner -version | grep -F -- '--enable-libx264' >/dev/null
"$FFMPEG_EXE" -hide_banner -version | grep -F -- '--enable-libx265' >/dev/null
"$FFPROBE_EXE" -hide_banner -version | grep -F "ffprobe version ${FFMPEG_VERSION}" >/dev/null
"$FFMPEG_EXE" -hide_banner -loglevel error -f lavfi -i 'testsrc2=size=96x64:rate=1' -frames:v 1 -threads 1 -c:v libx264 -preset ultrafast -f h264 -y "$WORK/output/x264-smoke.h264"
"$FFMPEG_EXE" -hide_banner -loglevel error -f lavfi -i 'testsrc2=size=96x64:rate=1' -frames:v 1 -threads 1 -pix_fmt yuv420p10le -c:v libx265 -preset ultrafast -x265-params 'pools=1:frame-threads=1:log-level=error' -f hevc -y "$WORK/output/x265-10bit-smoke.hevc"
"$FFPROBE_EXE" -v error -show_streams "$WORK/output/x264-smoke.h264" >/dev/null
"$FFPROBE_EXE" -v error -show_streams "$WORK/output/x265-10bit-smoke.hevc" >/dev/null
"$FFMPEG_EXE" -hide_banner -loglevel error -f lavfi -i 'sine=frequency=440' -t 1 -f mp3 -y "$WORK/output/mp3-smoke.mp3"
"$FFPROBE_EXE" -v error -show_streams "$WORK/output/mp3-smoke.mp3" >/dev/null
"$FFMPEG_EXE" -hide_banner -loglevel error -i "$WORK/output/x264-smoke.h264" -vf 'scale=160:100:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=160:100:(ow-iw)/2:(oh-ih)/2:color=0x171d24' -frames:v 1 -f image2 -y "$WORK/output/png-smoke.png"
"$FFPROBE_EXE" -v error -show_streams "$WORK/output/png-smoke.png" >/dev/null
node - "$WORK/output/png-smoke.png" <<'NODE_PNG'
const fs = require("node:fs");
if (fs.readFileSync(process.argv[2]).subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("PNG smoke output is invalid.");
NODE_PNG
# Validate actual CPU-decoded AV1 frames and merged AAC, not just codec registration.
node "$SCRIPT_DIR/verify-av1.js" "$FFMPEG_EXE" "$FFPROBE_EXE" "$SCRIPT_DIR/av1-smoke.mp4" "$WORK/output"
# Fail before replacing the existing binaries if secure live input was omitted.
node "$SCRIPT_DIR/verify-live-protocols.js" "$(cygpath -w "$PREFIX/bin")"
strip --strip-unneeded "$FFMPEG_EXE" "$FFPROBE_EXE"
for executable in "$FFMPEG_EXE" "$FFPROBE_EXE"; do
  if objdump -p "$executable" | grep -Eiq 'DLL Name: (libgcc_s|libstdc\+\+|libwinpthread|libx264|libx265|libmp3lame|libdav1d|zlib1|libz-|msys-2\.0)[^[:space:]]*'; then
    printf 'The release FFmpeg has a non-system runtime DLL dependency: %s\n' "$executable" >&2
    exit 1
  fi
done

cp "$FFMPEG_EXE" "$BIN/ffmpeg.exe"
cp "$FFPROBE_EXE" "$BIN/ffprobe.exe"
cp "$FFMPEG_SOURCE/COPYING.GPLv3" "$BIN/FFmpeg-LICENSE.txt"
printf '\n--- LAME license ---\n' >> "$BIN/FFmpeg-LICENSE.txt"
cat "$LAME_SOURCE/COPYING" >> "$BIN/FFmpeg-LICENSE.txt"
printf '\n--- zlib license ---\n' >> "$BIN/FFmpeg-LICENSE.txt"
cat "$ZLIB_SOURCE/LICENSE" >> "$BIN/FFmpeg-LICENSE.txt"
printf '\n--- dav1d license ---\n' >> "$BIN/FFmpeg-LICENSE.txt"
cat "$DAV1D_SOURCE/COPYING" >> "$BIN/FFmpeg-LICENSE.txt"
cp "$X264_SOURCE/COPYING" "$BIN/FFmpeg-x264-LICENSE.txt"
cp "$X265_SOURCE/COPYING" "$BIN/FFmpeg-x265-LICENSE.txt"

SOURCE_BUNDLE="$WORK/source-bundle"
mkdir -p "$SOURCE_BUNDLE/ffmpeg" "$SOURCE_BUNDLE/x264" "$SOURCE_BUNDLE/x265" "$SOURCE_BUNDLE/lame" "$SOURCE_BUNDLE/zlib" "$SOURCE_BUNDLE/dav1d" "$SOURCE_BUNDLE/licenses"
cp "$WORK/downloads/ffmpeg-${FFMPEG_VERSION}.tar.xz" "$SOURCE_BUNDLE/ffmpeg/"
cp "$WORK/downloads/x264-${X264_COMMIT}.tar" "$SOURCE_BUNDLE/x264/"
cp "$WORK/downloads/x265-${X265_COMMIT}.tar" "$SOURCE_BUNDLE/x265/"
cp "$WORK/downloads/lame-$LAME_VERSION.tar.gz" "$SOURCE_BUNDLE/lame/"
cp "$WORK/downloads/zlib-$ZLIB_VERSION.tar.gz" "$SOURCE_BUNDLE/zlib/"
cp "$WORK/downloads/$DAV1D_ARCHIVE" "$SOURCE_BUNDLE/dav1d/"
cp "$DAV1D_SOURCE/COPYING" "$SOURCE_BUNDLE/licenses/dav1d-COPYING.txt"
cp "$LAME_SOURCE/COPYING" "$SOURCE_BUNDLE/licenses/LAME-COPYING.txt"
cp "$ZLIB_SOURCE/LICENSE" "$SOURCE_BUNDLE/licenses/zlib-LICENSE.txt"
cp "$FFMPEG_SOURCE/COPYING.GPLv3" "$SOURCE_BUNDLE/licenses/FFmpeg-GPL-3.0.txt"
cp "$X264_SOURCE/COPYING" "$SOURCE_BUNDLE/licenses/x264-COPYING.txt"
cp "$X265_SOURCE/COPYING" "$SOURCE_BUNDLE/licenses/x265-COPYING.txt"
cp "$LOCK_FILE" "$SOURCE_BUNDLE/source-lock.json"
cp "$SCRIPT_DIR/build-mingw.sh" "$SOURCE_BUNDLE/build-mingw.sh"
cp "$SCRIPT_DIR/verify-av1.js" "$SCRIPT_DIR/verify-live-protocols.js" "$SCRIPT_DIR/av1-smoke.mp4" "$SOURCE_BUNDLE/"
cat > "$SOURCE_BUNDLE/README.md" <<EOF
# Downbound FFmpeg corresponding source

This source bundle corresponds to the Windows x64 FFmpeg and ffprobe executables distributed with the Downbound release that includes this archive. It contains the exact FFmpeg source tarball and the LAME, zlib and dav1d source archives and x264 and x265 source snapshots at the commits in source-lock.json, their license texts, and the build script used by the release workflow.

The Windows binaries are static FFmpeg 6.1.1 builds with libx264 and multilib libx265 (8-, 10-, and 12-bit). They include LAME for MP3 encoding, zlib for PNG previews, and dav1d for software AV1 decoding. They are GPLv3 builds. Downbound uses libx264 for SDR trimming and libx265 for HDR trimming.

The official corresponding-source URL and exact asset checksum are recorded in the distributing release's SHA256SUMS.txt and FFmpeg-BUILD.json files.

## Rebuild

Use a clean Windows 10/11 x64 system with MSYS2 UCRT64, Git, Node.js, CMake, Meson, Ninja, GNU Make, GCC/G++, NASM, pkg-config, GNU tar, zip, and the matching Downbound source tree at the tag of the distributing release. Extract this bundle to work/ffmpeg-source-bundle in that tree, open the MSYS2 UCRT64 shell at the tree root, and run:

    bash scripts/ffmpeg/build-mingw.sh --offline-bundle work/ffmpeg-source-bundle

The script verifies the FFmpeg archive checksum, builds the pinned encoder sources, smoke tests the 8-bit H.264, 10-bit H.265, MP3 and PNG encoders and AV1/AAC decoding, checks executable dependencies, and writes the corresponding binaries and build manifest under bin/.

The compiler and MSYS2 package versions are recorded in FFmpeg-BUILD.json. Toolchain updates can change binary hashes while leaving the source revisions unchanged.
EOF
cp "$WORK/source-bundle/README.md" "$BIN/FFmpeg-SOURCE.txt"

cp "$LOCK_FILE" "$SOURCE_BUNDLE/source-lock.json"
SOURCE_LOCK_SHA256="$(sha256sum "$LOCK_FILE" | cut -d' ' -f1)"
FFMPEG_BINARY_SHA256="$(sha256sum "$BIN/ffmpeg.exe" | cut -d' ' -f1)"
FFPROBE_BINARY_SHA256="$(sha256sum "$BIN/ffprobe.exe" | cut -d' ' -f1)"
SOURCE_BUNDLE_SHA256="$(printf '%s\n' \
  "$(sha256sum "$WORK/downloads/ffmpeg-${FFMPEG_VERSION}.tar.xz" | cut -d' ' -f1)" \
  "$(sha256sum "$WORK/downloads/x264-${X264_COMMIT}.tar" | cut -d' ' -f1)" \
  "$(sha256sum "$WORK/downloads/x265-${X265_COMMIT}.tar" | cut -d' ' -f1)" \
  "$LAME_SHA256" "$ZLIB_SHA256" "$DAV1D_SHA256" \
  | sha256sum | cut -d' ' -f1)"

(cd "$SOURCE_BUNDLE" && zip -9 -q -r "$WORK/$SOURCE_ZIP_NAME" .)
SOURCE_ZIP_SHA256="$(sha256sum "$WORK/$SOURCE_ZIP_NAME" | cut -d' ' -f1)"

node - "$ROOT" "$PACKAGE_VERSION" "$FFMPEG_VERSION" "$X264_COMMIT" "$X265_COMMIT" "$SOURCE_RELEASE_URL" "$SOURCE_ZIP_NAME" "$SOURCE_ZIP_SHA256" "$SOURCE_LOCK_SHA256" "$FFMPEG_BINARY_SHA256" "$FFPROBE_BINARY_SHA256" "$SOURCE_BUNDLE_SHA256" <<'NODE'
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const [root, appVersion, ffmpegVersion, x264Commit, x265Commit, sourceUrl, sourceName, sourceZipSha256, lockSha256, ffmpegSha256, ffprobeSha256, sourceBundleSha256] = process.argv.slice(2);
const run = (file, args) => execFileSync(file, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const lock = JSON.parse(fs.readFileSync(path.join(root, "scripts", "ffmpeg", "source-lock.json"), "utf8"));
const manifest = {
  schemaVersion: 1,
  appVersion,
  platform: "win32-x64",
  ffmpeg: { version: ffmpegVersion, sha256: ffmpegSha256, sourceUrl: "https://ffmpeg.org/releases/ffmpeg-" + ffmpegVersion + ".tar.xz" },
  ffprobe: { version: ffmpegVersion, sha256: ffprobeSha256 },
  encoders: { x264Commit, x265Commit, x265BitDepths: [8, 10, 12] },
  libraries: { lame: { version: lock.lame.version, sha256: lock.lame.sha256 }, zlib: { version: lock.zlib.version, sha256: lock.zlib.sha256 }, dav1d: { version: lock.dav1d.version, sha256: lock.dav1d.sha256 } },
  configure: run(path.join(root, "bin", "ffmpeg.exe"), ["-hide_banner", "-version"]).split(/\r?\n/u).find((line) => line.startsWith("configuration:"))?.slice("configuration:".length).trim().split(/\s+/u) ?? [],
  sources: { sourceLockSha256: lockSha256, archiveInputsSha256: sourceBundleSha256, correspondingSourceAsset: sourceName, correspondingSourceUrl: sourceUrl, correspondingSourceSha256: sourceZipSha256 },
  toolchain: {
    gcc: run("gcc", ["--version"]).split(/\r?\n/u)[0],
    gxx: run("g++", ["--version"]).split(/\r?\n/u)[0],
    cmake: run("cmake", ["--version"]).split(/\r?\n/u)[0],
    make: run("make", ["--version"]).split(/\r?\n/u)[0],
    nasm: run("nasm", ["--version"]).split(/\r?\n/u)[0],
    meson: run("meson", ["--version"]),
    ninja: run("ninja", ["--version"]),
    msys2Packages: run("pacman", ["-Q", "git", "make", "zip", "curl", "pkgconf", "nasm", "mingw-w64-ucrt-x86_64-gcc", "mingw-w64-ucrt-x86_64-cmake", "mingw-w64-ucrt-x86_64-meson", "mingw-w64-ucrt-x86_64-ninja"]).split(/\r?\n/u)
  }
};
fs.writeFileSync(path.join(root, "bin", "FFmpeg-BUILD.json"), JSON.stringify(manifest, null, 2) + "\n");
NODE

printf 'Built FFmpeg %s for Downbound %s.\n' "$FFMPEG_VERSION" "$PACKAGE_VERSION"
printf 'FFmpeg SHA-256: %s\nffprobe SHA-256: %s\nCorresponding source SHA-256: %s\n' "$FFMPEG_BINARY_SHA256" "$FFPROBE_BINARY_SHA256" "$SOURCE_ZIP_SHA256"
