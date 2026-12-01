$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class DownboundWindow {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint owner);
  public static IntPtr[] Visible() {
    var list = new List<IntPtr>();
    EnumWindows((h,l) => { if (IsWindowVisible(h)) list.Add(h); return true; },IntPtr.Zero);
    return list.ToArray();
  }
}
'@
$exe = [IO.Path]::GetFullPath($env:DOWNBOUND_SETUP_BROWSER)
$page = $env:DOWNBOUND_SETUP_PAGE
$allowed = @('chrome://extensions/','brave://extensions/','vivaldi://extensions/','opera://extensions/','edge://extensions/')
if ($page -notin $allowed) { throw 'Unsupported extension manager address' }
$before = @([DownboundWindow]::Visible())
$arguments = @('--new-window','about:blank')
Start-Process -FilePath $exe -ArgumentList $arguments | Out-Null
function Result([bool]$confirmed) {
  @{opened=$true;navigationConfirmed=$confirmed;page=$page} | ConvertTo-Json -Compress
}
function IsTarget([IntPtr]$window) {
  if ($window -eq [IntPtr]::Zero -or $window -in $before) { return $false }
  $ownerId = [uint32]0
  [DownboundWindow]::GetWindowThreadProcessId($window,[ref]$ownerId) | Out-Null
  try {
    $owner = Get-Process -Id $ownerId -ErrorAction Stop
    return [string]::Equals($owner.Path,$exe,[StringComparison]::OrdinalIgnoreCase)
  } catch { return $false }
}
$condition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ClassNameProperty,'OmniboxViewViews')
$deadline = [DateTime]::UtcNow.AddSeconds(7)
while ([DateTime]::UtcNow -lt $deadline) {
  $window = [DownboundWindow]::GetForegroundWindow()
  if (IsTarget $window) {
    try {
      $root = [Windows.Automation.AutomationElement]::FromHandle($window)
      $bar = $root.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
      if ($bar -and $bar.Current.IsEnabled -and $bar.Current.IsKeyboardFocusable) {
        $bar.SetFocus()
        $pattern = $bar.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
        if ($pattern.Current.IsReadOnly) { Result $false; return }
        if ([DownboundWindow]::GetForegroundWindow() -ne $window -or -not $bar.Current.HasKeyboardFocus) { Result $false; return }
        $pattern.SetValue($page)
        if ([DownboundWindow]::GetForegroundWindow() -ne $window -or -not $bar.Current.HasKeyboardFocus) { Result $false; return }
        [Windows.Forms.SendKeys]::SendWait('{ENTER}')
        # Never claim successful navigation from a process spawn alone.
        for ($i=0;$i -lt 15;$i++) {
          Start-Sleep -Milliseconds 150
          if ([DownboundWindow]::GetForegroundWindow() -ne $window) { Result $false; return }
          $current = $root.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
          if (!$current) { continue }
          $value = $current.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value
          if (-not $current.Current.HasKeyboardFocus -and ($value -eq $page -or $value -eq $page.TrimEnd('/') -or ($page -eq 'chrome://extensions/' -and $value.TrimEnd('/') -eq 'helium://extensions'))) {
            Result $true; return
          }
        }
        Result $false; return
      }
    } catch { Result $false; return }
  }
  Start-Sleep -Milliseconds 200
}
Result $false
