param([Parameter(Mandatory)][int]$OwnerProcess,[Parameter(Mandatory)][string]$Button)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MortarCloseDialog {
    private delegate bool Visitor(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Visitor action, IntPtr state);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window,StringBuilder text,int length);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window,uint message,IntPtr w,IntPtr l);
    public static IntPtr Find(uint pid){
        IntPtr result=IntPtr.Zero;
        EnumWindows(delegate(IntPtr window,IntPtr state){
            uint owner; GetWindowThreadProcessId(window,out owner); if(owner!=pid)return true;
            var title=new StringBuilder(128); GetWindowText(window,title,title.Capacity);
            if(title.ToString()!="Quit Mortar?")return true;
            result=window;return false;
        },IntPtr.Zero);return result;
    }
    public static bool Click(IntPtr dialog,int id){return PostMessage(dialog,0x400+102,(IntPtr)id,IntPtr.Zero);}
}
"@
$walker=[Windows.Automation.TreeWalker]::RawViewWalker
function Find-Button($element) {
  if($element.Current.AutomationId -match '^CommandButton_(\d+)$'){
    $id=[int]$Matches[1]
    [void]$labels.Add($element.Current.Name)
    if($element.Current.Name -eq $Button){return $id}
  }
  $child=$walker.GetFirstChild($element)
  while($child){$result=Find-Button $child; if($result){return $result};$child=$walker.GetNextSibling($child)}
}
$labels=[Collections.Generic.HashSet[string]]::new()
$deadline=[DateTime]::UtcNow.AddSeconds(8)
while([DateTime]::UtcNow -lt $deadline){
  $dialog=[MortarCloseDialog]::Find($OwnerProcess)
  if($dialog -ne [IntPtr]::Zero){
    $id=Find-Button ([Windows.Automation.AutomationElement]::FromHandle($dialog))
    if($id -and [MortarCloseDialog]::Click($dialog,$id)){return}
  }
  Start-Sleep -Milliseconds 80
}
throw "Missing expected button '$Button' in the QA process's Quit Mortar dialog. Observed: $($labels -join ', ')"
