$ErrorActionPreference = "Stop"
$Distro = "OpenClawGateway"
$Archive = Join-Path ([IO.Path]::GetTempPath()) ("paisay-relay-update-" + [Guid]::NewGuid() + ".tgz")
try {
    & tar.exe -czf $Archive -C $PSScriptRoot index.js inbound.js queue.js worker.js reminder.js package.json openclaw.plugin.json
    if ($LASTEXITCODE -ne 0) { throw "Could not package the relay update." }
    $Script = (Get-Content -Raw (Join-Path $PSScriptRoot "update-wsl.sh")).Replace("`r`n", "`n")
    $EncodedScript = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Script))
    # Keep the shell script out of PowerShell's native argument quoting.
    [Convert]::ToBase64String([IO.File]::ReadAllBytes($Archive)) | wsl.exe -d $Distro -u openclaw -- bash -c 'set -eo pipefail; tr -d \\015 | base64 -d | bash <(base64 -d <<< $1)' bash $EncodedScript
    if ($LASTEXITCODE -ne 0) { throw "Relay update stopped. Check the message above." }
} finally {
    if (Test-Path -LiteralPath $Archive) { Remove-Item -LiteralPath $Archive }
}
