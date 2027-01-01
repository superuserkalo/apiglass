# Windows desktop driver. Reads one JSON request on stdin, prints one JSON reply.
# Uses UI Automation, which ships with Windows and also covers old Win32, WinForms and VB6 controls.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms

# Classic Win32, WinForms and VB6 controls need adapters, or each one is an anonymous pane. .NET loads
# them by looking at which assembly called it, and crashes on a caller without one. PowerShell code is
# such a caller, so the first call is made from a compiled class.
Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes -TypeDefinition @'
public static class ApiglassAdapters {
  // Inlined, this method would disappear from the call stack, and with it the assembly being looked for.
  [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
  public static void Load() {
    System.Windows.Automation.ClientSettings.RegisterClientSideProviders(
      new System.Windows.Automation.ClientSideProviderDescription[0]);
  }
}
'@
[ApiglassAdapters]::Load()

$AE = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]
$All = [System.Windows.Automation.Condition]::TrueCondition
$Walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Fail($kind, $message) {
  $e = [System.Exception]::new($message); $e.Data['kind'] = $kind; throw $e
}
function RoleOf($el) { $el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '' | ForEach-Object { $_.ToLower() } }
function Pattern($el, $type) {
  $p = $null
  if ($el.TryGetCurrentPattern($type::Pattern, [ref]$p)) { return $p }
  return $null
}
function ReadValue($el) {
  $v = Pattern $el ([System.Windows.Automation.ValuePattern])
  if ($v) { return $v.Current.Value }
  $t = Pattern $el ([System.Windows.Automation.TextPattern])
  if ($t) { return $t.DocumentRange.GetText(-1) }
  $c = Pattern $el ([System.Windows.Automation.TogglePattern])
  if ($c) { return [string]$c.Current.ToggleState }
  return $el.Current.Name
}

# An exact title wins over a longer one, so "Ledger" does not pick up "Ledger - Notepad" or the console
# that started the program.
function FindWindow($app) {
  $windows = @($AE::RootElement.FindAll($Scope::Children, $All))
  foreach ($pattern in @($app.title, "$($app.title)*", "*$($app.title)*")) {
    foreach ($w in $windows) {
      if ($w.Current.Name -like $pattern -and $w.Current.ClassName -notin 'ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS') { return $w }
    }
  }
  return $null
}
function Connect($app, $launch) {
  if (-not $app) { Fail 'failed' 'This recipe does not name a Windows program.' }
  $w = FindWindow $app
  if (-not $w -and $launch -and $app.exe) {
    if ($app.args) { Start-Process -FilePath $app.exe -ArgumentList $app.args | Out-Null } else { Start-Process -FilePath $app.exe | Out-Null }
    for ($i = 0; $i -lt 100 -and -not $w; $i++) { Start-Sleep -Milliseconds 200; $w = FindWindow $app }
  }
  if (-not $w) { Fail 'not_running' "No window titled '$($app.title)' is open." }
  return $w
}
# The program's window plus any dialogs it has opened, dialogs first.
function Roots($w) {
  $id = $w.Current.ProcessId
  $cond = [System.Windows.Automation.PropertyCondition]::new($AE::ProcessIdProperty, $id)
  $roots = @($AE::RootElement.FindAll($Scope::Children, $cond))
  $owned = @($w.FindAll($Scope::Children, [System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)))
  return $owned + @($roots | Where-Object { $_ -ne $w }) + @($w)
}
function Matches($el, $want) {
  if ($want.role -and (RoleOf $el) -ne $want.role.ToLower()) { return $false }
  if ($want.id -and $el.Current.AutomationId -ne $want.id) { return $false }
  if ($want.name -and $el.Current.Name -ne $want.name) { return $false }
  return $true
}
function Find($w, $want) {
  $skip = if ($want.index) { [int]$want.index } else { 0 }
  foreach ($root in (Roots $w)) {
    foreach ($el in $root.FindAll($Scope::Subtree, $All)) {
      if (Matches $el $want) { if ($skip -eq 0) { return $el }; $skip-- }
    }
  }
  return $null
}
function Show($want) { ($want.PSObject.Properties | ForEach-Object { "$($_.Name) `"$($_.Value)`"" }) -join ', ' }
function Need($w, $want, $timeout = 5000) {
  $end = (Get-Date).AddMilliseconds($timeout)
  while ($true) {
    $el = Find $w $want
    if ($el) { return $el }
    if ((Get-Date) -gt $end) { Fail 'not_found' "No control with $(Show $want)." }
    Start-Sleep -Milliseconds 100
  }
}
# A button that opens a modal dialog does not return until the dialog closes, so do not wait for it.
function InvokeDetached($pattern) {
  $shell = [powershell]::Create().AddScript({ param($p) $p.Invoke() }).AddArgument($pattern)
  $shell.BeginInvoke().AsyncWaitHandle.WaitOne(1500) | Out-Null
}
function Press($el, $want) {
  $p = Pattern $el ([System.Windows.Automation.InvokePattern]); if ($p) { InvokeDetached $p; return }
  $p = Pattern $el ([System.Windows.Automation.SelectionItemPattern]); if ($p) { $p.Select(); return }
  $p = Pattern $el ([System.Windows.Automation.TogglePattern]); if ($p) { $p.Toggle(); return }
  $p = Pattern $el ([System.Windows.Automation.ExpandCollapsePattern]); if ($p) { $p.Expand(); return }
  Fail 'failed' "The control with $(Show $want) cannot be clicked."
}
function SetText($el, $value, $want) {
  $p = Pattern $el ([System.Windows.Automation.ValuePattern])
  if (-not $p -or $p.Current.IsReadOnly) { Fail 'failed' "The control with $(Show $want) does not accept text." }
  $p.SetValue([string]$value)
}
function SendKeysTo($w, $combo) {
  $map = @{ ctrl = '^'; control = '^'; alt = '%'; shift = '+'; enter = '{ENTER}'; return = '{ENTER}'; tab = '{TAB}'; escape = '{ESC}'; esc = '{ESC}'; delete = '{DEL}'; up = '{UP}'; down = '{DOWN}'; left = '{LEFT}'; right = '{RIGHT}'; space = ' ' }
  $out = ''
  foreach ($part in $combo.ToLower().Split('+')) {
    if ($map.ContainsKey($part)) { $out += $map[$part] } elseif ($part -match '^f\d+$') { $out += "{$($part.ToUpper())}" } else { $out += $part }
  }
  $w.SetFocus()
  [System.Windows.Forms.SendKeys]::SendWait($out)
}
function Menu($w, $path) {
  for ($i = 0; $i -lt $path.Count; $i++) {
    $item = Need $w ([pscustomobject]@{ role = 'menuitem'; name = $path[$i] }) 3000
    if ($i -lt $path.Count - 1) {
      $p = Pattern $item ([System.Windows.Automation.ExpandCollapsePattern])
      if ($p) { $p.Expand() } else { Press $item @{ name = $path[$i] } }
      Start-Sleep -Milliseconds 150
    } else { Press $item ([pscustomobject]@{ name = $path[$i] }) }
  }
}
function ReadTable($el) {
  $grid = Pattern $el ([System.Windows.Automation.GridPattern])
  if (-not $grid) { Fail 'failed' 'This control is not a table.' }
  $headers = @()
  $table = Pattern $el ([System.Windows.Automation.TablePattern])
  if ($table) { $headers = @($table.Current.GetColumnHeaders() | ForEach-Object { $_.Current.Name }) }
  $rows = @()
  for ($r = 0; $r -lt $grid.Current.RowCount; $r++) {
    $row = [ordered]@{}
    for ($c = 0; $c -lt $grid.Current.ColumnCount; $c++) {
      $name = if ($headers.Count -gt $c -and $headers[$c]) { $headers[$c] } else { "column$($c + 1)" }
      $row[$name] = [string](ReadValue $grid.GetItem($r, $c))
    }
    $rows += [pscustomobject]$row
  }
  return , $rows
}
function Tree($el, $depth, $values) {
  $node = [ordered]@{ role = (RoleOf $el) }
  if ($el.Current.Name) { $node.name = $el.Current.Name }
  if ($el.Current.AutomationId) { $node.id = $el.Current.AutomationId }
  if ($values) { $node.value = [string](ReadValue $el) }
  if ($depth -gt 0) {
    $children = @(); $child = $Walker.GetFirstChild($el)
    while ($child) { $children += , (Tree $child ($depth - 1) $values); $child = $Walker.GetNextSibling($child) }
    if ($children.Count) { $node.children = $children }
  }
  return $node
}

try {
  $reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))
  $request = $reader.ReadToEnd() | ConvertFrom-Json
  $app = $request.app.windows
  if ($request.action -eq 'tree') {
    $w = Connect $app $false
    $reply = @{ ok = $true; tree = @(Tree $w $request.depth $request.values) }
  } else {
    $launch = [bool]($request.steps | Where-Object { $_.launch })
    $w = Connect $app $launch
    $outputs = [ordered]@{}
    foreach ($step in $request.steps) {
      if ($step.menu) { Menu $w @($step.menu) }
      elseif ($step.click) { Press (Need $w $step.click) $step.click }
      elseif ($step.set) { SetText (Need $w $step.set) $step.value $step.set }
      elseif ($step.keys) { SendKeysTo $w $step.keys }
      elseif ($step.wait) { $t = if ($step.timeoutMs) { $step.timeoutMs } else { 10000 }; Need $w $step.wait $t | Out-Null }
      elseif ($step.read) { $outputs[$step.as] = [string](ReadValue (Need $w $step.read)) }
      elseif ($step.readTable) { $outputs[$step.as] = @(ReadTable (Need $w $step.readTable)) }
      Start-Sleep -Milliseconds 30
    }
    $reply = @{ ok = $true; outputs = $outputs }
  }
} catch {
  $kind = $_.Exception.Data['kind']; if (-not $kind) { $kind = 'failed' }
  $reply = @{ ok = $false; kind = $kind; message = $_.Exception.Message }
}
ConvertTo-Json $reply -Depth 60 -Compress
