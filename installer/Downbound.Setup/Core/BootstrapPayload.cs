using System.Globalization;
using System.IO;

namespace Downbound.Setup.Core;

/// <summary>Validates and consumes the native launcher's split-payload handoff.</summary>
internal static class BootstrapPayload
{
    private const string SourceVariable = "DOWNBOUND_BOOTSTRAP_SOURCE";
    private const string OffsetVariable = "DOWNBOUND_BOOTSTRAP_OFFSET";
    internal const long EngineLength = 123263341L;
    private const string EngineHash = "F77143555FCCC1DD5016E54773AAF30FC67E0E165C58FCAC5143CF64E3ED9819";

    internal static Payload? Open(string shellPath)
    {
        string? source = Environment.GetEnvironmentVariable(SourceVariable);
        string? offsetText = Environment.GetEnvironmentVariable(OffsetVariable);
        Environment.SetEnvironmentVariable(SourceVariable, null);
        Environment.SetEnvironmentVariable(OffsetVariable, null);
        if (source is null && offsetText is null)
            return Payload.TryOpen(shellPath);

        if (!string.Equals(Path.GetFileName(shellPath), "Downbound.Setup.exe", StringComparison.OrdinalIgnoreCase) ||
            string.IsNullOrWhiteSpace(source) || !Path.IsPathFullyQualified(source) ||
            !long.TryParse(offsetText, NumberStyles.None, CultureInfo.InvariantCulture, out long offset) ||
            offset < 0 || string.Equals(Path.GetFullPath(source), Path.GetFullPath(shellPath), StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Invalid installer payload handoff.");

        using FileStream engine = new(source, FileMode.Open, FileAccess.Read, FileShare.Read);
        using FileStream shell = new(shellPath, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (engine.Length < EngineLength || offset > engine.Length - EngineLength || shell.Length <= 0)
            throw new InvalidDataException("Installer payload is missing or truncated.");

        // The expected hash is pinned at build time, never supplied by the caller.
        return Payload.FromEmbeddedEngine(source, offset, EngineLength, Convert.FromHexString(EngineHash), shellPath, shell.Length);
    }
}
