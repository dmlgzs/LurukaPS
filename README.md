
<p align="center">
  <img alt="LurukaPS" src="images/LurukaPS.webp">
</p>

<p align="center">
  <a href="https://github.com/dmlgzs/LurukaPS/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/dmlgzs/LurukaPS?style=for-the-badge&logo=github&logoColor=white&color=E3B341"></a>
  <a href="https://github.com/dmlgzs/LurukaPS/forks"><img alt="GitHub forks" src="https://img.shields.io/github/forks/dmlgzs/LurukaPS?style=for-the-badge&logo=github&logoColor=white&color=6E7681"></a>
  <a href="https://github.com/dmlgzs/LurukaPS/issues"><img alt="Open issues" src="https://img.shields.io/github/issues/dmlgzs/LurukaPS?style=for-the-badge&logo=github&logoColor=white&color=238636"></a>
  <a href="https://github.com/dmlgzs/LurukaPS/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/dmlgzs/LurukaPS/main?style=for-the-badge&logo=git&logoColor=white&color=1F6FEB"></a>
  <br>
  <a href="https://nodejs.org/"><img alt="Node.js 22+" src="https://img.shields.io/badge/Node.js-22%2B-5FA04E?style=for-the-badge&logo=nodedotjs&logoColor=white"></a>
  <a href="https://bun.sh/"><img alt="Bun 1.5+" src="https://img.shields.io/badge/Bun-1.5%2B-14151A?style=for-the-badge&logo=bun&logoColor=white"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/License-AGPL--3.0-A42E2B?style=for-the-badge&logo=gnu&logoColor=white"></a>
  <br>
  <a href="https://t.me/LurukaPS"><img alt="Telegram channel" src="https://img.shields.io/badge/Telegram-Channel-26A5E4?style=for-the-badge&logo=telegram&logoColor=white"></a>
  <a href="https://t.me/+VY_nbsZQeVc0YTdh"><img alt="Telegram group" src="https://img.shields.io/badge/Telegram-Group-26A5E4?style=for-the-badge&logo=telegram&logoColor=white"></a>
</p>
<h1 align="center">LurukaPS</h1>

<p align="center">
  LurukaPS is a server emulator for Azur Promilia.
  <br>
  It implements networking and gameplay logic in Node.js and uses SQLite to persist accounts, characters, and game state.
  <br>
  The project is under active development. AzurJS was its former internal name.
</p>

## Features

- TCP game connections, HTTP discovery and login endpoints, protocol encoding and decoding, and request replay handling.
- Account and character persistence, character creation, formations, inventory, currencies, and basic progression.
- Task graphs and conditions, story callbacks, world objects, events, and partial combat synchronization.
- Pet capture, hatching, and progression, plus home building, production, farming, and cooking workflows.
- Chat, mail, shops, locally simulated orders, and GM commands.

## Screenshot

![In-game screenshot](images/example.jpg)

## Requirements

- **Node.js 22 or later** or **Bun 1.5 or later**.
- Protocol schemas and game data matching the target client.
- A native build toolchain if `better-sqlite3` has no prebuilt binary for your platform.


## Running
### Put the exported `Tables/` directory inside the project directory or next to it:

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
    ├── tables_index.json
```

```text
standalone/
├── LurukaPS-server.exe            # LurukaPS-server executable
└── Tables/
    ├── Tables/                    # Game table JSON files
    ├── Config/Task/               # Matching task graphs
    └── tables_index.json          # Keep the other export resources here too
```

Keep the export complete. The server also reads files outside the inner `Tables/` and won't start if required ones are missing. If the data lives elsewhere, point `LURUKAPS_TABLES` at the inner `Tables/` directory.

### Run the server in the LurukaPS project directory:

```powershell
npm ci # install dependencies, can use `bun install` instead if Bun is installed
npm start # start the server, can use `bun run start:bun` instead if Bun is installed
```

The game connects over TCP on port 20002, and dispatch server uses HTTP on port 20001. Both listen on `127.0.0.1` by default. To play from another machine on your network:

```powershell
$env:LURUKAPS_HOST = '0.0.0.0'
$env:LURUKAPS_PUBLIC_HOST = '192.168.1.100' # this server's LAN IP
npm start
```

Alternatively, with [Bun](https://bun.sh) installed, running `bun run build:bun` will generate a standalone executable file in the `dist/` directory.

## Connecting the client

The launcher in `tools/shell/build/` is for Windows x64.

1. Copy `LurukaPS.exe` and `LurukaPS-client.ini` into the game directory, next to `UnityPlayer.dll`. Leave the original files alone.
2. Start the server, then run `LurukaPS.exe`.
3. Enter any local account ID and click **Start Game**. The same ID always loads the same save.

If the server is on another machine, change the API URL to `http://<server IP>:20001`.

By default the launcher keeps game files in `LuruksPSData/` and uses separate registry settings, so your official client's data is left as it is. All options are explained in `LurukaPS-client.ini`. Some can also be changed while playing, in the settings window minimized to the taskbar. The log is `LurukaPS-client.log`.

To build the launcher yourself, run `tools/shell/build.ps1`.

## Configuration

Settings are environment variables. `.env` files are not loaded.

| Variable | Default | Description |
| --- | --- | --- |
| `LURUKAPS_HOST` | `127.0.0.1` | Listen address |
| `LURUKAPS_PUBLIC_HOST` | `127.0.0.1` | Address sent to clients |
| `LURUKAPS_GAME_PORT` | `20002` | Game port (TCP) |
| `LURUKAPS_HTTP_PORT` | `20001` | Login port (HTTP) |
| `LURUKAPS_TABLES` | `Tables/Tables`, then `../Tables/Tables` | Game table directory |
| `LURUKAPS_DB` | `data/azur.sqlite` | Database file |
| `LURUKAPS_ENABLE_GM` | `1` | `0` turns off GM commands and panel operations |
| `LURUKAPS_OFFLINE_PAYMENTS` | `1` | `0` turns off simulated purchases |
| `LURUKAPS_STRONG_ENCRYPTION` | Disabled | Set to `1` to enable optional strong encryption |
| `LURUKAPS_ADMIN_ENABLED` | `1` | `0` turns off the GM panel |
| `LURUKAPS_ADMIN_HOST` | `127.0.0.1` | GM panel address |
| `LURUKAPS_ADMIN_PORT` | `20003` | GM panel port |
| `LURUKAPS_ADMIN_KEY` | random on each start | GM panel key, at least 32 bytes |
| `LURUKAPS_SLOW_REQUEST_MS` | `50` | Log requests slower than this; `0` turns it off |

See [src/config.js](src/config.js) for the rest.

## GM panel

Open <http://127.0.0.1:20003/gm/> and sign in with the key printed at startup. The panel can edit player saves, import a login captured from the official server as a new player, grant items, send mail, manage redeem codes, schedule events and banners, ban players, and put the server into maintenance.

The panel also includes two dedicated pet tools. **奇波生成** edits and persists the global new-pet generation settings in `configs/pet-generation.json` for wild captures and newly started hatches. **奇波属性调整** edits an offline player's owned pets (including satiety and home labor grades), automatically writes a full pre-edit save backup, and can roll back to the latest edit backup; it never edits a pet while that player is online.

**采集与产出倍数** controls a shared gathering and production multiplier (`configs/world-collection-multiplier.json`). It is off by default and supports integer multipliers from 1 to 20 (presets include 10× and 20×). At final grant it scales item-type materials (including farm seeds) and item-type currencies, excluding home experience `10:1003`. It applies to wild collection nodes, home and world collection building claims, ranch floor pickup and ranch warehouse claims, and farm manual harvest, farm warehouse claims and seeds auto-stored into the seed box. Drop selection, production clocks, stored unclaimed base amounts (except seeds auto-stored into the seed box), storage capacity, ranch bonus counters, collection counts, pet eggs, equipment, home experience, and workshop/cooking production stay unchanged. The tracked default keeps this multiplier off; existing servers retain their saved runtime values during upgrades.

The same GM page has an independent **副本宝箱奖励倍数** switch with 10× and 20× options, disabled by default. It scales quantity-based rewards actually granted by dungeon chest claims (ordinary commission, material, weekly, crisis and repeat settlement chests, plus dungeon treasure chests and task-dungeon skip treasure receipts), including items, currencies/experience and equipment generation recipes. Drop selection and weights, claim counts, costs, separately claimed first-clear/star/task rewards, field chests and world collection stay unchanged.

The page also has an independent **孵化加速** switch, disabled by default, with 10× and 20× options. After the normal technology, worker and minimum-duration calculation, the effective hatch time becomes `max(1, ceil(originalSeconds / multiplier))`. It retimes in-progress and future hatches at the next production-work settlement, including work-ledger eggs without extra per-second pushes. Session sleep and household memo caches include the active rate, so changing it invalidates them immediately instead of waiting for the old deadline. Elapsed time is settled at the rate already in effect before a new rate applies. Switching it off restores normal speed for remaining progress while keeping progress already earned. Eggs, queues, costs, hatch results, probabilities, aptitude, genes and rewards stay unchanged. All three switches are stored atomically in `configs/world-collection-multiplier.json` with optimistic revision checks; older files missing the `dungeonChest*` or `hatchSpeed*` fields load those switches as disabled/10× until saved.

## GM commands

Type these in world chat. `<>` is required, `[]` is optional.

| Command | Effect |
| --- | --- |
| `/help` | List commands |
| `/item <id> <count>` | Give an item |
| `/give <type> <id> <count> [variant]` | Give any reward type |
| `/gold <count>` | Add 尤尼 |
| `/diamond <count>` | Add 秘虹晶 |
| `/giveall` | Give all items and missing soul essences |
| `/giveallgifts` | Give all hero gifts and hero furniture |
| `/giveallheroes` | Give all missing heroes |
| `/giveallpets` | Give all missing pets; needs free box slots |
| `/unlockallsaddles` | Give all missing saddles |
| `/level <level>` | Set player level |
| `/monthcard <count>` | Simulate buying the monthly card |
| `/statboost [on\|off]` | +10000 ATK, DEF and HP for the active team until you disconnect |
| `/catchalways [on\|off]` | Pet captures always succeed until you disconnect |
| `/heal` | Restore HP and SP and revive heroes |
| `/duelsp <pet>` | Charge a pet's SP in the current duel |
| `/finishwait [all\|hatch\|production\|farm]` | Finish hatching, production and crop growth now; unwatered crops are skipped |
| `/tp <id>` | Teleport to a `world_borthpos` ID |
| `/acceptall [dev]` | Accept available side tasks; `dev` includes test tasks |
| `/cleardevtasks` | Remove active test tasks |
| `/taskgoal` | Complete the current task objective |
| `/unlockpoints` | Unlock teleport points |
| `/unlockmaps` | Unlock all maps and teleport points |

Common `/give` types: `1` hero, `3` item, `5` pet, `9` soul essence, `10` currency, `25` saddle.

Pet variants: `0` 普通, `1` 异色, `2` 闪光, `3` 闪光异色, `4` 星彩, `5` 闪光星彩. For example, `/give 5 500023 1 4` gives a 星彩 苗鸡.

## Backups

Saves are in `data/`. Stop the server before copying the database, and make a backup before updating.

## License

Distributed under version 3 of the GNU Affero General Public License. See [LICENSE](LICENSE) for more information.

## Disclaimer

LurukaPS is an unofficial project for learning and protocol research. It is not affiliated with or endorsed by the developers or publishers of Azur Promilia.

**Commercial use is not supported or endorsed and is strongly discouraged.** This includes operating paid services, charging for access or in-game benefits, selling the emulator or services based on it, and any other commercial exploitation of the project. Only non-commercial learning and research purposes are endorsed and supported.

All game names, trademarks, characters, artwork, client software, and other original game assets belong to their respective rights holders. This project grants no rights to them. Links to external datasets are provided for reference and do not imply ownership, authorization, or endorsement.

Users are responsible for ensuring that their use of this project and any associated client software or data complies with applicable laws, licenses, and agreements. The project's license does not authorize interference with official services, access to systems without authorization, or infringement of third-party rights. The maintainers do not endorse or assist such activities.

The software comes with no warranty. Rights holders with concerns may contact the repository maintainers through the project's issue tracker for review.
