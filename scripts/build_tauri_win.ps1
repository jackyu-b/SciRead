$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$AppDir = Join-Path $Root "tauri-app"

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    $CargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
    if (Test-Path $CargoBin) {
        $env:PATH = "$CargoBin;$env:PATH"
    }
}

Write-Host "==> Installing frontend dependencies..."
npm --prefix $AppDir ci

Write-Host "==> Running PDF.js extractor & page tracker tests..."
npm --prefix $AppDir run test:extractor
npm --prefix $AppDir run test:page-tracker
npm --prefix $AppDir run test:layout

Write-Host "==> Running Rust backend unit tests..."
cargo test --manifest-path (Join-Path $AppDir "src-tauri\Cargo.toml")

Write-Host "==> Building SciRead Tauri 2 Windows release..."
npm --prefix $AppDir run tauri build

$TargetExe = Join-Path $AppDir "src-tauri\target\release\sciread.exe"
$PortableDir = Join-Path $AppDir "dist-portable\SciRead-Tauri"
if (Test-Path $PortableDir) { Remove-Item $PortableDir -Recurse -Force }
New-Item -ItemType Directory -Path $PortableDir -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $PortableDir "data") -Force | Out-Null
Copy-Item $TargetExe (Join-Path $PortableDir "SciRead.exe") -Force
Copy-Item (Join-Path $Root "config.example.yaml") (Join-Path $PortableDir "config.example.yaml") -Force
Copy-Item (Join-Path $Root "README.md") (Join-Path $PortableDir "README.md") -Force
New-Item -ItemType File -Path (Join-Path $PortableDir "portable.flag") -Force | Out-Null

$ZipPath = Join-Path $AppDir "dist-portable\SciRead-Tauri-win64-portable.zip"
if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
Compress-Archive -Path $PortableDir -DestinationPath $ZipPath -Force

$ExeSizeMB = [Math]::Round(((Get-Item $TargetExe).Length / 1MB), 2)
$ZipSizeMB = [Math]::Round(((Get-Item $ZipPath).Length / 1MB), 2)
Write-Host "==> Done!"
Write-Host "    Portable EXE : $TargetExe ($ExeSizeMB MB)"
Write-Host "    Portable ZIP : $ZipPath ($ZipSizeMB MB)"
Write-Host "    NSIS Bundle  : $(Join-Path $AppDir 'src-tauri\target\release\bundle\nsis')"
