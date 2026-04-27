@echo off
setlocal enabledelayedexpansion

title Kestrel Build

echo.
echo  ==========================================
echo       Kestrel -- .exe Builder
echo  ==========================================
echo.

:: ─── Check Node.js ────────────────────────────────────────────────────────────

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install from https://nodejs.org
    echo         Minimum version: 18.x
    pause
    exit /b 1
)

for /f "tokens=1 delims=v" %%v in ('node -v') do set NODE_VER=%%v
echo [OK] Node.js found: %NODE_VER%

:: ─── Check pnpm ──────────────────────────────────────────────────────────────

where pnpm >nul 2>&1
if errorlevel 1 (
    echo [INFO] pnpm not found — installing globally...
    call npm install -g pnpm
    if errorlevel 1 (
        echo [ERROR] Failed to install pnpm.
        pause
        exit /b 1
    )
)
echo [OK] pnpm found

:: ─── Check .env exists ───────────────────────────────────────────────────────

if not exist ".env" (
    echo.
    echo [WARNING] No .env file found!
    echo          The .exe needs API keys to work.
    echo          Copy .env.example to .env and fill in your keys.
    echo.
    if exist ".env.example" (
        copy ".env.example" ".env" >nul
        echo [INFO] Created .env from .env.example — edit it with your API keys.
        echo.
        echo        Required: GEMINI_API_KEY  ^(get free at https://aistudio.google.com/apikey^)
        echo        Optional: GROQ_API_KEY, DEEPGRAM_API_KEY, ASSEMBLYAI_API_KEY
        echo.
        pause
    ) else (
        echo [ERROR] No .env.example found either. Cannot continue.
        pause
        exit /b 1
    )
)
:: ─── Kill any running Kestrel FIRST (must happen before clean) ──────────────────
:: electron-builder gets EBUSY if the old .exe is still running when rmdir/build runs.

echo.
echo [0/4] Stopping any running Kestrel instance...
taskkill /f /im Kestrel.exe >nul 2>&1
timeout /t 2 /nobreak >nul
echo [OK] Done
:: ─── Install dependencies ────────────────────────────────────────────────────

echo.
echo [1/4] Installing dependencies...
call pnpm install
if errorlevel 1 (
    echo [ERROR] pnpm install failed.
    pause
    exit /b 1
)
echo [OK] Dependencies installed

:: Apply patch to electron-builder (adds EBUSY retry to addWinAsarIntegrity)
:: postinstall already ran it, but run explicitly in case postinstall was skipped
echo [INFO] Patching electron-builder for Defender compatibility...
node scripts\patch-builder.js
echo.

:: ─── Clean previous build ────────────────────────────────────────────────────

echo.
echo [2/4] Cleaning previous builds...
if exist "dist" rmdir /s /q "dist"
if exist "dist-electron" rmdir /s /q "dist-electron"
if exist "release" rmdir /s /q "release"
echo [OK] Clean

:: ─── Build renderer (React + Vite) ──────────────────────────────────────────

echo.
echo [3/4] Building renderer (React + Vite + Tailwind)...
call npx tsc
if errorlevel 1 (
    echo [ERROR] TypeScript compilation failed.
    pause
    exit /b 1
)
call npx vite build
if errorlevel 1 (
    echo [ERROR] Vite build failed.
    pause
    exit /b 1
)
echo [OK] Renderer built

:: ─── Build Electron main process ────────────────────────────────────────────

echo.
echo [3/4] Building Electron main process...
call npx tsc -p electron/tsconfig.json
if errorlevel 1 (
    echo [ERROR] Electron TypeScript compilation failed.
    pause
    exit /b 1
)

:: Copy prompt files
xcopy /E /I /Y "electron\app-prompts" "dist-electron\app-prompts" >nul
echo [OK] Electron built

:: ─── Package with electron-builder ─────────────────────────────────────────

echo.
echo [4/4] Packaging .exe with electron-builder...
echo       This may take a few minutes on first run (downloads Electron binaries).
echo.
call npx electron-builder --win --x64
if errorlevel 1 (
    echo.
    echo [ERROR] electron-builder failed.
    echo  If you see EBUSY errors: run this BAT as Administrator.
    pause
    exit /b 1
)

echo.
echo  ==========================================
echo          BUILD SUCCESSFUL!
echo  ==========================================
echo.

:: Find and display the output files
echo  Output files in release\ folder:
echo  ---------------------------------
dir /b "release\*.exe" 2>nul
echo.
echo  How to use:
echo    1. Run the "Kestrel Setup *.exe" to install
echo    2. After install, reopen anytime by typing: kestrel
echo       (or use Desktop shortcut / Start Menu)
echo.
echo  Portable: Run "Kestrel *.exe" directly (no install needed)
echo.

:: Open the release folder
explorer "release"

pause
