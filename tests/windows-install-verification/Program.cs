using Downbound.Setup.Core;
using System.Security.Cryptography;

var root = Path.Combine(Path.GetTempPath(), "downbound-install-verification-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(root);
try
{
    string[] names = [Product.ExecutableName, Product.EngineUninstallerFileName, Product.ShellUninstallerFileName];
    var expected = names.ToDictionary(name => name, name => SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(name)));
    foreach (var name in names) File.WriteAllBytes(Path.Combine(root,name), expected[name]);
    File.WriteAllText(Path.Combine(root,"user-file.txt"), "preserve");
    void CheckPreserved()
    {
        foreach (var name in names)
            if (!File.ReadAllBytes(Path.Combine(root,name)).SequenceEqual(expected[name]))
                throw new Exception("Installed file changed: " + name);
        if (File.ReadAllText(Path.Combine(root,"user-file.txt")) != "preserve")
            throw new Exception("User file changed.");
    }
    InstallVerification.RequireInstalledFiles(root);
    InstallVerification.RequireInstalledFiles(root); // repair must be read-only
    CheckPreserved();
    foreach (var name in names)
    {
        var file = Path.Combine(root,name);
        foreach (var missing in new[] { true, false })
        {
            if (missing) File.Delete(file); else File.WriteAllBytes(file, []);
            try
            {
                InstallVerification.RequireInstalledFiles(root);
                throw new Exception("Accepted absent or empty " + name);
            }
            catch (OperationFailedException error) when (error.Message.Contains(name)) {}
            File.WriteAllBytes(file,expected[name]);
            CheckPreserved();
        }
    }
    Console.WriteLine("PASS: repeated verification preserves all executables and user data; all six missing/empty cases rejected.");
}
finally { Directory.Delete(root,true); }
