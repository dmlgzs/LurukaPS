# LurukaPS

![LurukaPS](images/LurukaPS.webp)

LurukaPS is a server emulator for Azur Promilia. It implements networking and gameplay logic in Node.js and uses SQLite to persist accounts, characters, and game state.

The project is under active development.

AzurJS was the project's former internal name.

[Telegram Channel](https://t.me/LurukaPS) | [Telegram Group](https://t.me/+VY_nbsZQeVc0YTdh)

![Example](images/example.jpg)

## Features

- TCP game connections, HTTP discovery and login endpoints, protocol encoding and decoding, and request replay handling.
- Account and character persistence, character creation, formations, inventory, currencies, and basic progression.
- Task graphs and conditions, story callbacks, world objects, events, and partial combat synchronization.
- Pet capture, hatching, and progression, plus home building, production, farming, and cooking workflows.
- Chat, mail, shops, locally simulated orders, and GM commands.

## Requirements

- **Node.js 22 or later** and npm.
- Protocol schemas and game data matching the target client.
- A native build toolchain if `better-sqlite3` has no prebuilt binary for your platform.

## Game Data

Use a complete external data export matching the Azur Promilia 1.0.0 client and keep its contents together. For a standalone build, place the exported `Tables/` directory beside the executable. Source runs also support placing it beside the `LurukaPS/` project directory, as shown below. LurukaPS includes its internal static configuration in `configs/`, but requires the external game tables, task graphs, decoded configuration resources, and export manifests.

```text
workspace/
├── LurukaPS/
│   ├── src/                         # Server source
│   ├── test/                        # Automated tests
│   ├── proto/lua/proto/             # Runtime .proto schemas
│   ├── configs/                     # Local policies, protocol map, and wire key
│   └── data/                        # Runtime databases and logs
└── Tables/                          # Complete external 1.0.0 export
    ├── Tables/                      # Full game table JSON files
    ├── Config/                      # Decoded configuration resources and indexes
    │   └── Task/                    # ast_task_client_<id>.json task graphs
    ├── BehaviorTree/
    ├── Lua/
    ├── Schemas/
    ├── tables_index.json
    ├── decoded-sources.json
    └── source-manifests.json
```

The default table path is `Tables/Tables`, resolved relative to the executable directory for standalone builds or the project directory for source runs, independently of the current working directory. If no local `Tables/` export exists, the existing `../Tables/Tables` layout is used. If neither exists, the expected default remains `Tables/Tables`. A selected export with missing or damaged files fails validation instead of borrowing files from another location.

Startup failures print the selected table path and error details. Interactive console launches wait for Enter before exiting so the message stays visible. Scripts and services with noninteractive input return a failure exit code without waiting.

`LURUKAPS_TABLES` takes precedence over automatic detection and points to the inner `Tables/` directory of a custom export; the legacy `AZUR_TABLES` setting remains supported. Task graphs are resolved relative to the selected table directory at `../Config/Task`, and version metadata comes from the same export. Keep the sibling resources and manifests together.

```text
standalone/
├── LurukaPS-server.exe             # LurukaPS-server on Linux/macOS
└── Tables/
    ├── Tables/                    # Game table JSON files
    ├── Config/Task/               # Matching task graphs
    └── tables_index.json          # Keep the other export resources here too
```

## Quick Start

From the LurukaPS project directory:

```powershell
npm ci
npm start
```

By default, the server listens on `127.0.0.1`, using TCP port **20002** for the game connection and HTTP port **20001** for discovery and login endpoints. Configure or redirect the client to these endpoints.

To use a custom dataset and ports:

```powershell
$env:LURUKAPS_TABLES = 'D:\GameData\Tables\Tables'
$env:LURUKAPS_GAME_PORT = '20002'
$env:LURUKAPS_HTTP_PORT = '20001'
npm start
```

For a LAN connection, set the listening address and an advertised address reachable by the client:

```powershell
$env:LURUKAPS_HOST = '0.0.0.0'
$env:LURUKAPS_PUBLIC_HOST = '192.168.1.100' # Replace with the server's LAN IP
npm start
```

Configuration is read from process environment variables. `.env` files are not loaded automatically.

### Using the Bundled Client Shell

`tools/shell/build/LurukaPS.exe` is the Windows x64 client host. Place it beside the game's `AzurPromilia_Data/`, `UnityPlayer.dll`, and `GameAssembly.dll`. The host explicitly selects `AzurPromilia_Data/`, so the original EXE and data directory do not need renaming. `tools/shell/build/LurukaPS-client.ini` is its optional configuration.

1. Start LurukaPS with `npm start` and leave the server running.
2. Close the game.
3. Copy `tools/shell/build/LurukaPS.exe` into the game directory, and place `LurukaPS-client.ini` beside it.

Run `LurukaPS.exe`. Keep the original `UnityPlayer.dll`, `GameAssembly.dll`, and `AzurPromilia_Data/` in place. The settings window provides API replacement and URL, local account, data/registry redirection, camera fading, and an expandable TCP-only option. Enabling the local account disables the client SDK and uses the entered `open_id`; disabling it leaves the client's SDK path intact. Click **启动游戏** (Start Game) to save the settings to `LurukaPS-client.ini` automatically and launch. Reuse the same local ID to access the same saved account.

Both settings windows have subtle **中文 / English** text buttons in the footer, between the status message and the action buttons. The current language uses the theme accent and a thin underline; the banner has no language overlay. The interface switches immediately and saves only the language preference, preserving unsaved account/URL input and feature selections. The INI key is `language=zh-CN` (default) or `language=en-US`; missing or unknown values use Chinese. Language can be changed before client initialization, while the runtime **保存并生效 / Save and Apply** button still waits for initialization. If the language preference cannot be saved, the previous language remains active and the window displays an error. This changes the shell interface only.

When enabled, file access beneath `%USERPROFILE%\AppData` in this process is redirected to `LuruksPSData/` beside `LurukaPS.exe`, preserving subdirectories such as `Local/`, `LocalLow/`, and `Roaming/`. The launcher's working directory does not affect this location. The independent registry option redirects Unity's game preferences from `HKCU\Software\manjuu\AzurPromilia` to `HKCU\Software\LurukaPS\AzurPromilia`. Existing files and preferences are not migrated automatically. External helper processes are not redirected.

The INI switches are `redirect_api`, `local_account`, `redirect_appdata`, `redirect_registry`, `disable_camera_fade`, `tcp_only`, and `capture_messages` (`1`/`0`). Missing switches default to enabled except `capture_messages`, which defaults to disabled. `api_url` and `open_id` retain their existing names; `log_url` is preserved separately. There is no URL history.

After launch, a separate **LurukaPS · 运行设置** window uses the same visual style. Click **保存并生效** (Save and Apply) to persist and apply TCP-only, protocol capture, API redirection, and camera fading. The local `open_id` is editable when local login was selected at startup. TCP-only affects the next connection; API redirection affects subsequent allowlisted discovery requests; camera fading changes on the next camera update; a changed `open_id` is used by the next local login callback and does not replace the current logged-in account. Capture can be enabled after starting with it disabled, and reopening it appends to the same launch-session JSONL under `LuruksPSData/capture/`; heartbeats 503/504 remain excluded. Save failures retain the active settings.

The runtime window is created as the game starts, independently of render-window visibility or client initialization. It starts minimized in the taskbar without taking focus; restore **LurukaPS · 运行设置** when needed. Only **保存并生效** waits for client initialization. The launch dialog also explains this entry point. It locks the API URL, login method, data path, and registry path to their startup choices. Closing it or clicking **最小化** only minimizes it. It exits when the game exits. Disabled checkboxes retain the white card background, while disabled input fields retain their tinted background. Saved INI files use UTF-16 so Unicode local IDs are preserved along with unknown keys and sections.

The client log is `LurukaPS-client.log`. Each newly written line has a local-time prefix such as `[2026-11-28T04:49:32.742]`, including every line of a multiline message. If `LurukaPS-client.ini` is absent, the launcher reads the legacy `cbt3-shell.ini`; clicking Start Game or explicitly choosing another language saves the new filename, preserving extra settings and the original file. The new INI takes priority when both exist. The shell does not add its former in-game notice; existing watermark-hiding behavior remains.

Build with `tools/shell/build.ps1`; use `-SelfTest` to create the separate `LurukaPS-selftest.exe`. The release EXE excludes self-test implementations.

In the game's choose-server window, select the local server and matching resource version, then enter the game. The game will create a new character if none exists.

The default `api_url=http://127.0.0.1:20001` is suitable when the server and game run on the same machine. For LAN use, edit `api_url` in the game's `LurukaPS-client.ini` to match the server's reachable HTTP address, for example `http://192.168.1.100:20001`, and configure `LURUKAPS_PUBLIC_HOST` as shown above. Camera fading is disabled by default; set `disable_camera_fade=0` to restore it.

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `LURUKAPS_HOST` | `127.0.0.1` | Listening address |
| `LURUKAPS_PUBLIC_HOST` | `127.0.0.1` | Connection address advertised to the client |
| `LURUKAPS_GAME_PORT` | `20002` | Game TCP port |
| `LURUKAPS_HTTP_PORT` | `20001` | HTTP port |
| `LURUKAPS_TABLES` | `Tables/Tables`, then `../Tables/Tables` | External game table directory; overrides automatic selection |
| `LURUKAPS_DB` | `data/azur.sqlite` | SQLite file; the existing path preserves saved state |
| `LURUKAPS_DIAGNOSTICS_FILE` | `data/protocol-errors.jsonl` | Protocol diagnostics; an empty string disables logging |
| `LURUKAPS_SLOW_REQUEST_MS` | `50` for normal startup | Record requests that took at least this many milliseconds, with the time spent queued, computing and saving; `0` disables the log |
| `LURUKAPS_SLOW_REQUEST_FILE` | `slow-requests.jsonl` beside the database | Slow request log; at 4 MB it is renamed to `.old`, replacing the previous one |
| `LURUKAPS_SERVER_NAME` | `ob1.0_LurukaPS` | Server name; derived from the discovery channel |
| `LURUKAPS_SERVER_DESC` | `LurukaPS server` | Server description |
| `LURUKAPS_ENABLE_GM` | Enabled | Set to `0` to disable GM commands |
| `LURUKAPS_OFFLINE_PAYMENTS` | Enabled | Set to `0` to disable locally simulated orders |
| `LURUKAPS_STRONG_ENCRYPTION` | Disabled | Set to `1` to enable optional strong encryption negotiation |
| `LURUKAPS_CRC_DELAY` | `0` | Delayed CRC verification setting |
| `LURUKAPS_STATE_FLUSH_MS` | `5000` | Deferred state flush interval in milliseconds |
| `LURUKAPS_JOURNAL_MODE` | `wal` | SQLite journal. Network paths always use `delete`. While the server runs, copy the `-wal` file together with the database, or stop the server first |
| `LURUKAPS_WARMUP` | Enabled | Set to `0` to skip loading login tables before the server starts listening |
| `LURUKAPS_ADMIN_ENABLED` | `1` for normal startup | Set to `0` to disable the management listener. |
| `LURUKAPS_ADMIN_HOST` | `127.0.0.1` | Bind address of the management listener; set to the server's LAN IP for LAN access. |
| `LURUKAPS_ADMIN_PORT` | `20003` | Separate management HTTP port. |
| `LURUKAPS_ADMIN_KEY` | generated per server run | Optional fixed key; at least 32 UTF-8 bytes, preferably randomly generated. |

Additional discovery settings include `LURUKAPS_VERSION`, `LURUKAPS_JOB_NAME`, `LURUKAPS_SERVER_TAG`, `LURUKAPS_SERVER_ID`, and `LURUKAPS_CLIENT_LOG`.

The corresponding legacy `AZUR_*` variables remain supported. When both namespaces are configured, `LURUKAPS_*` takes precedence.

## GM Commands

Send GM commands in **world chat**, starting with `/`. For example, `/item 300000 10` grants ten units of softwood. `/help` displays the command guide as four numbered chat messages covering items and currency, characters and combat, tasks and maps, and parameters and examples. They use the same sender as the automatic anti-scam notice. Only the requesting player receives these messages; commands and help replies are not stored in server chat history or broadcast to other players.

GM commands are enabled by default. Set `LURUKAPS_ENABLE_GM=0` to disable them, including `/help`. Command names are case-insensitive. Separate arguments with spaces; `<...>` denotes a required argument and `[...]` an optional one. Do not type these brackets.

| Command | Aliases | Effect |
| --- | --- | --- |
| `/help` | — | Show the command guide. |
| `/item <id> <count>` | `/additem` | Grant a common item from `common_item`. |
| `/give <type> <id> <count> [pet-special]` | — | Grant a reward through the normal reward handler. For type 5, optionally select the pet's special appearance. |
| `/gold <count>` | — | Add 尤尼 (currency ID 2). |
| `/diamond <count>` | — | Add 秘虹晶 (currency ID 1). |
| `/giveall` | — | Grant 999 of each stackable common item, ensure one of each single-instance common item, and add each missing soul essence. Existing soul essences are preserved. |
| `/giveallgifts` | — | Grant 999 of each configured hero gift and hero-linked dorm furniture item. |
| `/giveallheroes` | `/allheroes` | Add each missing eligible permanent hero from the current tables. |
| `/giveallpets` | `/allpets` | Add each missing eligible permanent pet; enough free slots in unlocked pet boxes are required. |
| `/unlockallsaddles` | `/allsaddles` | Add each missing mount saddle from the current tables. |
| `/level <level>` | — | Set the player level and reset current experience to zero. Recalculate level-derived link power while preserving technology bonuses and other acquired credits. The level must exist in `player_level`. |
| `/monthcard <count>` | — | Simulate purchasing the configured monthly card `count` times, subject to its normal purchase limits. |
| `/statboost [on\|off]` | — | Add 10000 ATK, DEF, and maximum HP to heroes and pets in the active formation for the current connection. Defaults to `on`; repeated use does not stack, and reconnecting clears it. |
| `/heal` | — | Restore owned heroes' HP and SP and clear their dead state. |
| `/tp <birth-point-id>` | `/teleport` | Teleport to a configured `world_borthpos` entry. This takes a birth-point ID, not a map ID or coordinates. |
| `/acceptall [dev]` | — | Accept currently available unfinished non-main tasks; `dev` also includes development/test tasks. |
| `/cleardevtasks` | — | Remove active development/test tasks. |
| `/taskgoal` | — | Complete the first incomplete objective in the current task's first active flow. Prefer the tracked main task, then another main task, then the tracked task, then the first active task. This does not complete the entire task chain. |
| `/unlockpoints` | `/allpoints` | Unlock currently supported transfer points while retaining existing point records. |
| `/unlockmaps` | — | Mark all world maps unlocked and unlock currently supported transfer points. |

Counts and monthly-card quantities must be integers from 1 to 1000000. IDs must be valid positive uint32 values; reward types must be from 1 to 255 and supported by the reward handler. Unique rewards generally require a count of 1, and inventory, currency, and other gameplay limits still apply. Common reward types for `/give` are `1` (hero), `3` (common item), `5` (pet), `9` (soul essence), `10` (currency), and `25` (mount saddle).

For pet rewards, `pet-special` accepts `0` 普通, `1` 异色, `2` 闪光, `3` 闪光异色, `4` 星彩, or `5` 闪光星彩; Chinese names also work. For example, `/give 5 500023 1 星彩` grants one star-color 苗鸡. Omitting the argument retains ordinary pet grants. Models and palettes come from that pet's configuration, and unavailable variants are rejected. The web resource form provides the same choices when a pet is selected, including offline grants.

## GM Web Panel

The GM panel starts by default on a separate HTTP listener. It provides player search, account editing and backups, a current-table resource catalogue, online GM commands, offline grants (items, currencies, heroes, pets and soul essences), and durable operation history. It uses local assets and needs no frontend build.

The panel also includes two dedicated pet tools. **奇波生成** edits and persists the global new-pet generation settings in `configs/pet-generation.json` for wild captures and newly started hatches. **奇波属性调整** edits an offline player's owned pets (including satiety and home labor grades), automatically writes a full pre-edit save backup, and can roll back to the latest edit backup; it never edits a pet while that player is online.

**野外采集倍数** controls a global wild-collection material multiplier (`configs/world-collection-multiplier.json`). It is off by default, supports integer multipliers from 1 to 20 (presets include 10× and 20×), and scales only the quantity of item-type materials granted by wild collection nodes. Drop selection, collection counts, chest/task/dungeon rewards, enemy drops, home production, and currencies are unchanged.

The same GM page has an independent **副本宝箱奖励倍数** switch with 10× and 20× options, disabled by default. It scales quantity-based rewards actually granted by dungeon chest claims (ordinary commission, material, weekly, crisis and repeat settlement chests, plus dungeon treasure chests and task-dungeon skip treasure receipts), including items, currencies/experience and equipment generation recipes. Drop selection and weights, claim counts, costs, separately claimed first-clear/star/task rewards, field chests and world collection stay unchanged. Both switches are stored atomically in `configs/world-collection-multiplier.json` with optimistic revision checks; older files without the two `dungeonChest*` fields load as disabled/10× until saved.

The startup console prints the panel URL and login key. Open [the local GM panel](http://127.0.0.1:20003/gm/) and paste that key. Without `LURUKAPS_ADMIN_KEY`, a cryptographically random 32-byte key is generated for that server run and changes on restart. Configure your own key if you want a fixed login key. Set `LURUKAPS_ADMIN_ENABLED=0` to disable the panel; `LURUKAPS_ENABLE_GM=0` disables its GM operations.

## Saved Data

`configs/` and `.proto` files are static inputs maintained with the source. Runtime data is written to `data/`. The server creates the database directory when needed.

Back up your database before upgrading. Stop the server before copying database files, and keep existing saved state when updating code.

## Disclaimer

LurukaPS is an unofficial game server emulator developed for learning and protocol research. It is not affiliated with, endorsed by, or supported by the developers, publishers, or operators of Azur Promilia.

**Commercial use is not supported or endorsed and is strongly discouraged.** This includes operating paid services, charging for access or in-game benefits, selling the emulator or services based on it, and any other commercial exploitation of the project. Only non-commercial learning and research purposes are endorsed and supported.

All game names, trademarks, characters, artwork, client software, and other original game assets belong to their respective rights holders. This project does not grant permission to use or distribute those materials. Links to external datasets are provided for reference and do not imply ownership, authorization, or endorsement.

Users are responsible for ensuring that their use of this project and any associated client software or data complies with applicable laws, licenses, and agreements. The project's license does not authorize interference with official services, access to systems without authorization, or infringement of third-party rights. The maintainers do not endorse or assist such activities.

The software is provided "AS IS", without warranties of any kind, to the extent permitted by applicable law. Compatibility, completeness, security, and preservation of saved data are not guaranteed. Use it at your own risk and maintain backups. Nothing in this disclaimer limits rights or obligations that cannot be excluded under applicable law, or replaces the terms of the project's applicable license.

Rights holders with concerns may contact the repository maintainers through the project's issue tracker for review.
