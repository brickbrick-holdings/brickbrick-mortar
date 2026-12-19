param([Parameter(Mandatory)][int]$OwnerProcess, [Parameter(Mandatory)][string]$Destination, [switch]$AcceptDefault)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MortarTestDialog {
 [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr dialog, int id);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string caption);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, int message, IntPtr w, string value);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, int message, IntPtr w, IntPtr l);
}
"@
$root = [Windows.Automation.AutomationElement]::RootElement
$owner = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,$OwnerProcess)
$deadline = [DateTime]::UtcNow.AddSeconds(20)
while ([DateTime]::UtcNow -lt $deadline) {
 foreach ($window in $root.FindAll([Windows.Automation.TreeScope]::Children,$owner)) {
  if ($window.Current.ClassName -ne '#32770') { continue }
  $dialog = [IntPtr]$window.Current.NativeWindowHandle
  $combo = [MortarTestDialog]::GetDlgItem($dialog,1148)
  $field = if ($combo -ne [IntPtr]::Zero) { [MortarTestDialog]::FindWindowEx($combo,[IntPtr]::Zero,'Edit',$null) } else { [IntPtr]::Zero }
  if ($field -eq [IntPtr]::Zero) {
   $candidate=$window.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.ClassName -eq 'Edit' -and ($_.Current.AutomationId -in @('1001','1148') -or $_.Current.Name -like 'File name*') } | Select-Object -First 1
   if ($candidate) { $field=[IntPtr]$candidate.Current.NativeWindowHandle }
  }
  $save=[MortarTestDialog]::GetDlgItem($dialog,1)
  if ($save -eq [IntPtr]::Zero) {
   $accept=$window.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition) | Where-Object {$_.Current.ClassName -eq 'Button' -and $_.Current.AutomationId -eq '1'} | Select-Object -First 1
   if ($accept) {$save=[IntPtr]$accept.Current.NativeWindowHandle}
  }
  if ($field -ne [IntPtr]::Zero -and $save -ne [IntPtr]::Zero) {
   if (!$AcceptDefault) {
     [void][MortarTestDialog]::SendMessage($field,12,[IntPtr]::Zero,$Destination)
   }
   if (![MortarTestDialog]::PostMessage($save,245,[IntPtr]::Zero,[IntPtr]::Zero)) { throw "Filename entered but Save failed" }
   exit 0
  }
 }
 Start-Sleep -Milliseconds 100
}
throw "Could not locate the filename field or accept button in Mortar's file dialog."
