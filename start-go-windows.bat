@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

if "%PORT%"=="" set "PORT=8090"

set "BIN=server-go\bin\minisketch-go.exe"
if not exist "%BIN%" set "BIN=server-go\minisketch-go.exe"
if not exist "%BIN%" (
  echo.
  echo [ERROR] Binary Go tidak ditemukan: %BIN%
  echo Bangun manual: cd server-go ^&^& build.sh
  echo (atau pasang Go dari https://go.dev/dl/ lalu jalankan build.sh)
  echo.
  pause
  exit /b 1
)

rem Cek apakah server sudah berjalan — kalau ya, cukup buka browser
powershell -NoProfile -Command "try{$r=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:%PORT%/api/karyacnc/health' -TimeoutSec 2; exit 0}catch{exit 1}"
if not errorlevel 1 (
  echo Server Go sudah berjalan di http://localhost:%PORT%/
  start "" "http://localhost:%PORT%/"
  exit /b 0
)

echo ============================================================
echo  MiniSketch + KaryaCNC CAM - Go server
echo ============================================================
echo Menjalankan server di http://localhost:%PORT%/ ...
echo Tekan Ctrl+C untuk menghentikan server.
echo.

start "" /b cmd /c "timeout /t 1 /nobreak >nul & start "" "http://localhost:%PORT%/""
"%BIN%" %PORT%

if errorlevel 1 (
  echo.
  echo Server berhenti dengan kode error.
  pause
)
