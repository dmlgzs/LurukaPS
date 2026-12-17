# -*- coding: utf-8 -*-
"""k343_azupro_setup.py — azupro-setup.bat 的执行体：三问校验 → 部署 → 生成启动 bat。

为什么单独一个：setup 的三问留在 bat（cmd 的 set /p，天然交互），而「路径校验 + 部署 agent +
生成两份 GBK/CRLF 的 bat」放这里——bat 里 echo 拼 140 行模板会被 `| > & ( )` 与编码拖垮。

用法：
  py-run workspace:azupro/raw/azupro/run/k343_azupro_setup.py --emit-setup-bat
      写 <主仓根>\\azupro-setup.bat（GBK + CRLF）
  py-run workspace:azupro/raw/azupro/run/k343_azupro_setup.py --tables <zip 文件或目录> --game <目录> --rocket 0|1 [--no-deploy]
      落 Tables（zip 解压 / 文件夹复制 → 主仓/Tables）→ 校验 → 部署 known_good agent → 写主仓根 azupro-start.bat + azurpro-hotlayer.bat

判据（全满足才 SETUP_OK，退出码 0）：
  ① Tables 解析出内层 Tables（有 *.json；上级有 tables_index.json）
  ② 游戏目录有 AzurPromiliaJP.exe
  ③ game\\dwmapi.dll 的 SHA256 == known_good.json 的 sha256（不同则调 deploy_agent.py --game 部署）
  ④ rocket=1：Rocket 目录有 Rocket.exe + backing\\Config\\AP\\d3d11.dll；3DMigoto 文件补进游戏目录
  ⑤ 两份 bat 落盘（GBK + CRLF）

（2026-12-17 二轮补充）
  · --tables 可为 zip 文件（解压）或文件夹（复制）→ 一律落到 主仓/Tables（已在该目录内则原地用，不复制）
    zip 里找 tables_index.json（最浅）为 export 根；没 index 则找 *.json 堆（内层 Tables）；同 index sha → already 不重拷
  · 游戏目录兼容国服形态：AzurPromilia（外层）或 AzurPromilia/AzurPromilia_Game（AzurPromilia.exe + AzurPromilia_Data）；
    日服 vstring 池 = sgxxa7se87k97fk2wumbma.r；国服按 MMap 文件态头签名找（xjlaljvfh6vdjilpk62knq.r）

（2026-12-17 三轮补充）
  · 国服形态（form=cn）走 LurukaPS 壳（tools/shell/build/LurukaPS.exe）：
    deploy_shell 把 exe + 生成的 LurukaPS-client.ini 放到游戏根（与 AzurPromilia_Data 同级，ini 存在则不动）；
    azupro-start.bat = 起 node(32001/20001) → 起 LurukaPS.exe → k345_shell_autostart 自动点「启动游戏」；
    不启 udp_sink / 8443 探针 / dwmapi 注入 / 热层；Rocket 该形态忽略。
  · 日服（form=jp）保持原链（模板逐字不变）。
"""
import hashlib
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import time
import zipfile

if hasattr(sys.stdout, "reconfigure") and not sys.stdout.isatty():
    try:
        # 被 py-run 捕时走 utf-8；被 cmd 控制台直接继承时保持控制台写（PEP 528，不乱码）
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.dirname(HERE)                        # raw/azupro（Rushiera/azupro）
MAIN = os.path.dirname(os.path.dirname(RAW))       # 主仓根（workspace:azupro）

NODE_CANDIDATES = [r"C:\Program Files\nodejs\node.exe"]
PY_DEFAULT = r"D:\Mau\WorkSpace\tools\bench\python\python.exe"

KNOWN_GOOD = os.path.join(HERE, "known_good.json")
DEPLOY = os.path.join(HERE, "deploy_agent.py")

VSTR_KNOWN = "sgxxa7se87k97fk2wumbma.r"   # 日服 vstring 池名（raw_base_package）；国服按 MMap 文件态头签名找
MMAP_AES_KEY = bytes.fromhex("c622794f63860f3c6e18132e2f08892aff235ae89110595c1f1e3092c81cf297")
MMAP_AES_IV = bytes.fromhex("9774562a1898c9f71b4a3a0af29edfeb")
TABLES_DIR_NAME = "Tables"
ROCKET_DIR_NAME = "Rocket 管理器"
ROCKET_AP_REL = os.path.join("backing", "Config", "AP")
SHELL_EXE_NAME = "LurukaPS.exe"
SHELL_INI_NAME = "LurukaPS-client.ini"
SHELL_SRC_DIR = os.path.join(MAIN, "tools", "shell", "build")

SETUP_BAT_NAME = "azupro-setup.bat"
START_BAT_NAME = "azupro-start.bat"
HOT_BAT_NAME = "azurpro-hotlayer.bat"
STATE_NAME = "azupro-setup.json"

# ---------------------------------------------------------------- 模板（GBK + CRLF）

SETUP_BAT = r'''@echo off
chcp 936 >nul
setlocal EnableExtensions
title azupro setup

rem azupro-setup.bat — 由 k343_azupro_setup.py --emit-setup-bat 生成（勿手改）。
rem 三问（Tables / 游戏安装目录 / Rocket 支持）→ 校验 + 部署 → 生成 azupro-start.bat + azurpro-hotlayer.bat → 启动。

set "HERE=%~dp0"
set "PY=@PY@"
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
'''

START_HEAD = r'''@echo off
setlocal EnableExtensions
title azupro 一键启动链
set "NODE=@NODE@"
set "PY=@PY@"
set "LURU=@LURU@"
set "LURUKAPS_GAME_PORT=32001"
set "LURUKAPS_TABLES=@TABLES@"
rem K/R4-30（2026-12-17）三方对齐：/patch 回客户端当前值（app 1.0.0.16 + asset 3075915×5）。
rem 口径 = 认大更新（tables 变化）——tables 换大版本时人工改这两行；不自动读 tables 来回答。
set "LURUKAPS_VERSION=1.0.0.16"
set "LURUKAPS_CLIENT_HOT_REVISION=3075915.3075915.3075915.3075915.3075915"
rem 2026-12-17 修：bat 直起 node 要设 ADMIN_ENABLED=0——main.js adminByDefault:true 否则会开 GM 面板 20003（随机 key）
set "LURUKAPS_ADMIN_ENABLED=0"
set "RUNDIR=@RUNDIR@"
set "GAMEDIR=@GAMEDIR@"
set "GEXE=@GEXE@"
set "VSTR=@VSTR@"
set "AZUPRO_FORM=@FORM@"
set "AZUPRO_LOG_DIR=@LOGDIR@"
'''

ROCKET_EXTRA = r'''set "ROCKETDIR=@ROCKETDIR@"
set "ROCKET=@ROCKET@"
set "INJ=@INJ@"
set "DLLSRC=@DLLSRC@"
'''

START_COMMON_A = r'''
echo ==========================================
echo   azupro 启动链
echo   LurukaPS(TCP 32001) + UDP sink + 探针(8443)
echo   + 游戏 + 热层（水印隐藏 / 界面中文）
echo ==========================================
echo.

echo [1/@N@] 清理残留 python 轮询（i18n_hotkey / watch 等）...
taskkill /f /im python.exe >nul 2>&1
echo       完成（你自己其它的 python 程序也会被结束）
echo.

echo [2/@N@] 检查 32001/TCP 是否已被 LurukaPS 占用...
netstat -ano -p tcp | findstr ":32001" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo       已在监听，跳过启动
) else (
    echo       启动 LurukaPS...
    start "LurukaPS" /min /d "%LURU%" "%NODE%" "src\main.js"
)
echo.

echo [3/@N@] 启动 UDP 哑监听（32001/UDP，避免假的「网络异常」提示）...
start "udp_sink" /min "%PY%" "%RUNDIR%\udp_sink.py"
echo.

echo [4/@N@] 启动本地 HTTP 探针（8443：YSDK / patch / getcdn）...
start "probe_server" /min "%PY%" "%RUNDIR%\probe_server.py"
echo.

echo [5/@N@] 等待服务就绪（8 秒）...
timeout /t 8 /nobreak >nul
netstat -ano -p tcp | findstr ":32001" | findstr "LISTENING" >nul 2>&1
if errorlevel 1 (
    echo       [警告] 32001 仍未监听，看日志：%LURU%\data\luru-start.log
) else (
    echo       32001 OK
)
netstat -ano -p tcp | findstr ":8443" | findstr "LISTENING" >nul 2>&1
if errorlevel 1 (
    echo       [警告] 8443 未监听，看窗口 probe_server 或 run\probe_requests.jsonl
) else (
    echo       8443 OK
)
echo.

echo [5b/@N@] 检查两个常驻件（存档守护 azur_backup / 日志采集器 watch_mjlog）...
rem 2026-12-15 修：判「在不在」看进程，不看心跳/mtime——第 1 步刚把 python 全杀，心跳还新鲜会被误判活着
wmic process where "name='python.exe' and CommandLine like '%%azur_backup%%'" get ProcessId /value | findstr "ProcessId=" >nul
if errorlevel 1 (
    echo       存档守护不在：拉起看门狗（--supervise，子进程崩了会自动重拉）
    start "azur_backup" /min "%PY%" "%RUNDIR%\azur_backup.py" --supervise --period 180
) else (
    echo       存档守护 OK
)
wmic process where "name='python.exe' and CommandLine like '%%watch_mjlog%%'" get ProcessId /value | findstr "ProcessId=" >nul
if errorlevel 1 (
    echo       采集器不在：拉起 watch_mjlog
    start "watch_mjlog" /min "%PY%" "%RUNDIR%\watch_mjlog.py" --dir "%GAMEDIR%\PersistentDataPath\Log"
) else (
    echo       采集器 OK
)
echo.

echo [6/@N@] 独占打开探针（显示 BUSY 说明旧进程没退干净，起游戏会报 error code 32）...
"%PY%" "%RUNDIR%\..\tools\vstr_lock_probe.py" "%VSTR%"
echo.
'''

START_ROCKET_TAIL = r'''
echo [7/10] 确保 3DMigoto 文件在位（缺失才补；d3dx.ini 已存在则不动，保护本地服改动）...
rem 游戏目录不放 d3d11.dll：改走第 8 步的内存注入（2026-12-14 主理人定：不落文件）
if not exist "%GAMEDIR%\d3dx.ini" copy /y "%ROCKETDIR%\backing\Config\AP\d3dx.ini" "%GAMEDIR%\d3dx.ini" >nul
if not exist "%GAMEDIR%\APMI\main.ini" xcopy /y /i /e /q "%ROCKETDIR%\backing\Config\AP\APMI" "%GAMEDIR%\APMI\" >nul
if not exist "%GAMEDIR%\Rocket" copy /y "%ROCKETDIR%\backing\Config\AP\Rocket" "%GAMEDIR%\Rocket" >nul
if exist "%DLLSRC%" (echo       注入源 OK: %DLLSRC%) else (echo       [警告] 注入源缺失: %DLLSRC%)
echo.

tasklist /fi "imagename eq AzurPromiliaJP.exe" | findstr /i "AzurPromiliaJP.exe" >nul
if not errorlevel 1 (
    echo       [提示] 游戏已在运行：内存注入只能在启动瞬间做，请先退出游戏再运行本 bat
    echo       按任意键继续（会跳过注入，只补热层）...
    pause >nul
) else (
echo [8/10] 启动游戏并内存注入 3DMigoto（不往游戏目录落 DLL；会弹一次 UAC，请点是）...
rem 2026-12-15 修：改用 inject_game.ps1——Start-Process -ArgumentList 是空格拼接，含空格路径
rem （%DLLSRC% 的 "Rocket 管理器"）会被拆成两个参数，azur-inject 收到目录当 dll、静默失败
rem 2026-12-17 修：判据改用 inject_game.ps1 的退出码（它看 last_inject.txt 的 OK 行，最长等 30 s）——旧版只看 tasklist，注入挂起时也打印「已完成」
powershell -NoProfile -ExecutionPolicy Bypass -File "%RUNDIR%\inject_game.ps1" -Inj "%INJ%" -Exe "%GEXE%" -Dll "%DLLSRC%"
set "INJRC=%errorlevel%"
if not "%INJRC%"=="0" (
    echo       [警告] 注入未确认成功（INJRC=%INJRC%）：看下面 last_inject.txt 的分档行（无 STAGE=注入器没起 / 有 STAGE 无 CRT=卡在 CreateRemoteThread / 有 EC 无 INJECT=收尾）
)
timeout /t 15 /nobreak >nul
tasklist /fi "imagename eq AzurPromiliaJP.exe" | findstr /i "AzurPromiliaJP.exe" >nul
if errorlevel 1 (
    echo       [警告] 游戏没起来：UAC 被拒、或注入失败 —— 可改用 Rocket 里点 START
) else (
    if "%INJRC%"=="0" (
        echo       游戏已在运行（内存注入完成：last_inject.txt 有 OK 行）
    ) else (
        echo       [警告] 游戏进程在但不是正常注入（INJRC=%INJRC%，可能挂在注入点）—— 看 last_inject.txt
    )
    if exist "%RUNDIR%\injector\last_inject.txt" type "%RUNDIR%\injector\last_inject.txt"
)
)
echo.

echo [9/10] 等 6 秒后拉起 Rocket 管理器（先有游戏进程它才能「链接」上；已在跑则跳过）...
timeout /t 6 /nobreak >nul
tasklist /fi "imagename eq Rocket.exe" | findstr /i "Rocket.exe" >nul
if not errorlevel 1 (
    echo       已在运行，跳过
) else (
    echo       启动 Rocket...
    start "Rocket" /d "%ROCKETDIR%" "%ROCKET%"
)
echo.

echo [10/10] 等进入世界（SceneReady）后应用热层：隐藏水印 + 界面中文（国服跳过翻译）...
"%PY%" "%RUNDIR%\k344_hot_wait.py" --timeout 240
echo.
echo 完成。
echo   - 若第 10 步报 SCENE ready=0 / tick 未就位：等游戏进主界面后，再双击本 bat 同目录的 azurpro-hotlayer.bat
echo   - 若弹「网络异常」：等 5 秒，KCP 超时后自动走 TCP
echo   - 服务端存档：%LURU%\data\azur.sqlite
echo.
pause
'''

START_PLAIN_TAIL = r'''
echo [7/8] 启动游戏（未接 Rocket：不注入 3DMigoto，直接起 exe）...
tasklist /fi "imagename eq AzurPromiliaJP.exe" | findstr /i "AzurPromiliaJP.exe" >nul
if not errorlevel 1 (
    echo       [提示] 游戏已在运行：请先退出游戏再运行本 bat
    echo       按任意键继续（会跳过启动，只补热层）...
    pause >nul
) else (
    echo       启动游戏...
    start "" /d "%GAMEDIR%" "%GEXE%" -start=azurpromilia_launcher
    timeout /t 15 /nobreak >nul
    tasklist /fi "imagename eq AzurPromiliaJP.exe" | findstr /i "AzurPromiliaJP.exe" >nul
    if errorlevel 1 (
        echo       [警告] 游戏没起来：看游戏目录 MJLog
    ) else (
        echo       游戏已在运行
    )
)
echo.

echo [8/8] 等进入世界（SceneReady）后应用热层：隐藏水印 + 界面中文（国服跳过翻译）...
"%PY%" "%RUNDIR%\k344_hot_wait.py" --timeout 240
echo.
echo 完成。
echo   - 若最后一步报 SCENE ready=0 / tick 未就位：等游戏进主界面后，再双击本 bat 同目录的 azurpro-hotlayer.bat
echo   - 若弹「网络异常」：等 5 秒，KCP 超时后自动走 TCP
echo   - 服务端存档：%LURU%\data\azur.sqlite
echo.
pause
'''

HOT_BODY = r'''@echo off
setlocal EnableExtensions
title azupro 热层（水印隐藏 / 界面中文）
set "PY=@PY@"
set "RUNDIR=@RUNDIR@"
set "AZUPRO_FORM=@FORM@"
set "AZUPRO_LOG_DIR=@LOGDIR@"

echo 应用热层：装主线程 tick -> 隐藏水印（全量）-> 热表翻译（国服跳过）-> 水印刷新守护
echo.
"%PY%" "%RUNDIR%\live_up.py"
"%PY%" "%RUNDIR%\k274_wm_guard.py"
echo.
echo 若上面出现 tick 未就位 / ready=0：说明游戏还没进主界面，进游戏后再双击一次。
echo.
pause
'''

# ---------------------------------------------------------------- 国服形态（LurukaPS 壳）模板

# 国服 = 走 LurukaPS.exe（Unity 宿主，tools/shell）= 不启 udp_sink / 8443 探针 / dwmapi 注入 / 热层。
# 壳自带：URL 重定向（allowlist → api_url）/ 本地账号（local_sdk 假登录）/ 关 KCP/TLS /
#         水印隐藏（watermark.lua）/ 反虚化 / AppData+注册表重定向。
START_CN_HEAD = r'''@echo off
setlocal EnableExtensions
title azupro 一键启动链（国服 · LurukaPS 壳）
set "NODE=@NODE@"
set "PY=@PY@"
set "LURU=@LURU@"
set "LURUKAPS_GAME_PORT=32001"
set "LURUKAPS_TABLES=@TABLES@"
rem 国服客户端当前值（K/R4-30 同口径）：app 1.0.0.30（_index\version）+ HOT 2868078×5（MJLog 请求头）。
rem 客户端换版本 → 改这两行（否则「版本不一致」+ CDN manifest 404）。
set "LURUKAPS_VERSION=1.0.0.30"
set "LURUKAPS_CLIENT_HOT_REVISION=2868078.2868078.2868078.2868078.2868078"
rem 2026-12-17 修：bat 直起 node 要设 ADMIN_ENABLED=0——main.js adminByDefault:true 否则会开 GM 面板 20003（随机 key）
set "LURUKAPS_ADMIN_ENABLED=0"
set "RUNDIR=@RUNDIR@"
set "GAMEDIR=@GAMEDIR@"
set "SHELL=@SHELL@"
set "SHELLINI=@GAMEDIR@\LurukaPS-client.ini"
set "AZUPRO_FORM=cn"
set "AZUPRO_LOG_DIR=@LOGDIR@"
'''

START_CN_BODY = r'''
echo ==========================================
echo   azupro 启动链 · 国服（LurukaPS 壳）
echo   LurukaPS(TCP 32001 / HTTP 20001) + LurukaPS.exe 宿主
echo   壳自带：URL 重定向 / 本地账号 / 关 KCP / 水印隐藏 / 反虚化
echo ==========================================
echo.

echo [1/5] 检查 32001/TCP 是否已被 LurukaPS 占用...
netstat -ano -p tcp | findstr ":32001" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo       已在监听，跳过启动
) else (
    echo       启动 LurukaPS...
    start "LurukaPS" /min /d "%LURU%" "%NODE%" "src\main.js"
)
echo.

echo [2/5] 等待服务就绪（8 秒）...
timeout /t 8 /nobreak >nul
netstat -ano -p tcp | findstr ":32001" | findstr "LISTENING" >nul 2>&1
if errorlevel 1 (
    echo       [警告] 32001 仍未监听，看日志：%LURU%\data\luru-start.log
) else (
    echo       32001 OK
)
netstat -ano -p tcp | findstr ":20001" | findstr "LISTENING" >nul 2>&1
if errorlevel 1 (
    echo       [警告] 20001 未监听（壳的 /version 重定向会打这里）
) else (
    echo       20001 OK
)
echo.

echo [3/5] 确认壳文件在位（LurukaPS.exe + LurukaPS-client.ini）...
if not exist "%SHELL%" (
    echo       [错误] 缺 %SHELL%
    echo       请重跑 azupro-setup.bat（国服形态由 setup 部署壳）
    goto :fail
)
if not exist "%SHELLINI%" (
    echo       [错误] 缺 %SHELLINI%
    echo       请重跑 azupro-setup.bat
    goto :fail
)
echo       OK
echo.

echo [4/5] 启动 LurukaPS 壳（弹「LurukaPS」窗口，自动点「启动游戏」）...
tasklist /fi "imagename eq LurukaPS.exe" | findstr /i "LurukaPS.exe" >nul
if not errorlevel 1 (
    echo       [提示] 壳已在运行：请先退出游戏再运行本 bat
    echo       按任意键继续（跳过启动）...
    pause >nul
) else (
    start "" /d "%GAMEDIR%" "%SHELL%"
    "%PY%" "%RUNDIR%\k345_shell_autostart.py" --timeout 120
    if errorlevel 1 (
        echo       [警告] 没等到「LurukaPS」窗口：可手动点窗口里的「启动游戏」
    )
)
echo.

echo [5/5] 等游戏起来（LurukaPS.exe 进程）...
timeout /t 15 /nobreak >nul
tasklist /fi "imagename eq LurukaPS.exe" | findstr /i "LurukaPS.exe" >nul
if errorlevel 1 (
    echo       [警告] 没看到 LurukaPS.exe 进程：看 %GAMEDIR%\LurukaPS-client.log
) else (
    echo       已在运行
)
echo.
echo 完成（国服形态：不启 udp_sink / 8443 探针 / dwmapi 注入 / 热层——壳自带水印隐藏，界面自带中文）。
echo   - 壳日志：%GAMEDIR%\LurukaPS-client.log
echo   - 游戏日志：%AZUPRO_LOG_DIR%
echo   - 服务端存档：%LURU%\data\azur.sqlite
echo.
pause
exit /b 0

:fail
echo.
echo 已中止。
pause
exit /b 1
'''

HOT_CN_BODY = r'''@echo off
setlocal EnableExtensions
title azupro 热层（国服 · 无需）
echo 国服形态走 LurukaPS 壳：水印由壳内 watermark.lua 隐藏，界面自带中文 —— 无热层，不需要运行本 bat。
echo.
echo 若游戏内看到水印或未翻译文本：看 %GAMEDIR%\LurukaPS-client.log。
echo.
pause
'''

SHELL_INI_TEMPLATE = r'''[shell]
; azupro-setup 生成 · 国服形态 → LurukaPS.exe 宿主。改这里 = 改壳行为。
language=zh-CN
redirect_api=1
local_account=1
redirect_appdata=1
redirect_registry=1
api_url=http://127.0.0.1:20001
log_url=
tcp_only=1
capture_messages=0
touch_mode=0
show_debug_server_select=0
disable_camera_fade=1
anti_hx=0
open_id=@OPENID@
'''


# ---------------------------------------------------------------- 工具函数

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest().upper()


def find_node():
    for c in NODE_CANDIDATES + [shutil.which("node") or ""]:
        if c and os.path.exists(c):
            return c
    return None


def find_python():
    if os.path.exists(PY_DEFAULT):
        return PY_DEFAULT
    return sys.executable


def norm(p):
    p = (p or "").strip().strip('"').strip("'")
    return os.path.abspath(p) if p else ""


def _find_export_root(root):
    """目录树里找 export 根（含 tables_index.json 的目录；取最浅一个）。"""
    hits = []
    root = os.path.abspath(root)
    for dp, dns, fns in os.walk(root):
        dns[:] = [d for d in dns if d not in ("__MACOSX", ".git")]
        rel = os.path.relpath(dp, root)
        depth = 0 if rel == "." else rel.count(os.sep) + 1
        if depth > 4:
            dns[:] = []
            continue
        if "tables_index.json" in fns:
            hits.append((depth, dp))
    if not hits:
        return None
    hits.sort(key=lambda x: (x[0], len(x[1])))
    return hits[0][1]


def _find_inner_tables(root):
    """没有 tables_index.json 时：找一堆 *.json 的内层 Tables 目录。"""
    for dp, dns, fns in os.walk(root):
        dns[:] = [d for d in dns if d not in ("__MACOSX", ".git")]
        n = sum(1 for f in fns if f.endswith(".json"))
        if n >= 50:
            return dp
    return None


def resolve_tables(p):
    """接受 export 根（含 tables_index.json + Tables/）或内层 Tables/。返回 ((export, inner), None) 或 (None, err)。"""
    p = norm(p)
    if not p or not os.path.isdir(p):
        return None, "NOT_FOUND|%s" % p
    if os.path.exists(os.path.join(p, "tables_index.json")):
        inner = os.path.join(p, "Tables")
        return ((p, inner) if os.path.isdir(inner) else (p, p)), None
    parent = os.path.dirname(p)
    if os.path.exists(os.path.join(parent, "tables_index.json")):
        return (parent, p), None
    inner = os.path.join(p, "Tables")
    if os.path.isdir(inner):
        try:
            if any(n.endswith(".json") for n in os.listdir(inner)[:50]):
                return (p, inner), None
        except OSError:
            pass
    try:
        if sum(1 for n in os.listdir(p)[:200] if n.endswith(".json")) >= 10:
            return (p, p), None
    except OSError:
        pass
    return None, "NOT_TABLES|%s" % p


def _install_tables(src_root, dest, mode, ts):
    """把 src_root 装到 dest。mode=export → dest = export 根内容；mode=inner → dest/Tables = src_root。
    返回 'already' / 'copied'。先改名为 .old-<ts> 再装，失败回滚。"""
    if mode == "export" and os.path.isdir(dest):
        a = os.path.join(src_root, "tables_index.json")
        b = os.path.join(dest, "tables_index.json")
        if os.path.exists(a) and os.path.exists(b):
            try:
                if sha256_file(a) == sha256_file(b):
                    return "already"
            except Exception:  # noqa: BLE001
                pass
    old = None
    if os.path.exists(dest):
        old = dest + ".old-" + ts
        os.rename(dest, old)
    try:
        if mode == "export":
            shutil.copytree(src_root, dest)
        else:
            os.makedirs(dest, exist_ok=True)
            shutil.copytree(src_root, os.path.join(dest, "Tables"))
    except Exception:
        shutil.rmtree(dest, ignore_errors=True)
        if old and os.path.exists(old):
            os.rename(old, dest)
        raise
    if old:
        shutil.rmtree(old, ignore_errors=True)
    return "copied"


def ingest_tables(src_path):
    """Tables 入口（zip 或文件夹）→ 落 <主仓>/Tables（复制/解压）。返回 (export, inner, info) 或 (None, None, err)。"""
    src = norm(src_path)
    if not src or not os.path.exists(src):
        return None, None, "NOT_FOUND|%s" % src
    dest = os.path.join(MAIN, TABLES_DIR_NAME)
    ts = time.strftime("%Y%m%d-%H%M%S")

    if os.path.isdir(src):
        sabs = os.path.abspath(src)
        dabs = os.path.abspath(dest)
        if sabs == dabs or sabs.startswith(dabs + os.sep):
            res, err = resolve_tables(src)
            if err:
                return None, None, err
            e, i = res
            return (e or dabs), i, "in-repo|%s" % src

    stage = None
    root = src
    if os.path.isfile(src):
        if not zipfile.is_zipfile(src):
            return None, None, "NOT_ZIP|%s" % src
        stage = os.path.join(MAIN, "_tables_stage_" + ts)
        try:
            with zipfile.ZipFile(src) as z:
                z.extractall(stage)
        except Exception as exc:  # noqa: BLE001
            shutil.rmtree(stage, ignore_errors=True)
            return None, None, "ZIP_FAIL|%s" % exc
        root = stage

    try:
        exp_root = _find_export_root(root)
        if exp_root:
            mode = "export"
        else:
            inner = _find_inner_tables(root)
            if not inner:
                return None, None, "NO_TABLES|%s" % src
            exp_root = inner
            mode = "inner"
        state = _install_tables(exp_root, dest, mode, ts)
        print("TABLES_INGEST|%s|mode=%s|src=%s|dest=%s" % (state, mode, src, dest))
        res, err = resolve_tables(dest)
        if err:
            return None, None, err
        e, i = res
        return (e or dest), i, "ingested|%s" % state
    finally:
        if stage:
            shutil.rmtree(stage, ignore_errors=True)


def resolve_game(p):
    """接受日服 AZUPRO_JP（AzurPromiliaJP.exe）或国服形态（AzurPromilia.exe，外层或 AzurPromilia_Game 内）。返回 (info, None) 或 (None, err)。"""
    p = norm(p)
    if not p or not os.path.isdir(p):
        return None, "NOT_FOUND|%s" % p
    exe = None
    for cand in (os.path.join(p, "AzurPromiliaJP.exe"),
                 os.path.join(p, "AzurPromilia.exe"),
                 os.path.join(p, "AzurPromilia_Game", "AzurPromilia.exe")):
        if os.path.isfile(cand):
            exe = cand
            break
    if not exe:
        return None, "NO_EXE|%s" % p
    root = os.path.dirname(exe)
    data = ""
    try:
        for n in sorted(os.listdir(root)):
            q = os.path.join(root, n)
            if os.path.isdir(q) and n.endswith("_Data") and os.path.isdir(os.path.join(q, "StreamingAssets")):
                data = q
                break
    except OSError:
        pass
    form = "jp" if os.path.basename(exe).lower().endswith("jp.exe") else "cn"
    vstr = find_vstr(data) if data else ""
    logdir = os.path.join(root, "PersistentDataPath", "Log")
    return {"input": p, "exe": exe, "root": root, "data": data, "vstr": vstr,
            "logdir": logdir, "form": form}, None


def is_vstr_container(path):
    """按 MMap 文件态头判 vstring 池：AES(4112) + @4120 XOR 头 = [total, 4120, 4144, hashStart, buckets, strings]。"""
    try:
        with open(path, "rb") as f:
            head = f.read(4200)
    except OSError:
        return False
    try:
        from Crypto.Cipher import AES
    except Exception:  # noqa: BLE001
        return False
    for start in range(0, 41, 4):
        ct = head[start:start + 4112]
        if len(ct) != 4112:
            break
        pt = AES.new(MMAP_AES_KEY, AES.MODE_CBC, MMAP_AES_IV).decrypt(ct)
        pad = pt[-1]
        if not (1 <= pad <= 16 and pt[-pad:] == bytes([pad]) * pad):
            continue
        keys = pt[:4096]
        base = start + 4112
        if base + 24 > len(head):
            continue
        out = bytearray(head[base:base + 24])
        for i in range(24):
            pp = base + i
            out[i] ^= keys[(pp + keys[(pp >> 12) & 0xFF]) & 0xFFF]
        u = struct.unpack("<6I", bytes(out))
        if u[1] == 4120 and u[2] == 4144 and u[3] > 100000 and \
               100000 <= u[4] <= 50000000 and 100000 <= u[5] <= 20000000:
            return True
    return False


def find_vstr(data_dir):
    """raw_base_package 里找 vstring 池：先认日服已知名，再按 MMap 头签名（国服文件名不同）。"""
    rbp = os.path.join(data_dir, "StreamingAssets", ".res", "raw_base_package")
    if not os.path.isdir(rbp):
        return ""
    known = os.path.join(rbp, VSTR_KNOWN)
    if os.path.isfile(known):
        return known
    try:
        names = sorted(os.listdir(rbp))
    except OSError:
        return ""
    for n in names:
        if not n.endswith(".r"):
            continue
        p = os.path.join(rbp, n)
        try:
            if os.path.getsize(p) < (1 << 20):
                continue
        except OSError:
            continue
        if is_vstr_container(p):
            return p
    return ""


def find_rocket_dir(game_root):
    """从游戏根往上 ≤4 级找 Rocket 管理器（国服游戏根在 AzurPromilia_Game，Rocket 管理器是 YostarGames 同级）。
    模糊名要带 Rocket.exe 才算（游戏根的 _RocketMods 是 junction，不是管理器）。"""
    cur = os.path.abspath(game_root)
    for _ in range(4):
        cand = os.path.join(cur, ROCKET_DIR_NAME)
        if os.path.isfile(os.path.join(cand, "Rocket.exe")):
            return cand
        try:
            for n in os.listdir(cur):
                q = os.path.join(cur, n)
                if os.path.isdir(q) and "rocket" in n.lower() and os.path.isfile(os.path.join(q, "Rocket.exe")):
                    return q
        except OSError:
            pass
        nxt = os.path.dirname(cur)
        if nxt == cur:
            break
        cur = nxt
    return None


# ---------------------------------------------------------------- bat 渲染

def _fill(text, mapping):
    for k, v in mapping.items():
        text = text.replace("@" + k + "@", v)
    return text


def render_start_bat(tables_inner, game, rocket, node=None, py=None, rundir=None, luru=None):
    """渲染 azupro-start.bat 文本（LF；落盘时换 CRLF + GBK）。game = 路径 或 resolve_game 的 dict。"""
    node = node or find_node() or NODE_CANDIDATES[0]
    py = py or find_python()
    rundir = rundir or HERE
    luru = luru or MAIN
    if isinstance(game, str):
        gi, err = resolve_game(game)
        if err:
            raise ValueError("resolve_game: %s" % err)
        game = gi
    if game.get("form", "jp") == "cn":
        return render_start_bat_cn(tables_inner, game, node=node, py=py, rundir=rundir, luru=luru)
    groot = game["root"]
    gexe = game["exe"]
    vstr = game.get("vstr") or ""
    logdir = game.get("logdir") or os.path.join(groot, "PersistentDataPath", "Log")
    m = {
        "NODE": node, "PY": py, "LURU": luru, "TABLES": tables_inner,
        "RUNDIR": rundir, "GAMEDIR": groot, "GEXE": gexe, "VSTR": vstr,
        "FORM": game.get("form", "jp"), "LOGDIR": logdir,
    }
    n = "10" if rocket else "8"
    body = START_HEAD
    if rocket:
        rocketdir = find_rocket_dir(groot) or os.path.join(os.path.dirname(groot), ROCKET_DIR_NAME)
        body += ROCKET_EXTRA
        m.update({
            "ROCKETDIR": rocketdir,
            "ROCKET": os.path.join(rocketdir, "Rocket.exe"),
            "INJ": os.path.join(rundir, "injector", "azur-inject.exe"),
            "DLLSRC": os.path.join(rocketdir, ROCKET_AP_REL, "d3d11.dll"),
        })
    body += START_COMMON_A.replace("@N@", n)
    body += START_ROCKET_TAIL if rocket else START_PLAIN_TAIL
    return _fill(body, m)


def render_start_bat_cn(tables_inner, game, node=None, py=None, rundir=None, luru=None):
    """国服形态（form=cn）的 azupro-start.bat：走 LurukaPS.exe 宿主（tools/shell）。"""
    node = node or find_node() or NODE_CANDIDATES[0]
    py = py or find_python()
    rundir = rundir or HERE
    luru = luru or MAIN
    groot = game["root"]
    logdir = game.get("logdir") or os.path.join(groot, "PersistentDataPath", "Log")
    m = {
        "NODE": node, "PY": py, "LURU": luru, "TABLES": tables_inner,
        "RUNDIR": rundir, "GAMEDIR": groot,
        "SHELL": os.path.join(groot, SHELL_EXE_NAME), "LOGDIR": logdir,
    }
    return _fill(START_CN_HEAD + START_CN_BODY, m)


def render_hotlayer_bat_cn(game=None):
    """国服形态的 azurpro-hotlayer.bat：只说明「无热层」，不调 live_up / k274（要 dwmapi agent）。"""
    groot = (game or {}).get("root") if isinstance(game, dict) else None
    return _fill(HOT_CN_BODY, {"GAMEDIR": groot or r"<游戏目录>"})


def render_hotlayer_bat(py=None, rundir=None, form=None, logdir=None):
    return _fill(HOT_BODY, {
        "PY": py or find_python(), "RUNDIR": rundir or HERE,
        "FORM": form or "jp",
        "LOGDIR": logdir or r"D:\SteamLibrary\Game\YostarGames\AZUPRO_JP\PersistentDataPath\Log",
    })


def write_bat(path, text):
    data = text.replace("\n", "\r\n").encode("gbk")
    with open(path, "wb") as f:
        f.write(data)
    return len(data)


# ---------------------------------------------------------------- 部署

def deploy_agent(game):
    """按 known_good.json 部署 game\\dwmapi.dll。返回 (状态串, ok)。"""
    try:
        with open(KNOWN_GOOD, encoding="utf-8") as f:
            kg = json.load(f)
    except Exception as exc:  # noqa: BLE001
        return "ERR|KNOWN_GOOD_UNREADABLE|%s" % exc, False
    pointer = kg.get("pointer", "")
    want = str(kg.get("sha256", "")).upper()
    src = os.path.join(RAW, pointer.replace("/", os.sep))
    if not os.path.exists(src):
        return "ERR|KNOWN_GOOD_SRC_MISSING|%s" % src, False
    dst = os.path.join(game, "dwmapi.dll")
    cur = sha256_file(dst) if os.path.exists(dst) else ""
    if cur == want:
        return "already|%s" % cur[:16], True
    base = os.path.basename(pointer)
    ver = base[len("dwmapi_mods_"):] if base.startswith("dwmapi_mods_") else base
    if ver.endswith(".dll"):
        ver = ver[:-4]
    r = subprocess.run([sys.executable, DEPLOY, "--ver", ver, "--game", game],
                       capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=120)
    out = ((r.stdout or "") + (r.stderr or "")).strip()
    if out:
        print(out)
    if r.returncode != 0:
        return "ERR|DEPLOY_FAILED|rc=%d" % r.returncode, False
    after = sha256_file(dst) if os.path.exists(dst) else ""
    if after != want:
        return "ERR|DEPLOY_SHA_MISMATCH|%s!=%s" % (after[:16], want[:16]), False
    return "deployed|%s" % after[:16], True


def deploy_shell(game, open_id="10001"):
    """国服形态：把 LurukaPS.exe + LurukaPS-client.ini 落到游戏根（与 AzurPromilia_Data 同级）。
    返回 (状态串, ok)。ini 已存在则不动（保护用户改过的 open_id / 开关）。
    open_id 默认 10001 = 日服账号（accounts.id 1）——主理人 2026-12-17「国服账号也用我日服那个」；旧值 azupro(accounts.id 2) 已弃。"""
    groot = game["root"]
    src = os.path.join(SHELL_SRC_DIR, SHELL_EXE_NAME)
    if not os.path.isfile(src):
        return "ERR|SHELL_EXE_MISSING|%s" % src, False
    copied = []
    h_src = sha256_file(src)
    dst = os.path.join(groot, SHELL_EXE_NAME)
    h_dst = sha256_file(dst) if os.path.isfile(dst) else ""
    if h_dst != h_src:
        shutil.copy2(src, dst)
        copied.append(SHELL_EXE_NAME)
    ini = os.path.join(groot, SHELL_INI_NAME)
    if not os.path.isfile(ini):
        text = SHELL_INI_TEMPLATE.replace("@OPENID@", open_id)
        with io.open(ini, "w", encoding="utf-16", newline="\r\n") as f:
            f.write(text)
        copied.append(SHELL_INI_NAME)
    return "copied|%s|exe=%s" % (",".join(copied) if copied else "already", h_src[:16]), True


def ensure_rocket_files(game, rocketdir):
    """3DMigoto 文件补进游戏目录（缺失才拷）。返回拷贝清单。"""
    ap = os.path.join(rocketdir, ROCKET_AP_REL)
    copied = []
    pairs_file = [
        (os.path.join(ap, "d3dx.ini"), os.path.join(game, "d3dx.ini")),
        (os.path.join(ap, "Rocket"), os.path.join(game, "Rocket")),
    ]
    for src, dst in pairs_file:
        if os.path.exists(src) and not os.path.exists(dst):
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            if os.path.isdir(src):
                shutil.copytree(src, dst, dirs_exist_ok=True)
            else:
                shutil.copy2(src, dst)
            copied.append(os.path.basename(dst))
    src_apmi = os.path.join(ap, "APMI")
    dst_apmi = os.path.join(game, "APMI")
    if os.path.isdir(src_apmi) and not os.path.exists(os.path.join(dst_apmi, "main.ini")):
        shutil.copytree(src_apmi, dst_apmi, dirs_exist_ok=True)
        copied.append("APMI")
    return copied


# ---------------------------------------------------------------- 主流程

def parse_args(argv):
    opt = {"emit": False, "tables": None, "game": None, "rocket": None, "no_deploy": False}
    i = 1
    while i < len(argv):
        a = argv[i]
        if a == "--emit-setup-bat":
            opt["emit"] = True
            i += 1
        elif a == "--no-deploy":
            opt["no_deploy"] = True
            i += 1
        elif a in ("--tables", "--game", "--rocket") and i + 1 < len(argv):
            opt[a[2:]] = argv[i + 1]
            i += 2
        else:
            i += 1
    return opt


def emit_setup_bat():
    path = os.path.join(MAIN, SETUP_BAT_NAME)
    data = SETUP_BAT.replace("@PY@", find_python()).replace("\n", "\r\n").encode("gbk")
    with open(path, "wb") as f:
        f.write(data)
    print("EMIT|%s|%d B|gbk crlf" % (path, len(data)))
    return 0


def main(argv):
    opt = parse_args(argv)
    if opt["emit"]:
        return emit_setup_bat()

    if not opt["tables"] or not opt["game"] or opt["rocket"] in (None, ""):
        print("ERR|USAGE|--tables <Tables路径> --game <游戏目录> --rocket 0|1")
        return 2

    # 1) Tables（zip 或文件夹 → 复制/解压进 主仓/Tables）
    export_root, tables_inner, info = ingest_tables(opt["tables"])
    if not export_root:
        print("ERR|TABLES|%s" % info)
        return 2
    try:
        n_json = sum(1 for n in os.listdir(tables_inner) if n.endswith(".json"))
    except OSError:
        n_json = 0
    if n_json < 1:
        print("ERR|TABLES_EMPTY|%s" % tables_inner)
        return 2
    print("TABLES|export=%s|inner=%s|json=%d|%s" % (export_root, tables_inner, n_json, info))

    # 2) game（日服 AzurPromiliaJP.exe / 国服 AzurPromilia.exe）
    gi, err = resolve_game(opt["game"])
    if err:
        print("ERR|GAME|%s" % err)
        return 2
    groot = gi["root"]
    vstr = gi["vstr"]
    print("GAME|form=%s|dir=%s|exe=%s|vstr=%s"
          % (gi["form"], groot, os.path.basename(gi["exe"]), vstr or "missing"))
    if not (vstr and os.path.exists(vstr)):
        print("WARN|VSTR_MISSING|%s" % (vstr or "(no vstring container found)"))

    # 3) rocket
    rocket = str(opt["rocket"]).strip() in ("1", "true", "True", "y", "Y")
    rocketdir = None
    if gi["form"] == "cn" and rocket:
        print("ROCKET|ignored|cn-shell 不走 Rocket（宿主进程名 LurukaPS.exe，未接）")
        rocket = False
    if rocket:
        rocketdir = find_rocket_dir(groot)
        if not rocketdir:
            print("ERR|ROCKET_DIR_MISSING|%s" % os.path.join(os.path.dirname(groot), ROCKET_DIR_NAME))
            return 3
        need = [os.path.join(rocketdir, "Rocket.exe"),
                os.path.join(rocketdir, ROCKET_AP_REL, "d3d11.dll"),
                os.path.join(rocketdir, ROCKET_AP_REL, "d3dx.ini")]
        miss = [p for p in need if not os.path.exists(p)]
        if miss:
            print("ERR|ROCKET_FILES_MISSING|%s" % ";".join(miss))
            return 3
        print("ROCKET|on|dir=%s" % rocketdir)
    else:
        print("ROCKET|off")

    # 4) 环境检查
    node = find_node()
    if not node:
        print("ERR|NODE_NOT_FOUND|C:\\Program Files\\nodejs\\node.exe")
        return 4
    if not os.path.exists(os.path.join(MAIN, "src", "main.js")):
        print("ERR|MAIN_REPO_MISSING|%s" % os.path.join(MAIN, "src", "main.js"))
        return 4
    if not os.path.isdir(os.path.join(MAIN, "node_modules")):
        print("WARN|NODE_MODULES_MISSING|先在 %s 跑 npm ci" % MAIN)
    for f in ("udp_sink.py", "probe_server.py", "live_up.py", "k274_wm_guard.py", "k344_hot_wait.py",
              "watch_mjlog.py", "azur_backup.py", "inject_game.ps1", "deploy_agent.py",
              "k345_shell_autostart.py"):
        if not os.path.exists(os.path.join(HERE, f)):
            print("ERR|RUN_FILE_MISSING|%s" % os.path.join(HERE, f))
            return 4
    if not os.path.exists(os.path.join(HERE, "injector", "azur-inject.exe")):
        print("WARN|INJECTOR_MISSING|%s" % os.path.join(HERE, "injector", "azur-inject.exe"))

    # 5) 部署 agent（国服形态走 LurukaPS 壳：不用 dwmapi 注入）
    agent_state = "skipped"
    if gi["form"] == "cn":
        agent_state = "cn-not-used"
        print("AGENT|cn-not-used")
    elif opt["no_deploy"]:
        print("AGENT|no-deploy")
    else:
        agent_state, ok = deploy_agent(groot)
        print("AGENT|%s" % agent_state)
        if not ok:
            return 5

    # 6) rocket 文件补进游戏目录
    if rocket and rocketdir:
        copied = ensure_rocket_files(groot, rocketdir)
        print("ROCKET_FILES|copied=%s" % (",".join(copied) if copied else "none"))

    # 6b) 国服：部署 LurukaPS 壳（exe + ini → 游戏根）
    shell_state = "none"
    if gi["form"] == "cn":
        if opt["no_deploy"]:
            shell_state = "no-deploy"
        else:
            shell_state, ok = deploy_shell(gi)
            print("SHELL|%s" % shell_state)
            if not ok:
                return 5

    # 7) 生成两份 bat + 状态文件
    py = find_python()
    start_text = render_start_bat(tables_inner, gi, rocket, node=node, py=py)
    start_path = os.path.join(MAIN, START_BAT_NAME)
    n1 = write_bat(start_path, start_text)
    if gi["form"] == "cn":
        hot_text = render_hotlayer_bat_cn(gi)
    else:
        hot_text = render_hotlayer_bat(py=py, form=gi["form"], logdir=gi["logdir"])
    hot_path = os.path.join(MAIN, HOT_BAT_NAME)
    n2 = write_bat(hot_path, hot_text)
    state = {
        "tables": export_root, "tablesInner": tables_inner, "game": groot,
        "form": gi["form"], "vstr": vstr,
        "rocket": bool(rocket), "agent": agent_state, "shell": shell_state,
        "start": start_path, "hot": hot_path,
        "updated": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    state_path = os.path.join(MAIN, STATE_NAME)
    with io.open(state_path, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    print("BAT|%s|%d B|%s" % (start_path, n1, "rocket=1" if rocket else "rocket=0"))
    print("BAT|%s|%d B" % (hot_path, n2))
    print("STATE|%s" % state_path)

    print("SETUP_OK|tables=%s|game=%s|form=%s|rocket=%d|agent=%s|start=%s|hot=%s"
          % (tables_inner, groot, gi["form"], 1 if rocket else 0, agent_state, start_path, hot_path))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
