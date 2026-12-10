# Lumi uninstaller __LUMI_VERSION__. Shows what will be removed and asks first.
# Never deletes documents, Firefox profiles, or Cold Turkey.
param(
    [switch]$DryRun,
    [switch]$Yes,
    [switch]$RemoveOllama,
    [switch]$KeepOllama,
    [switch]$Silent,
    [string]$InstallRoot,
    [string]$ResultPath
)

$ErrorActionPreference = 'Stop'
$script:IsWin = ([Environment]::OSVersion.Platform -eq 'Win32NT')
$script:ProductName = 'Lumi'
$script:Model = 'gemma3:4b'
$script:NativeHostName = 'lumi_focus'
$script:ExtensionId = 'firefox-ctl@gabriel.local'

function Test-ForbiddenPath {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $true }
    $full = $Path
    try { $full = [System.IO.Path]::GetFullPath($Path) } catch { return $true }
    if ($full -match '\.\.') { return $true }
    $lower = $full.ToLowerInvariant()
    if ($lower -match 'cold[\s._-]*turkey') { return $true }
    if ($lower -match 'lumitabbridge') { return $true }
    $docs = @('Documents', 'Desktop', 'Downloads', 'Pictures', 'Videos', 'Music')
    foreach ($d in $docs) {
        if ($lower -match [regex]::Escape([System.IO.Path]::DirectorySeparatorChar + $d.ToLowerInvariant() + [System.IO.Path]::DirectorySeparatorChar)) {
            return $true
        }
    }
    if ($lower -match 'firefox[\\/]+profiles') { return $true }
    return $false
}

function Test-SafeInstallRoot {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
    if (Test-ForbiddenPath -Path $Path) { return $false }
    $full = [System.IO.Path]::GetFullPath($Path)
    if ($full.Length -lt 8) { return $false }
    $leaf = Split-Path -Leaf $full
    return ($leaf -eq 'Lumi')
}

function Test-SafeOllamaDir {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
    if (Test-ForbiddenPath -Path $Path) { return $false }
    $full = [System.IO.Path]::GetFullPath($Path)
    if ($full.Length -lt 8) { return $false }
    return ((Split-Path -Leaf $full) -eq 'Ollama')
}

function Get-DefaultInstallRoot {
    $base = $env:LOCALAPPDATA
    if (-not $base) { $base = Join-Path $HOME 'AppData/Local' }
    return (Join-Path $base 'Lumi')
}

function Get-StartMenuDir {
    $appData = $env:APPDATA
    if (-not $appData) { $appData = Join-Path $HOME 'AppData/Roaming' }
    return (Join-Path $appData 'Microsoft\Windows\Start Menu\Programs')
}

function Get-ShortcutNames {
    return @('Lumi Setup.lnk', 'Remove Lumi.lnk', 'Remove Lumi and Ollama.lnk', 'Uninstall Lumi.lnk')
}

function Read-InstallState {
    param([string]$Root)
    $path = Join-Path $Root 'install-state.json'
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    try {
        return (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json)
    } catch {
        return $null
    }
}

function New-PlanItem {
    param(
        [string]$Kind,
        [string]$Path,
        [string]$Description,
        [bool]$Present,
        [bool]$Optional = $false
    )
    $item = New-Object psobject
    Add-Member -InputObject $item -NotePropertyName Kind -NotePropertyValue $Kind
    Add-Member -InputObject $item -NotePropertyName Path -NotePropertyValue $Path
    Add-Member -InputObject $item -NotePropertyName Description -NotePropertyValue $Description
    Add-Member -InputObject $item -NotePropertyName Present -NotePropertyValue $Present
    Add-Member -InputObject $item -NotePropertyName Optional -NotePropertyValue $Optional
    return $item
}

function Get-LumiUninstallPlan {
    param(
        [string]$Root,
        [switch]$OfferOllama
    )
    $items = New-Object System.Collections.Generic.List[object]
    if (Test-SafeInstallRoot -Path $Root) {
        $items.Add((New-PlanItem -Kind 'tree' -Path $Root -Description 'Lumi helper files on this computer' -Present (Test-Path -LiteralPath $Root)))
    }
    $programs = Get-StartMenuDir
    foreach ($name in (Get-ShortcutNames)) {
        $p = Join-Path $programs $name
        $items.Add((New-PlanItem -Kind 'file' -Path $p -Description ("Start menu shortcut: " + $name) -Present (Test-Path -LiteralPath $p)))
    }
    $items.Add((New-PlanItem -Kind 'native' -Path $script:NativeHostName -Description 'Firefox native-host registration' -Present $false))
    $items.Add((New-PlanItem -Kind 'origins' -Path 'OLLAMA_ORIGINS' -Description "Lumi's OLLAMA_ORIGINS setting, if it was added" -Present $false))
    $items.Add((New-PlanItem -Kind 'model' -Path $script:Model -Description ("The Gemma model Lumi uses (" + $script:Model + "), if it is present") -Present $false))
    $state = Read-InstallState -Root $Root
    $ollamaDir = ''
    $ollamaByLumi = $false
    if ($state -and $state.PSObject.Properties.Name -contains 'ollamaInstalledByLumi') {
        $ollamaByLumi = [bool]$state.ollamaInstalledByLumi
    }
    if ($state -and $state.PSObject.Properties.Name -contains 'ollamaProgramDir') {
        $ollamaDir = [string]$state.ollamaProgramDir
    }
    if ($OfferOllama -and $ollamaByLumi -and (Test-SafeOllamaDir -Path $ollamaDir)) {
        $items.Add((New-PlanItem -Kind 'ollama' -Path $ollamaDir -Description 'Ollama (only if you choose to remove it; Lumi installed it)' -Present (Test-Path -LiteralPath $ollamaDir) -Optional $true))
    }
    return @{
        Items = $items
        State = $state
        OllamaDir = $ollamaDir
        OllamaByLumi = $ollamaByLumi
        Root = $Root
    }
}

function Write-Plan {
    param($Plan)
    Write-Output 'This will remove:'
    foreach ($item in $Plan.Items) {
        if ($item.Kind -eq 'ollama') {
            Write-Output ('  - ' + $item.Description)
        } elseif ($item.Present -or $item.Kind -in @('native', 'origins', 'model')) {
            Write-Output ('  - ' + $item.Description)
        }
    }
    Write-Output ''
    Write-Output 'Left alone: your documents, your Firefox profile, and Cold Turkey.'
    Write-Output 'The Firefox add-on is removed in about:addons after this finishes.'
}

function Remove-AllowedFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $true }
    if (Test-ForbiddenPath -Path $Path) { return $false }
    Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    return -not (Test-Path -LiteralPath $Path)
}

function Remove-AllowedTree {
    param([string]$Path)
    if (-not (Test-SafeInstallRoot -Path $Path) -and -not (Test-SafeOllamaDir -Path $Path)) { return $false }
    if (-not (Test-Path -LiteralPath $Path)) { return $true }
    $attempt = 0
    while ($attempt -lt 4) {
        $attempt += 1
        try {
            Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
            return $true
        } catch {
            Start-Sleep -Milliseconds 200
        }
    }
    return -not (Test-Path -LiteralPath $Path)
}

function Invoke-LumiUninstallApply {
    param(
        $Plan,
        [bool]$DoRemoveOllama
    )
    $root = $Plan.Root
    $state = $Plan.State
    $warnings = New-Object System.Collections.Generic.List[string]

    if ($script:IsWin -and $state -and $state.PSObject.Properties.Name -contains 'backendPid') {
        $idValue = 0
        if ([int]::TryParse([string]$state.backendPid, [ref]$idValue) -and $idValue -gt 0) {
            $alive = Get-Process -Id $idValue -ErrorAction SilentlyContinue
            if ($alive) {
                Stop-Process -Id $idValue -Force -ErrorAction SilentlyContinue
            }
        }
    }

    if ($script:IsWin -and $state -and $state.PSObject.Properties.Name -contains 'originsSaved' -and $state.originsSaved) {
        $previous = ''
        if ($state.PSObject.Properties.Name -contains 'previousOllamaOrigins' -and $state.previousOllamaOrigins) {
            $previous = [string]$state.previousOllamaOrigins
        }
        try {
            if ([string]::IsNullOrEmpty($previous)) {
                [Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', $null, 'User')
            } else {
                [Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', $previous, 'User')
            }
        } catch {
            $warnings.Add('Could not restore OLLAMA_ORIGINS.')
        }
    }

    if ($script:IsWin) {
        foreach ($name in @($script:NativeHostName, 'firefox_ctl')) {
            $leaf = 'HKCU:\Software\Mozilla\NativeMessagingHosts\' + $name
            if (Test-Path -LiteralPath $leaf) {
                Remove-Item -LiteralPath $leaf -Force -ErrorAction SilentlyContinue
            }
        }
    }

    $programs = Get-StartMenuDir
    foreach ($name in (Get-ShortcutNames)) {
        $p = Join-Path $programs $name
        if (Test-Path -LiteralPath $p) {
            if (Test-ForbiddenPath -Path $p) { continue }
            if ((Split-Path -Leaf $p) -notlike '*.lnk') { continue }
            Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
        }
    }

    $ollamaExe = $null
    if ($Plan.OllamaDir -and (Test-SafeOllamaDir -Path $Plan.OllamaDir)) {
        $candidate = Join-Path $Plan.OllamaDir 'ollama.exe'
        if (Test-Path -LiteralPath $candidate) { $ollamaExe = $candidate }
    }
    if ($ollamaExe) {
        try {
            & $ollamaExe rm $script:Model 2>$null | Out-Null
        } catch { }
    }

    if ($DoRemoveOllama -and $Plan.OllamaByLumi -and (Test-SafeOllamaDir -Path $Plan.OllamaDir)) {
        if ($script:IsWin) {
            Get-Process -Name 'ollama','Ollama' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
            $unins = Join-Path $Plan.OllamaDir 'unins000.exe'
            if (Test-Path -LiteralPath $unins) {
                try {
                    Start-Process -FilePath $unins -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') -Wait -WindowStyle Hidden
                } catch { }
            }
        }
        if (Test-Path -LiteralPath $Plan.OllamaDir) {
            [void](Remove-AllowedTree -Path $Plan.OllamaDir)
        }
    }

    $removed = $true
    if (Test-SafeInstallRoot -Path $root -and (Test-Path -LiteralPath $root)) {
        $removed = Remove-AllowedTree -Path $root
        if (-not $removed) { $warnings.Add('Close Firefox, then run Uninstall Lumi again.') }
    }

    return @{
        Ok = [bool]$removed
        Warning = (($warnings | Where-Object { $_ }) -join ' ')
        Message = $(if ($removed) { 'Lumi has been removed. To remove the Firefox add-on, open about:addons in Firefox, find Lumi Focus, and click Remove.' } else { ($warnings -join ' ') })
    }
}

function Show-UninstallWindow {
    param($Plan, [bool]$CanOfferOllama)
    if (-not $script:IsWin) { return 'cancel' }
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()

    $bg = [System.Drawing.Color]::FromArgb(255, 30, 34, 42)
    $cream = [System.Drawing.Color]::FromArgb(255, 229, 233, 240)
    $sage = [System.Drawing.Color]::FromArgb(255, 163, 190, 140)
    $blue = [System.Drawing.Color]::FromArgb(255, 106, 140, 175)
    $mute = [System.Drawing.Color]::FromArgb(255, 166, 174, 189)

    $choice = 'cancel'
    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'Uninstall Lumi'
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.ShowInTaskbar = $true
    $form.ClientSize = New-Object System.Drawing.Size(640, 500)
    $form.BackColor = $bg
    $form.ForeColor = $cream

    $brand = New-Object System.Windows.Forms.Label
    $brand.Text = 'Lumi'
    $brand.Font = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Regular)
    $brand.ForeColor = $sage
    $brand.TextAlign = 'MiddleCenter'
    $brand.SetBounds(0, 24, 640, 24)
    $form.Controls.Add($brand)

    $heading = New-Object System.Windows.Forms.Label
    $heading.Text = 'Remove Lumi?'
    $heading.Font = New-Object System.Drawing.Font('Segoe UI', 18, [System.Drawing.FontStyle]::Regular)
    $heading.ForeColor = $cream
    $heading.TextAlign = 'MiddleCenter'
    $heading.SetBounds(40, 64, 560, 40)
    $form.Controls.Add($heading)

    $body = New-Object System.Windows.Forms.Label
    $lines = New-Object System.Collections.Generic.List[string]
    [void]$lines.Add('This will remove:')
    foreach ($item in $Plan.Items) {
        if ($item.Kind -eq 'ollama') { continue }
        if ($item.Present -or $item.Kind -in @('native', 'origins', 'model')) {
            [void]$lines.Add('  • ' + $item.Description)
        }
    }
    [void]$lines.Add('')
    [void]$lines.Add('Your documents, Firefox profile, and Cold Turkey are left alone.')
    [void]$lines.Add('The Firefox add-on is removed in about:addons afterward.')
    $body.Text = [string]::Join([Environment]::NewLine, $lines)
    $body.Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Regular)
    $body.ForeColor = $mute
    $body.TextAlign = 'TopCenter'
    $body.SetBounds(50, 114, 540, 230)
    $form.Controls.Add($body)

    $box = $null
    if ($CanOfferOllama) {
        $box = New-Object System.Windows.Forms.CheckBox
        $box.Text = 'Also remove Ollama (Lumi installed it)'
        $box.Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Regular)
        $box.ForeColor = $cream
        $box.BackColor = $bg
        $box.SetBounds(170, 350, 320, 28)
        if ($RemoveOllama -and -not $KeepOllama) { $box.Checked = $true }
        $form.Controls.Add($box)
    }

    $remove = New-Object System.Windows.Forms.Button
    $remove.Text = 'Remove Lumi'
    $remove.Font = New-Object System.Drawing.Font('Segoe UI', 11, [System.Drawing.FontStyle]::Regular)
    $remove.BackColor = $blue
    $remove.ForeColor = $cream
    $remove.FlatStyle = 'Flat'
    $remove.FlatAppearance.BorderSize = 0
    $remove.SetBounds(140, 410, 170, 42)
    $remove.Add_Click({
        $script:UiChoice = 'remove'
        if ($box -and $box.Checked) { $script:UiChoice = 'remove-all' }
        $form.Close()
    })
    $form.Controls.Add($remove)
    $form.AcceptButton = $remove

    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = 'Not now'
    $cancel.Font = New-Object System.Drawing.Font('Segoe UI', 11, [System.Drawing.FontStyle]::Regular)
    $cancel.BackColor = $bg
    $cancel.ForeColor = $sage
    $cancel.FlatStyle = 'Flat'
    $cancel.FlatAppearance.BorderColor = $sage
    $cancel.SetBounds(330, 410, 170, 42)
    $cancel.Add_Click({ $script:UiChoice = 'cancel'; $form.Close() })
    $form.Controls.Add($cancel)
    $form.CancelButton = $cancel

    $script:UiChoice = 'cancel'
    [void]$form.ShowDialog()
    $form.Dispose()
    return $script:UiChoice
}

if (-not $InstallRoot) { $InstallRoot = Get-DefaultInstallRoot }
if (-not (Test-SafeInstallRoot -Path $InstallRoot)) {
    Write-Output 'The Lumi folder path was not recognized, so nothing was changed.'
    if ($ResultPath) {
        $json = @{ ok = $false; action = 'uninstall'; message = 'The Lumi folder path was not recognized, so nothing was changed.' } | ConvertTo-Json
        Set-Content -LiteralPath $ResultPath -Value $json -Encoding UTF8
    }
    exit 1
}

$offerOllama = $true
$plan = Get-LumiUninstallPlan -Root $InstallRoot -OfferOllama:$offerOllama

if ($DryRun) {
    Write-Output 'dry-run: would remove the Lumi folder under LocalAppData, if the leaf name is Lumi'
    Write-Output 'dry-run: would remove Start menu shortcuts for Lumi Setup, Remove Lumi, Remove Lumi and Ollama, and Uninstall Lumi'
    Write-Output 'dry-run: would unregister the Firefox native host lumi_focus'
    Write-Output 'dry-run: would restore OLLAMA_ORIGINS if Lumi saved a previous value'
    Write-Output 'dry-run: would run: ollama rm gemma3:4b (only that model, never other models)'
    Write-Output 'dry-run: would ask before removing Ollama, and only if Lumi installed it'
    Write-Output 'dry-run: would not touch documents, Firefox profiles, Cold Turkey, or Lumi Tab Guard'
    Write-Output 'dry-run: the Firefox add-on is removed by you in about:addons'
    Write-Plan -Plan $plan
    Write-Output 'Lumi uninstall dry-run complete.'
    exit 0
}

$doOllama = $false
if ($KeepOllama) {
    $doOllama = $false
} elseif ($RemoveOllama -and $plan.OllamaByLumi) {
    $doOllama = $true
}

$confirmed = [bool]$Yes
if (-not $confirmed -and -not $Silent -and $script:IsWin) {
    $choice = Show-UninstallWindow -Plan $plan -CanOfferOllama:($plan.OllamaByLumi)
    if ($choice -eq 'cancel') {
        Write-Output 'Nothing was changed.'
        exit 0
    }
    $confirmed = $true
    if ($choice -eq 'remove-all') { $doOllama = $true }
    if ($choice -eq 'remove') { $doOllama = $false }
} elseif (-not $confirmed) {
    Write-Plan -Plan $plan
    Write-Output 'Run with -Yes to confirm, or open Uninstall Lumi on Windows.'
    exit 1
}

$result = Invoke-LumiUninstallApply -Plan $plan -DoRemoveOllama:$doOllama
Write-Output $result.Message
if ($ResultPath) {
    $payload = @{
        ok = [bool]$result.Ok
        action = 'uninstall'
        message = [string]$result.Message
        warning = [string]$result.Warning
    } | ConvertTo-Json
    $dir = Split-Path -Parent $ResultPath
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
    }
    Set-Content -LiteralPath $ResultPath -Value $payload -Encoding UTF8
}
if ($result.Ok) { exit 0 }
exit 1
