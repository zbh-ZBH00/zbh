param([Parameter(Mandatory=$true)][string]$WindowMarker)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class RailForeground {
  delegate bool EnumProc(IntPtr window, IntPtr param);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr param);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool FlashWindow(IntPtr window, bool invert);
  public static string Show(string marker) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((window, param) => {
      var text = new StringBuilder(1024); GetWindowText(window, text, text.Capacity);
      if (text.ToString().Contains(marker)) { found = window; return false; }
      return true;
    }, IntPtr.Zero);
    if (found == IntPtr.Zero) return "missing";
    ShowWindowAsync(found, 9); SetForegroundWindow(found);
    if (GetForegroundWindow() == found) return "focused";
    FlashWindow(found, true); return "visible";
  }
}
'@
[RailForeground]::Show($WindowMarker)
