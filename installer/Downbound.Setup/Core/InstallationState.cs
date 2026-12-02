using Microsoft.Win32;

namespace Downbound.Setup.Core;

/// <summary>Snapshot of what the NSIS engine has registered for the current user.</summary>
public sealed record ExistingInstallation(
    string KeyName,
    string? DisplayName,
    string? DisplayVersion,
    string? InstallLocation,
    string? UninstallString,
    string? QuietUninstallString);

/// <summary>
/// Reads (never writes) the per-user Add/Remove Programs state produced by the
/// electron-builder NSIS engine. All registry writes are intentionally left to the
/// engine and to installer.nsh so there is exactly one owner of each key.
/// </summary>
public static class InstallationState
{
    private const string UninstallRoot = @"Software\Microsoft\Windows\CurrentVersion\Uninstall";

    public static ExistingInstallation? FindExisting()
    {
        // 1. The GUID key electron-builder always uses.
        var direct = Read(Product.RegistryGuid);
        if (direct is not null) return direct;

        // 2. Defensive scan: an older build with a different guid option, same display name.
        try
        {
            using var root = Registry.CurrentUser.OpenSubKey(UninstallRoot);
            if (root is null) return null;
            foreach (var name in root.GetSubKeyNames())
            {
                var candidate = Read(name);
                if (candidate?.DisplayName is { } dn && IsProduct(dn))
                    return candidate;
            }
        }
        catch (System.Security.SecurityException) { }
        return null;
    }

    public static ExistingInstallation? Read(string keyName)
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(UninstallRoot + "\\" + keyName);
            if (key is null) return null;
            var location = (key.GetValue("InstallLocation") as string)?.Trim('"');
            if (string.IsNullOrWhiteSpace(location))
            {
                // NSIS stores the actual destination in its install key.
                // The Add/Remove Programs entry typically has no InstallLocation.
                using var installKey = Registry.CurrentUser.OpenSubKey(@"Software\" + keyName);
                location = (installKey?.GetValue("InstallLocation") as string)?.Trim('"');
            }
            return new ExistingInstallation(
                keyName,
                key.GetValue("DisplayName") as string,
                key.GetValue("DisplayVersion") as string,
                location,
                key.GetValue("UninstallString") as string,
                key.GetValue("QuietUninstallString") as string);
        }
        catch (System.Security.SecurityException) { return null; }
        catch (IOException) { return null; }
    }

    /// <summary>Finds canonical and potentially conflicting registrations for diagnostics only.</summary>
    public static IReadOnlyList<ExistingInstallation> FindRelatedEntries(string installDirectory)
    {
        using var root = Registry.CurrentUser.OpenSubKey(UninstallRoot);
        if (root is null) return Array.Empty<ExistingInstallation>();
        return root.GetSubKeyNames().Select(Read)
            .OfType<ExistingInstallation>()
            .Where(entry => IsRelatedEntry(entry, installDirectory))
            .ToArray();
    }

    internal static bool IsRelatedEntry(ExistingInstallation entry, string installDirectory)
    {
        if (string.Equals(entry.KeyName, Product.RegistryGuid, StringComparison.OrdinalIgnoreCase) ||
            (entry.DisplayName is { } name && IsProduct(name)))
            return true;

        // A renamed or stale entry may refer to our actual uninstaller even
        // though its display name differs. Match the exact executable path;
        // never claim ownership solely from a shared publisher or directory.
        foreach (var filename in new[] { Product.ShellUninstallerFileName, Product.EngineUninstallerFileName, Product.ExecutableName })
        {
            var expected = Path.Combine(installDirectory, filename);
            if (CommandTargets(entry.UninstallString, expected) ||
                CommandTargets(entry.QuietUninstallString, expected))
                return true;
        }
        return false;
    }

    private static bool CommandTargets(string? command, string expected)
    {
        if (string.IsNullOrWhiteSpace(command)) return false;
        var text = command.TrimStart();
        foreach (var prefix in new[] { "\"" + expected + "\"", expected })
        {
            if (text.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) &&
                (text.Length == prefix.Length || char.IsWhiteSpace(text[prefix.Length])))
                return true;
        }
        return false;
    }

    private static bool IsProduct(string name)
    {
        if (string.Equals(name, Product.ProductName, StringComparison.OrdinalIgnoreCase) ||
            string.Equals(name, Product.LegacyProductName, StringComparison.OrdinalIgnoreCase))
            return true;
        // NSIS normally registers "Downbound 2.7.3", not just "Downbound".
        return System.Text.RegularExpressions.Regex.IsMatch(name,
            @"^" + System.Text.RegularExpressions.Regex.Escape(Product.ProductName) +
            @"\s+\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase |
            System.Text.RegularExpressions.RegexOptions.CultureInvariant);
    }

    public static bool UninstallKeyExists()
    {
        using var key = Registry.CurrentUser.OpenSubKey(Product.UninstallKeyPath);
        return key is not null;
    }

    /// <summary>Resolves the install directory: /D=, existing install, or default.</summary>
    public static string ResolveInstallDirectory(string? requested)
    {
        if (!string.IsNullOrWhiteSpace(requested)) return Path.GetFullPath(requested);
        var existing = FindExisting();
        if (existing?.InstallLocation is { Length: > 0 } loc && Directory.Exists(loc)) return loc;
        return Product.DefaultInstallDirectory;
    }

    /// <summary>Validates a user-entered destination the way the engine will see it.</summary>
    public static string? ValidateDirectory(string path)
    {
        if (string.IsNullOrWhiteSpace(path)) return "Choose a destination folder.";
        if (path.IndexOfAny(Path.GetInvalidPathChars()) >= 0 || path.Contains('"')) return "The path contains invalid characters.";
        if (!Path.IsPathRooted(path)) return "Enter a full path, for example C:\\Downbound.";
        try
        {
            var root = Path.GetPathRoot(Path.GetFullPath(path));
            if (string.IsNullOrEmpty(root) || !Directory.Exists(root)) return "That drive is not available.";
        }
        catch (Exception ex) when (ex is ArgumentException or NotSupportedException or PathTooLongException)
        {
            return "That path is not valid on this system.";
        }
        if (Path.GetFullPath(path).Length > 200) return "The path is too long for the installer (200 characters max).";
        return null;
    }
}
