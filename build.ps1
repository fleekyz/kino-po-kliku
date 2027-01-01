#Requires -Version 7.0
<#
.SYNOPSIS
Проверяет расширение и создаёт ZIP для Chrome Web Store в папке dist.
.DESCRIPTION
Локально запускает автономные тесты, в GitHub Actions также проверяет интерфейс в Chrome.
Сверяет состав архива и SHA-256 каждого файла с исходниками. Ничего не публикует.
#>
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    $source = Join-Path $PSScriptRoot 'extension'
    $manifest = Get-Content -Raw -LiteralPath (Join-Path $source 'manifest.json') | ConvertFrom-Json
    node --test tests/extension.test.cjs tests/store.test.mjs tests/page.test.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Tests failed' }
    if ($env:GITHUB_ACTIONS -eq 'true') {
        npm ci --prefix tests --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Browser test setup failed' }
        node --test tests/browser.test.cjs
        if ($LASTEXITCODE -ne 0) { throw 'Browser tests failed' }
    }

    $output = Join-Path $PSScriptRoot 'dist'
    New-Item -ItemType Directory -Force -Path $output | Out-Null
    $file = Join-Path $output "KinoPoKliku-$($manifest.version)-store.zip"
    # Keep the developer guide out of the store package. Tests enforce the file list.
    $files = @(Get-ChildItem -LiteralPath $source -File | Where-Object Name -cne 'README.md' | Sort-Object Name)
    Compress-Archive -LiteralPath $files.FullName -DestinationPath $file -Force
    $zip = [IO.Compression.ZipFile]::OpenRead($file)
    try {
        $diff = Compare-Object $files.Name $zip.Entries.FullName -CaseSensitive
        if ($diff) { throw 'Unexpected ZIP contents' }
        foreach ($entry in $zip.Entries) {
            $inputStream = $entry.Open()
            try { $actual = (Get-FileHash -InputStream $inputStream -Algorithm SHA256).Hash }
            finally { $inputStream.Dispose() }
            $expected = (Get-FileHash -LiteralPath (Join-Path $source $entry.FullName) -Algorithm SHA256).Hash
            if ($actual -ne $expected) { throw "File mismatch: $($entry.FullName)" }
        }
    } finally { $zip.Dispose() }
    Write-Output "ZIP: $file"
    Write-Output "SHA-256: $((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash)"
} finally { Pop-Location }
