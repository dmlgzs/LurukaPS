@echo off
chcp 936 >nul
setlocal EnableExtensions
title azupro setup

rem azupro-setup.bat — 由 k343_azupro_setup.py --emit-setup-bat 生成（勿手改）。
rem 三问（Tables / 游戏安装目录 / Rocket 支持）→ 校验 + 部署 → 生成 azupro-start.bat + azurpro-hotlayer.bat → 启动。

set "HERE=%~dp0"
set "PY=D:\Mau\WorkSpace\tools\bench\python\python.exe"
if not exist "%PY%" set "PY=python"
set "SETUP=%HERE%raw\azupro\run\k343_azupro_setup.py"
if not exist "%SETUP%" (
    echo [错误] 找不到 %SETUP%
    echo        请把 azupro-setup.bat 放在 azupro 仓库根目录后重试。
    pause
    exit /b 1
)

echo ==========================================
echo   azupro setup
echo ==========================================
echo.

:ask_tables
set "TABLES="
set /p "TABLES=[1/3] Tables 位置（zip 文件或文件夹，例 D:\...\Tables3403586.zip 或 D:\...\Tables）: "
if not defined TABLES (
    echo        不能为空 —— 请重新输入 Tables 位置。
    goto ask_tables
)
set "TABLES=%TABLES:"=%"
if not defined TABLES goto ask_tables
if not exist "%TABLES%" (
    echo        路径不存在：%TABLES%
    goto ask_tables
)
echo.

:ask_game
set "GAME="
set /p "GAME=[2/3] 游戏安装目录（日服 AZUPRO_JP / 国服 AzurPromilia，例 D:\...\AZUPRO_JP）: "
if not defined GAME (
    echo        不能为空 —— 请重新输入游戏安装目录。
    goto ask_game
)
set "GAME=%GAME:"=%"
if not defined GAME goto ask_game
if exist "%GAME%\AzurPromiliaJP.exe" goto game_ok
if exist "%GAME%\AzurPromilia.exe" goto game_ok
if exist "%GAME%\AzurPromilia_Game\AzurPromilia.exe" goto game_ok
echo        没找到游戏可执行文件（AzurPromiliaJP.exe / AzurPromilia.exe）：%GAME%
goto ask_game
:game_ok
echo.

set "ROCKET="
set /p "ROCKET=[3/3] 默认接入 Rocket 支持？（仅日服；国服走 LurukaPS 壳不使用）输入 y 同意，其它键或直接回车 = 不同意: "
set "ROCKET_FLAG=0"
if /i "%ROCKET%"=="y" set "ROCKET_FLAG=1"
echo.

"%PY%" "%SETUP%" --tables "%TABLES%" --game "%GAME%" --rocket %ROCKET_FLAG%
if errorlevel 1 (
    echo.
    echo [错误] setup 失败 —— 看上面的输出。修正后重跑本 bat。
    pause
    exit /b 1
)

echo.
if /i "%~1"=="--no-start" (
    echo 部署完成（--no-start：不启动）。
    pause
    exit /b 0
)
echo 部署完成，启动 azupro-start.bat ...
echo.
start "" "%HERE%azupro-start.bat"
echo 启动窗口已打开。本窗口可关闭。
pause
exit /b 0
