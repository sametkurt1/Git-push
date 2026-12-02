@echo off
setlocal EnableExtensions

rem Portable Windows double-click launcher for GitHub Push Manager (gpm)

set "EXIT_CODE=0"
set "ORIG_CP="
for /f "tokens=2 delims=:" %%A in ('chcp 2^>nul') do set "ORIG_CP=%%A"
if defined ORIG_CP set "ORIG_CP=%ORIG_CP: =%"
if defined ORIG_CP set "ORIG_CP=%ORIG_CP:.=%"
chcp 65001 >nul 2>&1

title GitHub Push Manager

set "PROJECT_DIR=%~dp0"
if "%PROJECT_DIR:~-1%"=="\" if not "%PROJECT_DIR:~-2%"==":\" set "PROJECT_DIR=%PROJECT_DIR:~0,-1%"

set "ARCH_RAW=%PROCESSOR_ARCHITEW6432%"
if not defined ARCH_RAW set "ARCH_RAW=%PROCESSOR_ARCHITECTURE%"
set "ARCH=amd64"
if /i "%ARCH_RAW%"=="ARM64" set "ARCH=arm64"

set "BIN="
if /i "%ARCH%"=="arm64" goto :find_arm64

call :try_bin "%PROJECT_DIR%\bin\gpm.exe"
call :try_bin "%PROJECT_DIR%\bin\gpm-windows-amd64.exe"
goto :find_common

:find_arm64
call :try_bin "%PROJECT_DIR%\bin\gpm-windows-arm64.exe"
call :try_bin "%PROJECT_DIR%\bin\gpm.exe"
call :try_bin "%PROJECT_DIR%\bin\gpm-windows-amd64.exe"

:find_common
call :try_bin "%PROJECT_DIR%\gpm.exe"
if not defined BIN (
    for /f "delims=" %%I in ('where gpm.exe 2^>nul') do (
        if not defined BIN set "BIN=%%~fI"
    )
)

if defined BIN goto :run_bin

rem Auto-build if Go is available and no prebuilt binary exists yet.
where go >nul 2>&1
if errorlevel 1 goto :missing_bin
if not exist "%PROJECT_DIR%\go.mod" goto :missing_bin

set "TARGET_BIN=%PROJECT_DIR%\bin\gpm.exe"
if /i "%ARCH%"=="arm64" set "TARGET_BIN=%PROJECT_DIR%\bin\gpm-windows-arm64.exe"

>&2 echo GitHub Push Manager derleniyor (windows/%ARCH%)...
if not exist "%PROJECT_DIR%\bin" mkdir "%PROJECT_DIR%\bin" >nul 2>&1

pushd "%PROJECT_DIR%" >nul 2>&1
if errorlevel 1 goto :build_failed

setlocal
set "CGO_ENABLED=0"
set "GOOS=windows"
set "GOARCH=%ARCH%"
go build -trimpath -ldflags="-s -w -buildid=" -o "%TARGET_BIN%" ./cmd/gpm
set "BUILD_STATUS=%ERRORLEVEL%"
endlocal & set "BUILD_STATUS=%BUILD_STATUS%"

popd >nul 2>&1

if not "%BUILD_STATUS%"=="0" goto :build_failed
if exist "%TARGET_BIN%" if not exist "%TARGET_BIN%\*" set "BIN=%TARGET_BIN%"
if not defined BIN goto :build_failed

:run_bin
set "GPM_DOUBLE_CLICKED="
set "INTERACTIVE_LAUNCH=0"
set "DRAG_DIR="

if "%~1"=="" set "INTERACTIVE_LAUNCH=1"
if not "%~1"=="" if "%~2"=="" call :check_drag_dir "%~1"

if defined DRAG_DIR goto :run_drag_dir
"%BIN%" %*
set "EXIT_CODE=%ERRORLEVEL%"
goto :after_run

:run_drag_dir
set "INTERACTIVE_LAUNCH=1"
"%BIN%" --dir "%DRAG_DIR%"
set "EXIT_CODE=%ERRORLEVEL%"

:after_run
if "%EXIT_CODE%"=="0" goto :cleanup_and_exit
if not "%INTERACTIVE_LAUNCH%"=="1" goto :cleanup_and_exit

>&2 echo.
>&2 echo Uygulama hata koduyla sonlandı (%EXIT_CODE%).
goto :pause_and_exit

:build_failed
>&2 echo.
>&2 echo Hata: Windows çalıştırılabilir dosyası derlenemedi.
>&2 echo Ayrıntılar için yukarıdaki Go çıktısını kontrol edin.
set "EXIT_CODE=1"
goto :pause_and_exit

:missing_bin
>&2 echo.
>&2 echo Hata: Windows çalıştırılabilir dosyası bulunamadı (%PROJECT_DIR%\bin\gpm.exe).
>&2 echo Derlemek için Go 1.22+ kurup bu dosyaya tekrar çift tıklayın veya şu komutu çalıştırın:
>&2 echo   powershell -ExecutionPolicy Bypass -File .\build.ps1 -WindowsOnly
set "EXIT_CODE=1"
goto :pause_and_exit

:pause_and_exit
>&2 echo.
>&2 echo Kapatmak için bir tuşa basın...
pause >nul

:cleanup_and_exit
if defined ORIG_CP if not "%ORIG_CP%"=="65001" chcp %ORIG_CP% >nul 2>&1
endlocal & exit /b %EXIT_CODE%

:try_bin
if not defined BIN if exist "%~1" if not exist "%~1\*" set "BIN=%~1"
exit /b 0

:check_drag_dir
set "CAND_DIR=%~1"
if not defined CAND_DIR exit /b 0
if "%CAND_DIR:~0,1%"=="-" exit /b 0
if not exist "%CAND_DIR%\*" exit /b 0
if "%CAND_DIR:~-2%"==":\" goto :drag_drive_root
if "%CAND_DIR:~-1%"=="\" set "CAND_DIR=%CAND_DIR:~0,-1%"
set "DRAG_DIR=%CAND_DIR%"
exit /b 0

:drag_drive_root
set "DRAG_DIR=%CAND_DIR%."
exit /b 0
