# A small WinForms program in the style of late-1990s line-of-business software.
# It has a form, a results grid and a modal About box, and no other way in.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

$parts = @(
  @('B-100', 'Hex bolt', '420'),
  @('B-220', 'Carriage bolt', '75'),
  @('N-100', 'Hex nut', '1310'),
  @('W-050', 'Flat washer', '2200')
)

$form = New-Object System.Windows.Forms.Form -Property @{ Text = 'Stockroom'; Name = 'frmMain'; Width = 520; Height = 420 }

$menu = New-Object System.Windows.Forms.MenuStrip
$help = New-Object System.Windows.Forms.ToolStripMenuItem 'Help'
$about = New-Object System.Windows.Forms.ToolStripMenuItem 'About Stockroom'
$about.Add_Click({
  $box = New-Object System.Windows.Forms.Form -Property @{ Text = 'About'; Width = 260; Height = 140 }
  $box.Controls.Add((New-Object System.Windows.Forms.Label -Property @{ Name = 'lblVersion'; Text = 'Stockroom 3.1'; Left = 20; Top = 20; Width = 200 }))
  $ok = New-Object System.Windows.Forms.Button -Property @{ Name = 'btnOk'; Text = 'OK'; Left = 20; Top = 55; DialogResult = 'OK' }
  $box.Controls.Add($ok); $box.AcceptButton = $ok
  $box.ShowDialog($form) | Out-Null
})
$help.DropDownItems.Add($about) | Out-Null
$menu.Items.Add($help) | Out-Null

$name = New-Object System.Windows.Forms.TextBox -Property @{ Name = 'txtName'; Left = 20; Top = 40; Width = 240 }
$find = New-Object System.Windows.Forms.Button -Property @{ Name = 'btnFind'; Text = 'Find'; Left = 270; Top = 38 }
$quit = New-Object System.Windows.Forms.Button -Property @{ Name = 'btnQuit'; Text = 'Quit'; Left = 360; Top = 38 }
$grid = New-Object System.Windows.Forms.ListView -Property @{ Name = 'lstParts'; Left = 20; Top = 75; Width = 460; Height = 240; View = 'Details'; FullRowSelect = $true }
foreach ($column in 'Part', 'Name', 'Stock') { $grid.Columns.Add($column, 140) | Out-Null }
$status = New-Object System.Windows.Forms.Label -Property @{ Name = 'lblStatus'; Text = 'Ready'; Left = 20; Top = 325; Width = 460 }

$find.Add_Click({
  $grid.Items.Clear()
  foreach ($part in $parts | Where-Object { $_[1] -like "*$($name.Text)*" }) {
    $item = New-Object System.Windows.Forms.ListViewItem $part[0]
    $item.SubItems.Add($part[1]) | Out-Null; $item.SubItems.Add($part[2]) | Out-Null
    $grid.Items.Add($item) | Out-Null
  }
  $status.Text = "$($grid.Items.Count) parts found"
})
$quit.Add_Click({ $form.Close() })

$form.Controls.AddRange(@($name, $find, $quit, $grid, $status, $menu))
$form.MainMenuStrip = $menu
[System.Windows.Forms.Application]::Run($form)
