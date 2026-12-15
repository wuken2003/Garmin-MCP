# Push host files (src/, package.json, tsconfig.json, wrangler.toml, .dev.vars) into the VM.
# Needed because `vagrant provision --provision-with sync` alone does NOT run the upload steps.
$names = @("prep", "upload-src", "upload-package.json", "upload-tsconfig.json", "upload-wrangler.toml")
if (Test-Path "$PSScriptRoot\.dev.vars") { $names += "upload-dev-vars" }
$names += "sync"
Set-Location $PSScriptRoot
vagrant provision --provision-with ($names -join ",")
