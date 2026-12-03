function Get-LumiAssetVersion {
    # "lumi-focus-2.0.1-signed.xpi" -> 2.0.1. Returns $null when the name has no version.
    param([string]$Name)
    if ($Name -match '(\d+(?:\.\d+){1,3})') {
        try { return [version]$Matches[1] } catch { return $null }
    }
    return $null
}

function Select-LumiXpiAsset {
    # Picks the newest signed .xpi across the releases the API returned.
    # Releases may be drafts or pre-releases; those are skipped. Unsigned files are skipped.
    param($Releases)
    $best = $null
    $bestVersion = $null
    foreach ($release in @($Releases)) {
        if (-not $release) { continue }
        if ($release.draft -or $release.prerelease) { continue }
        foreach ($asset in @($release.assets)) {
            $name = [string]$asset.name
            if (-not $name.ToLower().EndsWith('.xpi')) { continue }
            if ($name.ToLower().Contains('unsigned')) { continue }
            $url = [string]$asset.browser_download_url
            if (-not $url) { continue }
            $version = Get-LumiAssetVersion -Name $name
            if (-not $version) { $version = [version]'0.0' }
            if (-not $best -or $version -gt $bestVersion) {
                $best = @{ Name = $name; Url = $url; Version = $version }
                $bestVersion = $version
            }
        }
    }
    return $best
}

function Get-LumiReleaseList {
    param([string]$ApiUrl)
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {}
    $request = [System.Net.WebRequest]::Create($ApiUrl)
    $request.Timeout = 20000
    $request.UserAgent = 'LumiSetup'
    $request.Accept = 'application/vnd.github+json'
    $response = $request.GetResponse()
    try {
        $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
        try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
    } finally {
        $response.Close()
    }
    return @($text | ConvertFrom-Json)
}

function Get-LumiReleaseListFromWeb {
    # Fallback when the GitHub API refuses (it limits shared networks). Reads the public
    # latest-release page instead and returns the same shape as the API list.
    param([string]$Repo)
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {}
    $request = [System.Net.WebRequest]::Create('https://github.com/' + $Repo + '/releases/latest')
    $request.Timeout = 20000
    $request.UserAgent = 'LumiSetup'
    $response = $request.GetResponse()
    try { $final = [string]$response.ResponseUri.AbsoluteUri } finally { $response.Close() }
    if ($final -notmatch '/releases/tag/([^/?#]+)') { return @() }
    $tag = $Matches[1]
    $client = New-Object System.Net.WebClient
    try {
        $client.Headers.Add('User-Agent', 'LumiSetup')
        $html = $client.DownloadString('https://github.com/' + $Repo + '/releases/expanded_assets/' + $tag)
    } finally {
        $client.Dispose()
    }
    $assets = @()
    foreach ($m in [regex]::Matches($html, 'href="(/[^"]+/releases/download/[^"]+\.xpi)"')) {
        $path = $m.Groups[1].Value
        $name = [System.Uri]::UnescapeDataString(($path -split '/')[-1])
        $assets += [pscustomobject]@{ name = $name; browser_download_url = ('https://github.com' + $path) }
    }
    return @([pscustomobject]@{ draft = $false; prerelease = $false; assets = $assets })
}

function Test-LumiXpiLooksSigned {
    # A signed add-on carries Mozilla's signature file. Firefox release builds refuse the rest.
    param([string]$Path)
    try {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [System.IO.Compression.ZipFile]::OpenRead($Path)
        try {
            $names = @($zip.Entries | ForEach-Object { $_.FullName })
            return (($names -contains 'META-INF/mozilla.rsa') -and ($names -contains 'manifest.json'))
        } finally {
            $zip.Dispose()
        }
    } catch {
        return $false
    }
}

function Get-LumiInstalledAddonVersion {
    # Highest version of the add-on found in any Firefox profile, or $null.
    param([string]$ProfileRoot, [string]$AddonId)
    if (-not $ProfileRoot -or -not (Test-Path -LiteralPath $ProfileRoot)) { return $null }
    $best = $null
    foreach ($ext in @(Get-ChildItem -LiteralPath $ProfileRoot -Recurse -Filter 'extensions.json' -Depth 3 -File -ErrorAction SilentlyContinue)) {
        try { $json = [System.IO.File]::ReadAllText($ext.FullName) | ConvertFrom-Json } catch { continue }
        if (-not $json.addons) { continue }
        foreach ($addon in @($json.addons)) {
            if ([string]$addon.id -ne $AddonId -or -not $addon.version) { continue }
            try { $v = [version][string]$addon.version } catch { continue }
            if (-not $best -or $v -gt $best) { $best = $v }
        }
    }
    return $best
}

function Add-LumiAddonToFirefox {
    # Best effort: never throws. Returns a short status word for the log and a note for the user.
    param(
        [string]$ApiUrl,
        [string]$Repo,
        [string]$FirefoxPath,
        [string]$CacheDir,
        [string]$ProfileRoot,
        [string]$AddonId
    )
    $result = @{ Status = 'skipped'; Version = ''; Note = '' }
    try {
        $asset = $null
        try {
            $asset = Select-LumiXpiAsset -Releases (Get-LumiReleaseList -ApiUrl $ApiUrl)
        } catch {
            $result.Note = 'api: ' + $_.Exception.Message
        }
        if (-not $asset -and $Repo) {
            $asset = Select-LumiXpiAsset -Releases (Get-LumiReleaseListFromWeb -Repo $Repo)
        }
        if (-not $asset) { $result.Status = 'none'; return $result }
        $result.Version = [string]$asset.Version
        $installed = Get-LumiInstalledAddonVersion -ProfileRoot $ProfileRoot -AddonId $AddonId
        if ($installed -and $installed -ge $asset.Version) {
            $result.Status = 'current'
            return $result
        }
        if (-not (Test-Path -LiteralPath $CacheDir)) { New-Item -ItemType Directory -Force -Path $CacheDir | Out-Null }
        $target = Join-Path $CacheDir $asset.Name
        $client = New-Object System.Net.WebClient
        try {
            $client.Headers.Add('User-Agent', 'LumiSetup')
            $client.DownloadFile($asset.Url, $target)
        } finally {
            $client.Dispose()
        }
        if (-not (Test-LumiXpiLooksSigned -Path $target)) {
            Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
            $result.Status = 'unsigned'
            return $result
        }
        # Firefox shows its own "Add Lumi Focus?" prompt. Nothing is installed without that click.
        Start-Process -FilePath $FirefoxPath -ArgumentList @('"' + $target + '"') | Out-Null
        $result.Status = 'opened'
        return $result
    } catch {
        $result.Status = 'failed'
        $result.Note = [string]$_.Exception.Message
        return $result
    }
}
