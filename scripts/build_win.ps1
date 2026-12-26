$ErrorActionPreference = "Stop"

Write-Host "==> Installing dependencies..."
python -m pip install --upgrade pip
pip install -r requirements-dev.txt
pip install --no-deps -e .

Write-Host "==> Running core tests..."
pytest tests/test_core.py -v

Write-Host "==> Building SciRead portable directory..."
pyinstaller --clean --noconfirm sciread.spec

$distDir = "dist\SciRead"
Copy-Item "config.example.yaml" "$distDir\config.example.yaml" -Force
Copy-Item "README.md" "$distDir\README.md" -Force
New-Item -ItemType File -Path "$distDir\portable.flag" -Force | Out-Null
New-Item -ItemType Directory -Path "$distDir\data" -Force | Out-Null

$zipPath = "dist\SciRead-win64-portable.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path "$distDir" -DestinationPath $zipPath -Force

Write-Host "==> Done! Portable package created at: $zipPath"
