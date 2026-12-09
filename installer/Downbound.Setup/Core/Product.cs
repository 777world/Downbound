using System.Diagnostics;
using System.Reflection;

namespace Downbound.Setup.Core;

/// <summary>
/// Constants that must stay in lock-step with electron-builder.yml and package.json.
/// Everything that electron-builder derives (registry GUID, file names, default
/// directory) is reproduced here so the shell can locate what the NSIS engine wrote.
/// </summary>
public static class Product
{
    public const string AppId = "com.downbound.app";
    public const string ProductName = "Downbound";
    public const string LegacyProductName = "Downbound";
    public const string ShortName = ProductName;
    public const string ExecutableName = "Downbound.exe";
    public const string PackageName = "downbound";          // package.json "name" → %APPDATA%\downbound
    public const string Publisher = "Downbound Team";
    public const string Tagline = "Save files, video and audio.";

    /// <summary>electron-builder: "Uninstall ${PRODUCT_FILENAME}.exe".</summary>
    public const string EngineUninstallerFileName = "Uninstall Downbound.exe";

    public static string? FindEngineUninstaller(string directory)
    {
        foreach (var name in new[] { EngineUninstallerFileName, "Uninstall Downbound.exe", $"Uninstall {LegacyProductName}.exe" })
        {
            var candidate = Path.Combine(directory, name);
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    /// <summary>The WPF shell staged by setup and copied by the NSIS install hook into the install root.</summary>
    public const string ShellUninstallerFileName = "Downbound Uninstall.exe";

    /// <summary>Marker written by installer.nsh that enables the GitHub updater feed.</summary>
    public const string UpdateMarkerRelativePath = @"resources\downbound-github-updates";

    /// <summary>
    /// UUID v5(appId) in electron-builder's namespace 50e065bc-3134-11e6-9bab-38c9862bdaf3.
    /// electron-builder uses this GUID for both INSTALL_REGISTRY_KEY and UNINSTALL_REGISTRY_KEY.
    /// </summary>
    public static readonly string RegistryGuid = "9c56a884-c04a-5e02-985c-6a9bebaedc0e";

    public static string UninstallKeyPath => @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + RegistryGuid;
    public static string InstallKeyPath => @"Software\" + RegistryGuid;

    /// <summary>Version baked in at build time from package.json (Directory.Build.props).</summary>
    public static string Version { get; } = ReadVersion();

    /// <summary>Compares a registered numeric product version with this package version.</summary>
    public static bool IsNewerThanPackageVersion(string? installedVersion)
    {
        var installed = ParseNumericVersion(installedVersion);
        var package = ParseNumericVersion(Version);
        return installed is not null && package is not null && installed.CompareTo(package) > 0;
    }

    public static bool IsSamePackageVersion(string? installedVersion)
    {
        var installed = ParseNumericVersion(installedVersion);
        var package = ParseNumericVersion(Version);
        return installed is not null && package is not null && installed.Equals(package);
    }

    private static System.Version? ParseNumericVersion(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var core = value.Trim();
        var suffix = core.IndexOfAny(new[] { '-', '+' });
        if (suffix >= 0) core = core[..suffix];
        if (!System.Version.TryParse(core, out var parsed)) return null;
        // Treat 1.2.3 and 1.2.3.0 as the same product version.
        return new System.Version(parsed.Major, parsed.Minor,
            Math.Max(0, parsed.Build), Math.Max(0, parsed.Revision));
    }

    public static string DefaultInstallDirectory =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", ProductName);

    public static string UserDataDirectory =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), PackageName);

    public static string ProductDataDirectory =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), LegacyProductName);

    private static string ReadVersion()
    {
        var asm = Assembly.GetExecutingAssembly();
        var info = asm.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
        if (!string.IsNullOrWhiteSpace(info))
        {
            var plus = info.IndexOf('+');
            return plus > 0 ? info[..plus] : info;
        }
        var processPath = Environment.ProcessPath ?? Path.Combine(AppContext.BaseDirectory, "Downbound.Setup.exe");
        var fv = FileVersionInfo.GetVersionInfo(processPath);
        return $"{fv.FileMajorPart}.{fv.FileMinorPart}.{fv.FileBuildPart}";
    }
}

/// <summary>RFC 4122 name-based UUID (version 5, SHA-1), matching Node's uuid.v5.</summary>
public static class Uuid5
{
    public static Guid Create(Guid ns, string name)
    {
        var nsBytes = ns.ToByteArray();
        SwapGuidByteOrder(nsBytes);
        var nameBytes = System.Text.Encoding.UTF8.GetBytes(name);
        var data = new byte[nsBytes.Length + nameBytes.Length];
        Buffer.BlockCopy(nsBytes, 0, data, 0, nsBytes.Length);
        Buffer.BlockCopy(nameBytes, 0, data, nsBytes.Length, nameBytes.Length);
        var hash = System.Security.Cryptography.SHA1.HashData(data);
        var g = new byte[16];
        Array.Copy(hash, 0, g, 0, 16);
        g[6] = (byte)((g[6] & 0x0F) | 0x50);
        g[8] = (byte)((g[8] & 0x3F) | 0x80);
        SwapGuidByteOrder(g);
        return new Guid(g);
    }

    private static void SwapGuidByteOrder(byte[] g)
    {
        (g[0], g[3]) = (g[3], g[0]);
        (g[1], g[2]) = (g[2], g[1]);
        (g[4], g[5]) = (g[5], g[4]);
        (g[6], g[7]) = (g[7], g[6]);
    }
}
