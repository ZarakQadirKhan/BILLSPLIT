$ErrorActionPreference = "Stop"
$Distro = "OpenClawGateway"
$Archive = Join-Path ([IO.Path]::GetTempPath()) ("paisay-relay-" + [Guid]::NewGuid() + ".tgz")
try {
    & tar.exe -czf $Archive -C $PSScriptRoot index.js inbound.js queue.js worker.js reminder.js package.json openclaw.plugin.json install-wsl.sh
    if ($LASTEXITCODE -ne 0) { throw "Could not package the relay files." }
    # Encoding lets Windows PowerShell 5.1 send binary files over the WSL stdin bridge.
    [Convert]::ToBase64String([IO.File]::ReadAllBytes($Archive)) | wsl.exe -d $Distro -u openclaw -- bash -c 'set -eo pipefail; umask 077; mkdir -p ~/.local/share/paisay-dou-relay; base64 -d -i | tar -xz -C ~/.local/share/paisay-dou-relay; sed -i s/\\r$// ~/.local/share/paisay-dou-relay/install-wsl.sh'
    if ($LASTEXITCODE -ne 0) { throw "Could not copy the relay into WSL." }
    $Url = (Read-Host "Paisay Dou HTTPS relay URL (ending in /api/whatsapp/relay)").Trim()
    $Key = Read-Host "Shared PD_RELAY_KEY from the backend (hidden)" -AsSecureString
    try {
        $Credential = New-Object System.Management.Automation.PSCredential("relay", $Key)
        @($Url, $Credential.GetNetworkCredential().Password) | wsl.exe -d $Distro -u openclaw -- bash -lc 'bash ~/.local/share/paisay-dou-relay/install-wsl.sh'
        if ($LASTEXITCODE -ne 0) { throw "Setup stopped. Read the preceding readiness or configuration message." }
    } finally {
        Remove-Variable Credential, Key -ErrorAction SilentlyContinue
    }
} finally {
    if (Test-Path -LiteralPath $Archive) { Remove-Item -LiteralPath $Archive }
}
