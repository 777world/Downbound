namespace Downbound.Setup.Core;

/// <summary>
/// Read-only verification of the NSIS payload after installation or repair.
/// The installation engine is the sole owner of product-file replacement.
/// </summary>
public static class InstallVerification
{
    public static void RequireInstalledFiles(string directory)
    {
        foreach (var name in new[]
        {
            Product.ExecutableName,
            Product.EngineUninstallerFileName,
            Product.ShellUninstallerFileName
        })
        {
            var file = Path.Combine(directory, name);
            if (!File.Exists(file) || new FileInfo(file).Length == 0)
                throw new OperationFailedException($"Installation finished but {name} is missing or empty in {directory}.");
        }
    }
}
