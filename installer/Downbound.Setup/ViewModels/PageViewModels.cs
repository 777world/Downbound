using System.Windows;
using Downbound.Setup.Core;
using Downbound.Setup.Mvvm;
using Microsoft.Win32;

namespace Downbound.Setup.ViewModels;

// ───────────────────────────── Installer · Screen 1 ─────────────────────────────

public sealed class WelcomeViewModel : ObservableObject
{
    private readonly ShellViewModel _shell;

    public WelcomeViewModel(ShellViewModel shell)
    {
        _shell = shell;
        Existing = InstallationState.FindExisting();
        IsDowngrade = Product.IsNewerThanPackageVersion(Existing?.DisplayVersion);
        InstallCommand = new RelayCommand(() => _shell.Navigate(new OptionsViewModel(_shell)),
            () => _shell.Payload is not null && !IsDowngrade);
        CancelCommand = new RelayCommand(() => _shell.Exit(1));
    }

    public string Title => "Install Downbound";
    public string Description => Product.Tagline;
    public string Version => "Version " + Product.Version;
    public ExistingInstallation? Existing { get; }
    public bool IsDowngrade { get; }
    public bool HasPayload => _shell.Payload is not null;
    public string? ExistingNote => Existing is null || IsDowngrade ? null :
        Product.IsSamePackageVersion(Existing.DisplayVersion)
            ? $"Version {Existing.DisplayVersion} is already installed. Setup will repair it in place."
            : !string.IsNullOrWhiteSpace(Existing.DisplayVersion)
                ? $"Version {Existing.DisplayVersion} is installed. Setup will update it in place; your downloads and settings are kept."
                : "An existing Downbound installation was detected. Setup will replace its application files in place; your downloads and settings are kept.";
    public string? PayloadError => !HasPayload
        ? "This copy of Setup does not contain the installation package. Download “Downbound Setup.exe” again from the official release page."
        : IsDowngrade
            ? $"A newer Downbound version ({Existing?.DisplayVersion}) is already installed. This setup is {Product.Version}; installation is blocked to prevent a downgrade. Use a matching or newer release."
            : null;

    public RelayCommand InstallCommand { get; }
    public RelayCommand CancelCommand { get; }
}

// ───────────────────────────── Installer · Screen 2 ─────────────────────────────

public sealed class OptionsViewModel : ObservableObject
{
    private readonly ShellViewModel _shell;
    private string _directory;
    private bool _desktop = true;
    private bool _startMenu = true;
    private bool _installMediaSupport;
    private string? _validation;

    public OptionsViewModel(ShellViewModel shell)
    {
        _shell = shell;
        _directory = InstallationState.ResolveInstallDirectory(shell.Args.TargetDirectory);
        if (shell.Args.IsNoDesktopShortcut) _desktop = false;
        if (shell.Args.IsNoStartMenuShortcut) _startMenu = false;
        BackCommand = new RelayCommand(() => _shell.Navigate(new WelcomeViewModel(_shell)));
        BrowseCommand = new RelayCommand(Browse);
        ResetCommand = new RelayCommand(() => Directory = Product.DefaultInstallDirectory);
        InstallCommand = new RelayCommand(StartInstall, () => Validation is null);
        Validate();
    }

    public string Title => "Installation options";
    public string Directory
    {
        get => _directory;
        set { if (Set(ref _directory, value)) { Validate(); OnPropertyChanged(nameof(IsDefaultDirectory)); } }
    }
    public bool IsDefaultDirectory
    {
        get
        {
            try { return string.Equals(Path.GetFullPath(_directory.Length == 0 ? "." : _directory).TrimEnd('\\'), Product.DefaultInstallDirectory, StringComparison.OrdinalIgnoreCase); }
            catch (Exception ex) when (ex is ArgumentException or NotSupportedException or PathTooLongException) { return false; }
        }
    }
    public bool DesktopShortcut { get => _desktop; set => Set(ref _desktop, value); }
    public bool StartMenuShortcut { get => _startMenu; set => Set(ref _startMenu, value); }
    public bool InstallMediaSupport { get => _installMediaSupport; set => Set(ref _installMediaSupport, value); }
    public string? Validation { get => _validation; private set { if (Set(ref _validation, value)) { OnPropertyChanged(nameof(HasValidation)); RelayCommand.Refresh(); } } }
    public bool HasValidation => Validation is not null;
    public string ScopeNote => "Installs for the current user only. No administrator rights are required.";

    public RelayCommand BackCommand { get; }
    public RelayCommand BrowseCommand { get; }
    public RelayCommand ResetCommand { get; }
    public RelayCommand InstallCommand { get; }

    private void Validate() => Validation = InstallationState.ValidateDirectory(_directory);

    private void Browse()
    {
        var dlg = new OpenFolderDialog
        {
            Title = "Choose the Downbound installation folder",
            Multiselect = false,
            InitialDirectory = System.IO.Directory.Exists(_directory) ? _directory : (SafeParent(_directory) ?? string.Empty),
        };
        if (dlg.ShowDialog(Application.Current.MainWindow) != true) return;
        var chosen = dlg.FolderName;
        // Mirror NSIS: if the user picks a generic folder, install into a product sub-folder.
        var leaf = Path.GetFileName(chosen.TrimEnd('\\'));
        Directory = string.Equals(leaf, Product.ProductName, StringComparison.OrdinalIgnoreCase) ||
            string.Equals(leaf, Product.LegacyProductName, StringComparison.OrdinalIgnoreCase)
                ? chosen
                : Path.Combine(chosen, Product.ProductName);
    }

    private static string? SafeParent(string path)
    {
        try { return Path.GetDirectoryName(path.TrimEnd('\\')); }
        catch (Exception ex) when (ex is ArgumentException or PathTooLongException) { return null; }
    }

    private void StartInstall()
    {
        if (Validation is not null) return;
        var options = new InstallOptions(Path.GetFullPath(_directory), DesktopShortcut, StartMenuShortcut,
            _shell.Args.Switches.Where(s => s.StartsWith("--", StringComparison.Ordinal) && !s.StartsWith("--mode=", StringComparison.Ordinal) && !s.StartsWith("--log=", StringComparison.Ordinal) && !s.Equals("--install-media-support", StringComparison.OrdinalIgnoreCase)).ToList(), InstallMediaSupport);
        var service = new InstallService(_shell.Payload!);
        InstallOutcome? outcome = null;
        var progress = new ProgressViewModel(_shell, "Installing Downbound", "This usually takes less than a minute.", InstallStages.All,
            async (p, ct) => outcome = await service.RunAsync(options, p, ct),
            () => _shell.Navigate(new CompleteViewModel(_shell, outcome!)));
        _shell.Navigate(progress);
        _ = progress.StartAsync();
    }
}

// ───────────────────────────── Installer · Screen 4 ─────────────────────────────

public sealed class CompleteViewModel : ObservableObject
{
    private readonly ShellViewModel _shell;
    private bool _launch = true;

    public CompleteViewModel(ShellViewModel shell, InstallOutcome outcome)
    {
        _shell = shell; Outcome = outcome;
        FinishCommand = new RelayCommand(Finish);
    }

    public InstallOutcome Outcome { get; }
    public string Title => Outcome.WasUpgrade ? "Downbound is up to date" : "Downbound is installed";
    public string Summary => $"Version {Product.Version} was installed to {Outcome.Directory}.";
    public bool LaunchApp
    {
        get => _launch || Outcome.InstallMediaSupport;
        set
        {
            if (Outcome.InstallMediaSupport && !value)
            {
                _launch = true;
                OnPropertyChanged();
                return;
            }
            Set(ref _launch, value);
        }
    }
    public RelayCommand FinishCommand { get; }

    private void Finish()
    {
        if (LaunchApp)
        {
            try { InstallService.LaunchApp(Outcome.ExecutablePath, Outcome.InstallMediaSupport); }
            catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException or FileNotFoundException)
            {
                SetupLog.Error("launch failed", ex);
                MessageBox.Show(Application.Current.MainWindow!, "Downbound could not be started: " + ex.Message, "Downbound Setup", MessageBoxButton.OK, MessageBoxImage.Warning);
            }
        }
        _shell.Exit(0);
    }
}

// ───────────────────────────── Uninstaller · Screen 1 ─────────────────────────────

public sealed class UninstallConfirmViewModel : ObservableObject
{
    private readonly ShellViewModel _shell;
    private bool _removeData;

    /// <param name="previewDirectory">Only set by the --capture verification mode; bypasses registry lookup.</param>
    public UninstallConfirmViewModel(ShellViewModel shell, string? previewDirectory = null)
    {
        _shell = shell;
        InstallDirectory = previewDirectory ?? UninstallService.LocateInstallDirectory(shell.Args);
        Existing = InstallationState.FindExisting();
        CancelCommand = new RelayCommand(() => _shell.Exit(1));
        UninstallCommand = new RelayCommand(Start, () => InstallDirectory is not null);
    }

    public string Title => "Uninstall Downbound?";
    public string? InstallDirectory { get; }
    public ExistingInstallation? Existing { get; }
    public string VersionLine => $"Version {Existing?.DisplayVersion ?? Product.Version}" + (InstallDirectory is null ? string.Empty : "  ·  " + InstallDirectory);
    public bool CanUninstall => InstallDirectory is not null;
    public string? LocateError => InstallDirectory is null ? "The Downbound installation folder could not be found. It may already have been removed." : null;
    public bool RemoveAppData
    {
        get => _removeData;
        set
        {
            if (!Set(ref _removeData, value)) return;
            OnPropertyChanged(nameof(WillRemove));
            OnPropertyChanged(nameof(WillKeep));
        }
    }

    private static readonly string[] AppFilesToRemove =
    {
        "Application files in the installation folder",
        "Desktop and Start Menu shortcuts",
        "Browser native-messaging registrations owned by this install",
        "The Add/Remove Programs entry",
        "Optional yt-dlp media tool",
    };
    public IReadOnlyList<string> WillRemove => RemoveAppData
        ? AppFilesToRemove.Append("Downbound history, settings, preferences and database").ToArray()
        : AppFilesToRemove;

    private static readonly string[] UserDataToKeep = new[]
    {
        "Download history", "Application settings and preferences", "Database files", "Downloaded files",
    };
    public IReadOnlyList<string> WillKeep => RemoveAppData ? new[] { "Downloaded files" } : UserDataToKeep;
    public string DataNote => "The optional yt-dlp media tool is always removed. Select this option to also remove your saved Downbound settings and download history. Downloaded files are kept.";

    public RelayCommand CancelCommand { get; }
    public RelayCommand UninstallCommand { get; }

    private void Start()
    {
        if (RemoveAppData)
        {
            var scope = $"\n\nThis deletes these Downbound data folders and their contents:\n{Product.UserDataDirectory}\n{Product.ProductDataDirectory}\n\nDownloaded files and the selected installation folder are not included.";
            var answer = MessageBox.Show(Application.Current.MainWindow!,
                "Remove Downbound's saved history, settings and database?" + scope,
                "Confirm Downbound data removal", MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No);
            if (answer != MessageBoxResult.Yes) return;
        }

        var options = new UninstallOptions(InstallDirectory!, RemoveAppData);
        var service = new UninstallService();
        var progress = new ProgressViewModel(_shell, "Uninstalling Downbound", RemoveAppData ? "Application and its data are being removed." : "Your downloads, history and settings are kept.",
            UninstallStages.All,
            (p, ct) => service.RunInteractiveAsync(options, p, ct),
            () => _shell.Navigate(new UninstallCompleteViewModel(_shell, RemoveAppData)));
        _shell.Navigate(progress);
        _ = progress.StartAsync();
    }
}

// ───────────────────────────── Uninstaller · Screen 3 ─────────────────────────────

public sealed class UninstallCompleteViewModel : ObservableObject
{
    private readonly ShellViewModel _shell;

    public UninstallCompleteViewModel(ShellViewModel shell, bool dataRemoved)
    {
        _shell = shell; DataRemoved = dataRemoved;
        FinishCommand = new RelayCommand(() => _shell.Exit(0));
    }

    public bool DataRemoved { get; }
    public string Title => "Downbound has been uninstalled.";
    public string Summary => DataRemoved
        ? "The application and its per-user data were removed."
        : "The application was removed. Your download history, settings and database were kept and will be picked up again if you reinstall.";
    public RelayCommand FinishCommand { get; }
}
