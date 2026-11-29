@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

if "%PORT%"=="" set "PORT=8090"

echo ============================================================
echo  MiniSketch + KaryaCNC CAM - Windows Local Server Launcher
echo ============================================================

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js tidak ditemukan di PATH.
  echo Silakan pasang Node.js v18 atau lebih baru dari https://nodejs.org/
  echo.
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%v"
if %NODE_MAJOR% LSS 18 (
  echo.
  echo [ERROR] Node.js v%NODE_MAJOR% terlalu lama. Diperlukan Node.js v18+.
  echo Unduh versi terbaru dari https://nodejs.org/
  echo.
  pause
  exit /b 1
)

rem If MiniSketch is already listening on %PORT%, just open the browser
node -e "const http=require('http');const r=http.get('http://127.0.0.1:%PORT%/api/karyacnc/health',res=>{process.exit(res.statusCode===200?0:1)});r.on('error',()=>process.exit(1));r.setTimeout(600,()=>{r.destroy();process.exit(1);});"
if not errorlevel 1 (
  echo Server MiniSketch sudah berjalan di http://localhost:%PORT%/
  start "" "http://localhost:%PORT%/"
  exit /b 0
)

echo Menjalankan server di http://localhost:%PORT%/ ...
echo Tekan Ctrl+C untuk menghentikan server.
echo.

start "" /b cmd /c "timeout /t 1 /nobreak >nul & start "" "http://localhost:%PORT%/""
node server/serve.js %PORT%
if errorlevel 1 (
  echo.
  echo Server berhenti dengan kode error.
  pause
)
