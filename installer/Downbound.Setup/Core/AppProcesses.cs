using System.Diagnostics;

namespace Downbound.Setup.Core;

/// <summary>
/// Finds and closes Downbound processes running from a given install directory.
/// Graceful first (WM_CLOSE to every top-level window of the process, then
/// CloseMainWindow), forceful after a timeout. Only processes whose main module
/// lives under the install directory are touched — a Downbound of another user or
/// a portable copy elsewhere is left alone.
/// </summary>
public static class AppProcesses
{
    public static IReadOnlyList<Process> Find(string installDirectory)
    {
        var prefix = Path.GetFullPath(installDirectory).TrimEnd('\\') + "\\";
        var list = new List<Process>();
        foreach (var p in Process.GetProcesses())
        {
            if (p.Id == Environment.ProcessId) { p.Dispose(); continue; }
            try
            {
                var path = p.MainModule?.FileName;
                if (path is not null && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) { list.Add(p); continue; }
            }
            catch (System.ComponentModel.Win32Exception) { /* different user / access denied */ }
            catch (InvalidOperationException) { /* exited */ }
            p.Dispose();
        }
        return list;
    }

    public static bool IsRunning(string installDirectory)
    {
        var procs = Find(installDirectory);
        foreach (var p in procs) p.Dispose();
        return procs.Count > 0;
    }

    /// <summary>Returns true when no owned process remains.</summary>
    public static async Task<bool> CloseAsync(string installDirectory, TimeSpan graceful, CancellationToken ct)
    {
        var procs = Find(installDirectory);
        if (procs.Count == 0) return true;
        SetupLog.Info($"closing {procs.Count} Downbound process(es)");
        try
        {
            foreach (var p in procs)
            {
                try
                {
                    Interop.NativeMethods.PostCloseToProcessWindows((uint)p.Id);
                    p.CloseMainWindow();
                }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
            }

            // The independent owner must release its database and ownership lock
            // itself. Do not force-kill it if graceful retirement cannot be confirmed.
            var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "downbound", "background-engine-v1");
            var lockFile = Path.Combine(root, "owner", "supervisor-owner.lock");
            if (File.Exists(Path.Combine(root, "engine-owner-v1")) &&
                (File.Exists(lockFile) || File.Exists(Path.Combine(root, "background-connection.json"))))
            {
                using var helper = Process.Start(new ProcessStartInfo
                {
                    FileName = Path.Combine(installDirectory, Product.ExecutableName),
                    Arguments = "--stop-background-owner --quiet",
                    UseShellExecute = false, CreateNoWindow = true
                });
                if (helper is null) return false;
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
                timeout.CancelAfter(TimeSpan.FromSeconds(50));
                try { await helper.WaitForExitAsync(timeout.Token); }
                catch (OperationCanceledException) { return false; }
                if (helper.ExitCode != 0 || File.Exists(lockFile)) return false;
            }
            var deadline = DateTime.UtcNow + graceful;
            while (DateTime.UtcNow < deadline && procs.Any(p => !SafeHasExited(p)))
                await Task.Delay(250, ct);

            foreach (var p in procs.Where(p => !SafeHasExited(p)))
            {
                SetupLog.Warn($"force-terminating PID {p.Id}");
                try { p.Kill(entireProcessTree: true); } catch (InvalidOperationException) { } catch (System.ComponentModel.Win32Exception) { }
            }
            var hardDeadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
            while (DateTime.UtcNow < hardDeadline && procs.Any(p => !SafeHasExited(p)))
                await Task.Delay(200, ct);
            return procs.All(SafeHasExited);
        }
        finally
        {
            foreach (var p in procs) p.Dispose();
        }
    }

    private static bool SafeHasExited(Process p)
    {
        try { return p.HasExited; } catch (InvalidOperationException) { return true; } catch (System.ComponentModel.Win32Exception) { return true; }
    }
}
