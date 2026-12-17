// Permanent product rule: the Windows installer and uninstaller use the black
// branded WPF shell, never the default white NSIS wizard. See AGENTS.md.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test("setup shell theme stays black with white text", () => {
  const theme = read("installer/Downbound.Setup/Themes/Theme.xaml");
  const color = (key) => {
    const match = new RegExp(`<Color x:Key="${key}">(#[0-9A-Fa-f]{6})</Color>`).exec(theme);
    assert.ok(match, `${key} must be defined`);
    return match[1];
  };
  for (const key of ["Color.Background", "Color.Surface", "Color.SurfaceRaised", "Color.SurfaceSunken"])
    assert.ok(luminance(color(key)) < 0.15, `${key} must stay black or deep charcoal`);
  assert.ok(luminance(color("Color.Text")) > 0.9, "primary text must stay white");
});

test("installer and uninstaller windows use the black theme background", () => {
  const shell = read("installer/Downbound.Setup/Views/ShellWindow.xaml");
  assert.match(shell, /Background="\{StaticResource Brush\.Background\}"/);
  assert.doesNotMatch(shell, /Background="(White|#FFFFFF|#FFF)"/i);
});

test("local and release builds use the split branded installer", () => {
  const candidate = read("scripts/windows/build-local-candidate.ps1");
  assert.match(candidate, /build split-payload Windows candidate/);
  assert.match(candidate, /build-split-installer\.js/);
  assert.match(candidate, /verify-installer-wrapper\.js/);
  const release = read(".github/workflows/release.yml");
  assert.match(release, /build-split-installer\.js/);
  assert.match(release, /verify-installer-wrapper\.js/);
  assert.doesNotMatch(release, /wrap-installer-release\.js/);
  const split = read("scripts/windows/build-split-installer.js");
  assert.match(split, /maxInstallerBytes = 160_000_000/);
  assert.match(split, /101 RCDATA/);
  assert.match(split, /102 RCDATA/);
  assert.match(split, /103 RCDATA/);
  assert.match(split, /LZMA2:d=16m/);
  assert.match(split, /"-mx=5"/);
  assert.ok(split.indexOf("if (finalInfo.size >= maxInstallerBytes)") < split.indexOf("await fs.copyFile(stagedExe, finalPath)"), "oversized installer must never be published");
});
