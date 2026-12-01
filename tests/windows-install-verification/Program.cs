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
    var meter = new ExtractionProgress();
    void Require(bool condition, string message) { if (!condition) throw new Exception(message); }
    Require(meter.TryAccept("0 100"), "Missing initial sample");
    foreach (var invalid in new[] {"-1 100","101 100","5 101","0 100","NaN 100","4 100 extra","4 0","4 2147483648"," 4 100"})
        Require(!meter.TryAccept(invalid), "Accepted invalid sample");
    var telemetry = Path.Combine(root,"telemetry");
    File.WriteAllText(telemetry,"20 100\r\n50 100");
    Require(meter.ReadLatest(telemetry) && meter.Completed == 20, "Incomplete record accepted");
    File.AppendAllText(telemetry,"\r\n10 100\r\n60 101\r\n");
    Require(meter.ReadLatest(telemetry) && meter.Completed == 50, "Monotonic/total check failed");
    Require(!meter.ReadLatest(telemetry), "Duplicate notification");
    File.AppendAllText(telemetry,"100 100\r\n");
    Require(meter.ReadLatest(telemetry) && meter.Fraction == 1, "Final bytes missing");
    File.WriteAllText(telemetry,new string('x',131073));
    Require(!meter.ReadLatest(telemetry), "Oversized input accepted");
    Require(!meter.ReadLatest(Path.Combine(root,"missing")), "Missing file accepted");
    Console.WriteLine("PASS: byte telemetry rejects invalid, incomplete, duplicate, regressive, inconsistent and oversized records.");
}
finally { Directory.Delete(root,true); }
