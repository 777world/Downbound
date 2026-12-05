using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Downbound.Setup.Core;
using Downbound.Setup.Mvvm;
using Downbound.Setup.ViewModels;

namespace Downbound.Setup.Views;

/// <summary>
/// Verification mode: <c>Downbound Setup.exe --capture "dir"</c>.
/// Shows the real shell window, navigates through every installer and uninstaller
/// page and renders each one at 100 / 125 / 150 / 200 % into PNG files. CI checks
/// the output dimensions and theme; humans review the images. No engine is run and
/// nothing is written outside the capture directory.
/// </summary>
public static class UiCapture
{
    private static readonly double[] Scales = { 1.0, 1.25, 1.5, 2.0 };

    public static async Task RunAsync(string directory, CommandLine args, Payload? payload)
    {
        Directory.CreateDirectory(directory);
        var shell = new ShellViewModel(SetupRole.Installer, args, payload);
        var window = new ShellWindow { DataContext = shell, WindowStartupLocation = WindowStartupLocation.Manual, Left = -10000, Top = -10000, ShowActivated = false, ShowInTaskbar = false };
        window.Show();
        try
        {
            foreach (var (name, page) in Pages(shell, payload))
            {
                shell.Navigate(page);
                await Settle();
                // Every page with the animated mark is captured mid-animation, as a
                // user sees it in an active window, not on the blank first frame.
                if (name is "install-welcome" or "uninstall-confirm" or "uninstall-progress" or "uninstall-complete")
                    await CaptureAnimationAsync(window, directory, name);
                foreach (var scale in Scales)
                    Render(window, Path.Combine(directory, $"{name}-{(int)(scale * 100)}.png"), scale);
            }
        }
        finally
        {
            window.Close();
        }
        SetupLog.Info($"captured {Pages(shell, payload).Count() * Scales.Length} images to {directory}");
    }

    private static async Task CaptureAnimationAsync(Window window, string directory, string pageName)
    {
        var animation = FindAnimation(window) ?? throw new InvalidOperationException("The welcome animation control is missing.");
        var frames = Directory.CreateDirectory(Path.Combine(directory, pageName, "animation")).FullName;
        animation.StartCapturePreview();
        await Task.Delay(220);
        Render(window, Path.Combine(frames, "before.png"), 1);
        await Task.Delay(1000);
        Render(window, Path.Combine(frames, "during.png"), 1);
    }

    private static AnimatedGifImage? FindAnimation(DependencyObject node)
    {
        if (node is AnimatedGifImage image) return image;
        for (var index = 0; index < VisualTreeHelper.GetChildrenCount(node); index++)
            if (FindAnimation(VisualTreeHelper.GetChild(node, index)) is { } child) return child;
        return null;
    }

    private static IEnumerable<(string Name, ObservableObject Page)> Pages(ShellViewModel shell, Payload? payload)
    {
        var welcome = new WelcomeViewModel(shell);
        if (welcome.IsDowngrade &&
            (welcome.InstallCommand.CanExecute(null) ||
             welcome.PayloadError?.Contains("downgrade", StringComparison.OrdinalIgnoreCase) != true))
            throw new InvalidOperationException("The installer did not block a downgrade over the existing newer Downbound version.");
        yield return ("install-welcome", welcome);
        yield return ("install-options", new OptionsViewModel(shell));

        var installProgress = new ProgressViewModel(shell, "Installing Downbound", "This usually takes less than a minute.", InstallStages.All, (_, _) => new TaskCompletionSource().Task, () => { });
        installProgress.SeedPreview("Extracting files…", true, 0,
            (InstallStages.Prepare, StageState.Done, "Verified"),
            (InstallStages.Detect, StageState.Done, "Fresh installation"),
            (InstallStages.Files, StageState.Active, null));
        yield return ("install-progress", installProgress);

        yield return ("install-complete", new CompleteViewModel(shell, new InstallOutcome(Product.DefaultInstallDirectory, Path.Combine(Product.DefaultInstallDirectory, Product.ExecutableName), false, TimeSpan.FromSeconds(31))));

        yield return ("uninstall-confirm", new UninstallConfirmViewModel(shell, Product.DefaultInstallDirectory));

        var uninstallProgress = new ProgressViewModel(shell, "Uninstalling Downbound", "Your downloads, history and settings are kept.", UninstallStages.All, (_, _) => new TaskCompletionSource().Task, () => { });
        uninstallProgress.SeedPreview("Removing files from " + Product.DefaultInstallDirectory, true, 0,
            (UninstallStages.Close, StageState.Done, "Not running"),
            (UninstallStages.Browser, StageState.Done, "Registrations removed"),
            (UninstallStages.Files, StageState.Active, null),
            (UninstallStages.Data, StageState.Skipped, "Kept"));
        yield return ("uninstall-progress", uninstallProgress);

        yield return ("uninstall-complete", new UninstallCompleteViewModel(shell, false));
    }

    private static async Task Settle()
    {
        for (var i = 0; i < 3; i++)
            await Application.Current.Dispatcher.InvokeAsync(() => { }, System.Windows.Threading.DispatcherPriority.ApplicationIdle);
        await Task.Delay(120);
    }

    private static void Render(Window window, string file, double scale)
    {
        var root = (FrameworkElement)window.Content;
        var width = (int)Math.Round(root.ActualWidth * scale);
        var height = (int)Math.Round(root.ActualHeight * scale);
        var bitmap = new RenderTargetBitmap(width, height, 96 * scale, 96 * scale, PixelFormats.Pbgra32);
        bitmap.Render(root);
        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var fs = File.Create(file);
        encoder.Save(fs);
    }

}
