using Downbound.Setup.Core;

const string directory = @"C:\Users\Example\AppData\Local\Programs\Downbound";
string shell = Path.Combine(directory, Product.ShellUninstallerFileName);
var cases = new (string Name, ExistingInstallation Entry, bool Expected)[]
{
    ("Canonical GUID", new(Product.RegistryGuid, "Downbound 2.7.3", "2.7.3", directory, null, null), true),
    ("Versioned duplicate", new("other-guid", "Downbound 2.7.3", "2.7.3", directory, null, null), true),
    ("Legacy unversioned name", new("old-guid", "Downbound", null, directory, null, null), true),
    ("Prerelease version", new("beta-guid", "Downbound 3.0.0-beta.1", null, directory, null, null), true),
    ("Mismatched name using our actual uninstaller", new("alias-guid", "RetiredBrand", null, null, "\"" + shell + "\" /currentuser", null), true),
    ("Mismatched name using quiet uninstall command", new("alias-guid", "RetiredBrand", null, null, null, "\"" + shell + "\" /S"), true),
    ("Unquoted own uninstall command", new("alias-guid", "RetiredBrand", null, null, shell + " /S", null), true),
    ("Unrelated RetiredBrand app", new("different-guid", "RetiredBrand", null, @"C:\Apps\RetiredBrand", @"C:\Apps\RetiredBrand\Uninstall.exe", null), false),
    ("Unrelated app with similar name", new("different-guid", "Downbound Tools", null, null, null, null), false),
    ("Lookalike executable suffix", new("different-guid", "RetiredBrand", null, null, shell + ".other /S", null), false),
    ("Unrelated path prefix", new("different-guid", "RetiredBrand", null, null, "\"" + shell + ".other\" /S", null), false),
    ("Directory name in command argument only", new("different-guid", "RetiredBrand", null, null, @"C:\Other\uninstall.exe " + shell, null), false),
};
foreach (var c in cases)
{
    var actual = InstallationState.IsRelatedEntry(c.Entry, directory);
    if (actual != c.Expected) throw new Exception($"{c.Name}: expected {c.Expected}, got {actual}");
    Console.WriteLine($"PASS {c.Name}");
}
Console.WriteLine($"{cases.Length}/{cases.Length} registration identity tests passed.");