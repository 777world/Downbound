using System.Diagnostics;

namespace Downbound.Setup.Core;

public sealed record InstallOptions(
    string Directory,
    bool DesktopShortcut,
    bool StartMenuShortcut,
    IReadOnlyList<string> PassThroughSwitches,
    bool InstallMediaSupport = false);

public sealed record InstallOutcome(string Directory, string ExecutablePath, bool WasUpgrade, TimeSpan Elapsed, bool InstallMediaSupport = false);

/// <summary>
/// Orchestrates one installation:
///   1. extract the NSIS engine from the verified split handoff or legacy overlay
///   2. inspect the current per-user registration (upgrade / repair detection)
///   3. run the engine silently with the user's choices
///   4. observe the engine's real side effects to narrate progress
///   5. verify the end state and clean up the temporary engine
///
/// The engine performs the actual file extraction, registry writes, shortcut
/// creation, in-place upgrade of an older version and browser-bridge provisioning
/// (via installer.nsh). Nothing is duplicated here — the shell never writes to the
/// install directory or to the registry.
/// </summary>
public sealed class InstallService
{
    private readonly Payload _payload;

    public InstallService(Payload payload) => _payload = payload;

    public async Task<InstallOutcome> RunAsync(InstallOptions options, IProgress<StageUpdate> progress, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        // Keep the trailing separator of a drive root (for example C:\\). Trimming it
        // would turn the path into the drive-relative location "C:".
        var targetDir = Path.GetFullPath(options.Directory);
        var exePath = Path.Combine(targetDir, Product.ExecutableName);
        var tempRoot = Path.Combine(Path.GetTempPath(), "Downbound-Setup-" + Guid.NewGuid().ToString("N"));
        var enginePath = Path.Combine(tempRoot, "Downbound Setup.engine.exe");

        try
        {
            // 1 — Prepare
            progress.Report(new StageUpdate(InstallStages.Prepare, StageState.Active, "Unpacking the setup engine…", 0));
            await _payload.ExtractAsync(enginePath, new InlineProgress<double>(f =>
                progress.Report(new StageUpdate(InstallStages.Prepare, StageState.Active, "Verifying setup engine…", f))), ct);
            progress.Report(new StageUpdate(InstallStages.Prepare, StageState.Done, "Verified"));

            // 2 — Detect
            progress.Report(new StageUpdate(InstallStages.Detect, StageState.Active));
            var existing = InstallationState.FindExisting();
            if (Product.IsNewerThanPackageVersion(existing?.DisplayVersion))
                throw new OperationFailedException($"A newer Downbound version ({existing?.DisplayVersion}) is already installed. This {Product.Version} package cannot downgrade it.");
            var wasUpgrade = existing is not null;
            if (existing is not null)
            {
                var sameVersion = Product.IsSamePackageVersion(existing.DisplayVersion);
                var what = sameVersion ? "Repairing" : $"Upgrading from {existing.DisplayVersion ?? "an earlier version"}";
                SetupLog.Info($"existing installation: {existing}");
                // If the app is running from the target folder, close it so the engine does not fail on locked files.
                if (AppProcesses.IsRunning(existing.InstallLocation ?? targetDir))
                {
                    progress.Report(new StageUpdate(InstallStages.Detect, StageState.Active, "Closing Downbound…"));
                    if (!await AppProcesses.CloseAsync(existing.InstallLocation ?? targetDir, TimeSpan.FromSeconds(8), ct))
                        throw new OperationFailedException("Downbound is still running and could not be closed. Close it and try again.");
                }
                StageInstalledMediaTool(existing.InstallLocation ?? targetDir);
                progress.Report(new StageUpdate(InstallStages.Detect, StageState.Done, what));
            }
            else
            {
                progress.Report(new StageUpdate(InstallStages.Detect, StageState.Done, "Fresh installation"));
            }

            ct.ThrowIfCancellationRequested();

            // 3 — Run the engine, 4 — observe
            var stagedUninstaller = Path.Combine(tempRoot, Product.ShellUninstallerFileName);
            var shellHash = await _payload.StageUninstallerAsync(stagedUninstaller, ct);
            Payload.VerifyStagedUninstaller(stagedUninstaller, shellHash);
            var switches = new List<string> { "/S", "/currentuser" };
            if (!options.DesktopShortcut) switches.Add("--no-desktop-shortcut");
            if (!options.StartMenuShortcut) switches.Add("--no-start-menu-shortcut");
            foreach (var s in options.PassThroughSwitches)
                if (!switches.Contains(s, StringComparer.OrdinalIgnoreCase)) switches.Add(s);
            var args = CommandLine.BuildEngineArguments(switches, "/D=", targetDir);

            progress.Report(new StageUpdate(InstallStages.Files, StageState.Active, "Extracting files…"));
            var markerPath = Path.Combine(targetDir, Product.UpdateMarkerRelativePath);
            var wantsDesktop = options.DesktopShortcut;
            var wantsStart = options.StartMenuShortcut;
            if (!wantsDesktop && !wantsStart)
                progress.Report(new StageUpdate(InstallStages.Shortcuts, StageState.Skipped, "Not requested"));

            using var observerCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            var observer = ObserveAsync(tempRoot, wantsDesktop, wantsStart, progress, observerCts.Token);

            // Cancellation inside the engine is not safe to honour (half-extracted app).
            // We let the engine finish and roll back afterwards if the user cancelled.
            EngineResult result;
            try { result = await NsisEngine.RunAsync(enginePath, args, tempRoot, CancellationToken.None); }
            finally
            {
                observerCts.Cancel();
                try { await observer; } catch (OperationCanceledException) { }
            }

            if (!result.Succeeded)
                throw new OperationFailedException(NsisEngine.Describe(result.ExitCode));

            // 5 — Verify
            progress.Report(new StageUpdate(InstallStages.Files, StageState.Done));
            progress.Report(new StageUpdate(InstallStages.Register, InstallationState.UninstallKeyExists() ? StageState.Done : StageState.Failed));
            if (wantsDesktop || wantsStart)
            {
                var ok = (!wantsDesktop || Shortcuts.DesktopExists) && (!wantsStart || Shortcuts.StartMenuExists);
                progress.Report(new StageUpdate(InstallStages.Shortcuts, ok ? StageState.Done : StageState.Failed));
            }
            var browserConfirmed = File.Exists(Path.Combine(tempRoot, "downbound-progress-browser-ok"));
            progress.Report(new StageUpdate(InstallStages.Browser,
                browserConfirmed ? StageState.Done : StageState.Skipped,
                browserConfirmed ? "Setup helper completed" : "Not confirmed; check after launch"));

            progress.Report(new StageUpdate(InstallStages.Finish, StageState.Active));
            // NSIS owns replacement of current product files. Never delete the
            // freshly installed executable or either uninstaller as legacy files.
            InstallVerification.RequireInstalledFiles(targetDir);
            Payload.VerifyStagedUninstaller(Path.Combine(targetDir, Product.ShellUninstallerFileName), shellHash);
            if (!InstallationState.UninstallKeyExists())
                throw new OperationFailedException("Installation finished but the Add/Remove Programs entry is missing.");
            var relatedEntries = InstallationState.FindRelatedEntries(targetDir);
            if (relatedEntries.Count != 1)
                SetupLog.Warn("unexpected Downbound uninstall entries for this user: " +
                    string.Join("; ", relatedEntries.Select(e => $"{e.KeyName} ({e.DisplayName})")));
            if (!File.Exists(markerPath))
                SetupLog.Warn("downbound-github-updates marker missing — auto-updates will be unavailable for this install");

            if (ct.IsCancellationRequested)
            {
                // The user cancelled while the engine was busy: undo the completed install cleanly.
                SetupLog.Warn("user cancelled after engine completion — rolling back");
                await RollbackAsync(targetDir);
                throw new OperationCanceledException(ct);
            }

            progress.Report(new StageUpdate(InstallStages.Finish, StageState.Done));
            sw.Stop();
            return new InstallOutcome(targetDir, exePath, wasUpgrade, sw.Elapsed, options.InstallMediaSupport);
        }
        finally
        {
            TryDeleteDirectory(tempRoot);
        }
    }

    /// <summary>Launches the installed app detached from the installer process.</summary>
    public static void LaunchApp(string exePath, bool installMediaSupport = false)
    {
        var psi = new ProcessStartInfo(exePath) { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(exePath)! };
        if (installMediaSupport) psi.ArgumentList.Add("--install-media-tools");
        using var _ = Process.Start(psi);
    }

    /// <summary>Observe only receipts from this engine invocation, never old installed files.
    /// Receipts are advisory; engine exit and final verification remain authoritative.</summary>
    private static async Task ObserveAsync(string tempRoot, bool wantsDesktop, bool wantsStart, IProgress<StageUpdate> progress, CancellationToken ct)
    {
        var browserStart = Path.Combine(tempRoot, "downbound-progress-browser-start");
        var copyStart = Path.Combine(tempRoot, "downbound-progress-copy-start");
        var telemetryPath = Path.Combine(tempRoot, "downbound-progress-extraction");
        var telemetry = new ExtractionProgress();
        var copying = false;
        while (!ct.IsCancellationRequested)
        {
            if (File.Exists(browserStart))
            {
                progress.Report(new StageUpdate(InstallStages.Files, StageState.Done));
                progress.Report(new StageUpdate(InstallStages.Register, StageState.Done));
                if (wantsDesktop || wantsStart) progress.Report(new StageUpdate(InstallStages.Shortcuts, StageState.Done));
                progress.Report(new StageUpdate(InstallStages.Browser, StageState.Active, "Preparing secure browser integration…"));
                return;
            }
            if (!copying && File.Exists(copyStart))
            {
                copying = true;
                progress.Report(new StageUpdate(InstallStages.Files, StageState.Active, "Applying extracted files…"));
            }
            if (!copying && telemetry.ReadLatest(telemetryPath))
                progress.Report(new StageUpdate(InstallStages.Files, StageState.Active, "Extracting archive…", telemetry.Fraction));
            await Task.Delay(copying ? 250 : 100, ct);
        }
    }

    private sealed class InlineProgress<T>(Action<T> report) : IProgress<T>
    {
        public void Report(T value) => report(value);
    }

    private static async Task RollbackAsync(string targetDir)
    {
        var uninstaller = Product.FindEngineUninstaller(targetDir);
        if (uninstaller is null) return;
        var temp = Path.Combine(Path.GetTempPath(), $"Downbound-rollback-{Environment.ProcessId}.exe");
        File.Copy(uninstaller, temp, true);
        try
        {
            await NsisEngine.RunAsync(temp, CommandLine.BuildEngineArguments(new[] { "/S", "/currentuser" }, "_?=", targetDir), Path.GetTempPath(), CancellationToken.None, TimeSpan.FromMinutes(5));
        }
        finally { try { File.Delete(temp); } catch (IOException) { } }
    }

    // Persist the optional dependency before the old NSIS engine replaces
    // the installation directory. The new app validates its pinned digest
    // before migration/execution. This also survives an interrupted upgrade.
    private static void StageInstalledMediaTool(string directory)
    {
        var source = Path.Combine(directory, "resources", "bin", "yt-dlp.exe");
        if (!File.Exists(source) || !File.Exists(Path.Combine(directory, Product.UpdateMarkerRelativePath)))
            return;
        if ((File.GetAttributes(source) & FileAttributes.ReparsePoint) != 0)
            throw new OperationFailedException("The installed media tool is a link. Repair it before upgrading.");
        var folder = Path.Combine(Product.UserDataDirectory, "tools");
        Directory.CreateDirectory(folder);
        if ((File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0)
            throw new OperationFailedException("The media recovery directory is a link.");
        string Digest(string file) {
            using var stream = File.OpenRead(file);
            return Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(stream)).ToLowerInvariant();
        }
        var digest = Digest(source);
        var destination = Path.Combine(folder, "yt-dlp.exe");
        if (File.Exists(destination))
        {
            if ((File.GetAttributes(destination) & FileAttributes.ReparsePoint) != 0)
                throw new OperationFailedException("The media recovery file is a link.");
            if (Digest(destination) == digest) return;
            destination += ".upgrade-" + digest;
            if (File.Exists(destination))
            {
                if ((File.GetAttributes(destination) & FileAttributes.ReparsePoint) != 0 || Digest(destination) != digest)
                    throw new OperationFailedException("Conflicting media recovery file; repair it before upgrading.");
                return;
            }
        }
        var stage = destination + ".stage-" + Guid.NewGuid().ToString("N");
        try
        {
            File.Copy(source, stage, false);
            if (Digest(stage) != digest)
                throw new OperationFailedException("Could not verify the preserved media tool.");
            File.Move(stage, destination, false);
            SetupLog.Info("Preserved optional media tool for checksum-verified migration after upgrade");
        }
        finally { try { File.Delete(stage); } catch (IOException) { } }
    }

    private static void TryDeleteDirectory(string dir)
    {
        try { if (Directory.Exists(dir)) Directory.Delete(dir, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }
}
