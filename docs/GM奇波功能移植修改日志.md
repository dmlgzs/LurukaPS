# GM 奇波生成 / 奇波属性调整 移植修改日志（v2）

- 初次归档：2026-12-26
- 本版修正：2026-12-26，补齐生成设置到实际孵化和野外流程的接线
- 实现来源：`E:\Games\AzurPromilia\蓝色星源服务端\服务端旧.bak`
- 迁移前总备份：`E:\Games\AzurPromilia\蓝色星源服务端\_GM后台移植前备份_20261226`
- 接线修复前备份：`E:\Games\AzurPromilia\蓝色星源服务端\_GM生成接线修复前备份_20261226`
- 当前目标：`E:\Games\AzurPromilia\蓝色星源服务端\服务端`
- 完整归档：`E:\Games\AzurPromilia\蓝色星源服务端\_GM奇波功能移植记录_20261226`
- 初版（不完整，仅保留作历史）：`E:\Games\AzurPromilia\蓝色星源服务端\_GM奇波功能移植记录_20261226_初版备份`

> **重要修正：必须使用本 v2 日志和 v2 归档。**
> 初版只迁入了后台接口、编辑页和属性自动备份，遗漏了设置到实际生成流程的接线；用户实测孵化和野外都没有变化。v2 补回了 `hatching.js`、`hatch-cards.js`、`handlers/pet-catch.js`、`world-random-habitats.js`、`pet-birth-genes.js` 的调用链，并新增真实孵化/捕获的端到端测试。

以后上游更新 `服务端` 时，请以这里的功能清单、补丁和快照为参照重新合并，**不要把 `服务端旧.bak` 整个覆盖到新版本上**。

## 1. 迁移边界

本次只迁入以下两个功能及其必要的后台接口、生成接线、样式、说明和测试：

1. **奇波生成**：全服新生成奇波的规则入口，实际作用于新开始的孵化和新的野外捕获预览。
2. **奇波属性调整**：离线编辑已拥有奇波、保存前自动备份、回退最新修改前备份。

当前版的在线账号/资产编辑、邮件发送、资源目录、在线任务编辑、新版存储、新版孵化资质模型和协议处理等功能均保留。

配置和底层文件边界：

- `src/pet-generation.js`：没有改动；它提供 `rollPetAppearance`、`tuneNewPet`、`wildAppearance`、`markRandomHabitat`，v2 重新让实际流程调用它。
- `src/pet-generation-settings.js`：只增加一行可选环境变量 `LURUKAPS_PET_GENERATION_FILE`，用于测试时把设置指向临时文件；生产默认仍读取 `configs/pet-generation.json`。
- `configs/pet-generation.json`：运行时代码没有覆盖它。用户实测保存后的运行时配置为 `revision: 8`、`wild: true`、`hatch: true`、外观概率 `[0,0,0,5000,0,5000]`、`aptitude: 7`、`geneCount: 6`、`geneQuality: 4`、`scoreRolls: 10`。归档 `reference/pet-generation-live-at-fix.json` 保存了当时的值，仅用于参考；以后再次移植时不要覆盖线上运行时设置。
- `src/gm-pet-appearance.js`、`src/hatch-effects.js`、`src/pet-gene-projection.js`、`src/pet-mutation-state.js`：沿用当前版，不要用旧备份替换。
- 新设置只作用于**新开始的孵化任务**和**新生成的野外捕获预览**。修复前已在孵化中的蛋（任务中没有 `pet_generation` 快照）和已生成并持久化的野外预览保持不变，这是既定的“已生成内容不追溯”语义。

## 2. 功能与实际生效链路

### 2.1 奇波生成的后台

- `GET /api/admin/pet-generation`：读取已保存的设置。
- `POST /api/admin/pet-generation`：校验并原子保存设置，返回新版本号；保存受 `gmEnabled` 和后台登录会话保护，版本冲突返回 409，非法规格返回 400。
- 页面支持野外捕获开关、新孵化开关、六类外观概率合计 100% 校验、资质最低等级、最少基因数、基因最低品质、评分择优次数、预设与重新载入。
- 设置保存到 `configs/pet-generation.json`，当前版已有 `petGeneration` 单例立即读取新值。

### 2.2 孵化的实际接线（v2 补齐）

1. `startHatch` 在任务创建时读取 `petGeneration.get()`；若 `settings.hatch` 为真，把 `structuredClone(settings)` 作为 `job.pet_generation` 快照写入任务。之后修改设置不会追溯改变已经开始的蛋。
2. `claimHatch` 用 `checkedGeneration(job.pet_generation)` 校验快照。若存在快照：
    - 外观改为 `rollPetAppearance(tables, petId, settings, hatchRandom(seed + ':gm-appearance'))`，并记录 `appearance.generation_revision`、`weights`、最终 special/color/colorful。
    - 基因与资质改为 `tuneNewPet(tables, pet, settings, builderRuleId, undefined, hatchRandom(seed + ':gm-quality'))`，不再走普通 `finalizeFlashBirthGenes`。
3. `hatch-cards.js` 调用 `applyHatchCardAppearance(..., job.pet_generation?.revision)`，让配置生成的外观优先于特殊孵化卡的第二次抽取；`hatch-card-appearance.js` 已原生支持第四个参数，不需要改。
4. 当前版的 `hatch-aptitude.js` 仍先执行自然资质抽取，再由 `tuneNewPet` 把低于设置下限的维度提升到设置等级，所以“资质最低等级”是下限而不是压掉新版自然保底。
5. `pet-birth-genes.js` 恢复 `gene(..., minimum)` 和 `initialPetGenes(..., tuning)` 可选参数：支持基因最低品质、最少总基因数；这是 `tuneNewPet` 的基因/品质/评分择优真正生效的前提，v1 漏了这份支持。

### 2.3 野外捕获的实际接线（v2 补齐）

1. `handlers/pet-catch.js` 的 `catchSpecimen` 只对**新生成**的普通野生预览启用 `generation.wild && !customizedId && !sameSource`。
2. 启用时先生成 `wildAppearance(...)`，再调用 `tuneNewPet(tables, rolled, generation, ruleId, poolIds)`，并在预览对象上记录 `generation_revision`。已有捕获预览、已拥有奇波、剧情/自定义奇波不重抽。
3. 捕获落库时 `applyPetCardAppearance(..., specimen.generation_revision)` 阻止特殊捕获卡的外观覆盖已由 GM 配置决定的野生特殊类型/配色。
4. `world-random-habitats.js` 对新建或轮换的随机栖息地调用 `markRandomHabitat(...)`，写入 `pet_marker` 和组的 `special_index/special_type/color/colorful`；刷新时把 `pet_marker.revision` 纳入 `wireChanged`，确保显示与野外预览的版本一致。
5. `pet-birth-genes.js` 的品质下限与基因数量支持同样用于野外的 `tuneNewPet`。

### 2.4 奇波属性调整（初版已有，继续保留）

- `GET /api/admin/players/:id/pet-backup`：读取最新可回退备份的时间与校验和。
- `POST /api/admin/players/:id/pet-save`：只接受 `{ version, operation: { kind: 'pets', action: 'update', ... } }`，自动备份当前整份存档后保存修改。
- `POST /api/admin/players/:id/pet-rollback`：只接受最新备份的版本和校验和，回退前再保存一份当前进度，再恢复整份个人存档。
- 专属页要求目标玩家离线；玩家在线时服务端返回 409，前端字段只读。
- 自动备份目录是 SQLite 数据库文件所在目录的 `pet-backups/<UID>`；默认数据库配置下即 `data/pet-backups/<UID>`。修改前备份名为 `edit-<13位时间戳>-<16位随机十六进制>.json`，回退前保护副本名为 `recovery-...json`，不算最新修改前备份。
- 支持饱食度、家园劳动等级、星彩配色、基因槽、家园天赋、六维资质、技能等级，以及已有的等级、经验、好感、外观等。
- 存在生产记录时，详情不下发饱食度/劳动等级，服务端也拒绝修改。
- 修改饱食度清除零散小数余额；修改劳动等级清零对应劳动经验；修改资质清零对应培养经验并刷新评分。
- 专属页有满级、满好感、满饱食、六维拉满、技能拉满、劳动拉满、撤销未保存修改、基因筛选和未保存离页确认。

## 3. 修改文件与关键锚点

哈希只显示前 16 位；完整 SHA-256 在归档 `manifest.json`、`SHA256SUMS.txt` 及 `patches/`。

| 文件                                    | 修改前 SHA-256     | 修改后 SHA-256     | 关键改动                                                                                                  |
| --------------------------------------- | ------------------ | ------------------ | --------------------------------------------------------------------------------------------------------- |
| `src/admin-pets.js`                     | `D4948E78AA8898AE` | `812C2151ED15C7FC` | `petEditFields(..., state)` 增加饱食度/劳动等级字段；`applyPetEdits` 增加生产校验、余额清理和劳动经验处理 |
| `src/admin-assets.js`                   | `8D2FE9051E01EE18` | `C350E6CE7D896AB1` | `detail` 传 `state`；生产提示；`apply` 保持 `rng` 并在资质变化刷新 `petGrade`                             |
| `src/admin-accounts.js`                 | `E842A041D2D4653C` | `13A0CD95127B0469` | 增加 `petBackupDirectory`、`latestPetBackup`、`petBackupInfo`、`savePetChange` 和 `fs/path`               |
| `src/admin-server.js`                   | `EC2E92B81DA128D6` | `5BB1E25B1B439E6E` | 增加生成设置 GET/POST、`pet-backup`/`pet-save`/`pet-rollback` 路由                                        |
| `src/pet-birth-genes.js`                | `62A854FB0ED23239` | `5A77DDCF16A9476A` | 恢复 `gene(..., minimum)` 和 `initialPetGenes(..., tuning)`，让基因数量/最低品质设置生效                  |
| `src/hatch-cards.js`                    | `DA24F64A61C11F5A` | `4CD6A2D4F2FCBCBE` | `applyHatchCardAppearance` 传 `job.pet_generation?.revision`，GM 外观优先于特殊孵化卡                     |
| `src/hatching.js`                       | `123A339AE2B0CF41` | `7A1B7BAA7ADA73CC` | `startHatch` 快照 `pet_generation`；`claimHatch` 接 `rollPetAppearance`/`tuneNewPet`，保留新版资质        |
| `src/handlers/pet-catch.js`             | `AD78FA52B0B26EFC` | `A5099942ACE48340` | 新野生预览接 `wildAppearance`/`tuneNewPet`、记录 `generation_revision`；捕获卡传版本                      |
| `src/world-random-habitats.js`          | `E5A785241CAD76FC` | `B36EE7B5F58B1533` | 新/轮换栖息地调用 `markRandomHabitat`；`wireChanged` 比较 `pet_marker.revision`                           |
| `src/pet-generation-settings.js`        | `26A9DCF58A4BC22A` | `5AB965A77DA7B3AF` | 仅增加测试用可选设置文件路径覆盖，不改变生产默认路径                                                      |
| `web/index.html`                        | `6493C8E0893B7242` | `3B5DCAB4B42186B0` | 两个导航入口、`#pet-editor-tools`、`#pet-quick`、`#panel-generation`                                      |
| `web/app.js`                            | `92637332AF3615F1` | `B5C2F3E9D9852F03` | 生成表单逻辑、属性编辑状态机、草稿恢复、自动保存/回退、快捷按钮、离页保护                                 |
| `web/style.css`                         | `05089E336ED750E2` | `1CA75A02AD2FAC15` | 生成表单、实验提示、属性工具条/回退条/快捷按钮样式                                                        |
| `README.md`                             | `DAC4C972FE41C6F4` | `81F25938AA70E81D` | GM 面板说明补充两个功能                                                                                   |
| `test/admin-gm-pet-tools.test.js`       | 修改前不存在       | `706B225FE0159FB1` | 新增后台设置/属性备份回归测试（使用隔离临时配置文件）                                                     |
| `test/gm-pet-generation-wiring.test.js` | 修改前不存在       | `4DA8E3FAC776CAE3` | 新增 4 项真实流程测试：孵化配置、孵化卡优先级、野外捕获、捕获卡优先级及随机栖息地标记                     |

## 4. 后端再合并顺序

1. **`src/admin-pets.js`**
    - `petEditFields` 增加第四参数 `state`；在 `number` 定义后按 `pet_home_talent.satietyScore` 添加 `satiety`，按 `labor_infos` / `home_labor_type` / `home_labor_efficiency` 添加 `laborGrade<id>`；存在生产记录时不添加。
    - `applyPetEdits` 在参数校验后、`genomeChanged` 前处理 `satiety` / `laborGrade*`：再查生产记录，删除 `petSatietyBalances.pets[guid]`，更新饱食度、劳动等级并清 `labor_exp`。
    - 保留当前版的 `rng` 参数、外观配色、资质/技能/基因校验。
2. **`src/admin-assets.js`**
    - `detail` 调用 `petEditFields(this.tables, row, add, state)`；生产中的奇波提示不开放家园字段。
    - `apply` 保持 `applyPetEdits(..., rng)`，评分刷新条件加入 `potential*`。
3. **`src/admin-accounts.js`**
    - 增加 `node:fs`、`node:path`；在 `backup()` 后加入 `petBackupDirectory`、`latestPetBackup`、`petBackupInfo`、`savePetChange`。
    - `savePetChange` 必须先 `offline(id)`，再走当前版 `preview` → 写备份文件 → `commit`，保留当前版在线编辑、审计、事务逻辑。
    - `latestPetBackup` 只接受 `edit-...json`，校验 UID、登录绑定、格式、校验和，跳过损坏或超限文件。
4. **`src/admin-server.js`**
    - 在 `write` 定义后、`accountRoute` 前增加 `/api/admin/pet-generation` 的 GET/POST；POST 检查 `gmEnabled` 并用 `write` 包裹 `petGeneration.save`。
    - 账号路由正则加入 `pet-backup|pet-save|pet-rollback`；GET 备份信息，POST 保存/回退用 `await write(...)` 包住 `accounts.savePetChange(...)`，保留 V5 `afterFlush` 与会话复检。
5. **`src/pet-generation-settings.js`**
    - 只把 `file` 改成 `process.env.LURUKAPS_PET_GENERATION_FILE || fileURLToPath(...)`；不要改坏默认路径。测试隔离可设置该环境变量。
6. **`src/pet-birth-genes.js`**
    - `gene(rng, quality, pool, used, minimum = 0)`：`floor = minimum ? Math.min(minimum, Math.max(...buckets.map(...))) : 0`，从 `row.value >= floor` 的桶抽。
    - `initialPetGenes(..., tuning)`：天生基因和普通基因都传 `tuning?.geneQuality`；若 `tuning.geneCount > ids.length + count`，按 `model.maximum - ids.length`、合法可用容量、`tuning.geneCount - ids.length` 三者最小补足普通基因。保留当前版池、权重和相容性检查。
7. **`src/hatching.js`**
    - 导入 `petGeneration`、`checkedGeneration`、`rollPetAppearance`、`tuneNewPet`。
    - `startHatch` 在创建 `card` 后读取 `const settings = petGeneration.get()`；推入 job 时在 `kind: 'hatch'` 后加 `...(settings.hatch ? { pet_generation: structuredClone(settings) } : {})`；现有 `aptitude_version` 等字段保留。
    - `claimHatch` 创建 pet 后取 `const settings = job.pet_generation ? checkedGeneration(job.pet_generation) : null`；保留 `applyHatchAptitude` 及触发集合；外观按 `settings` 分支 `rollPetAppearance`，无设置走原 `applyHatchEffects`；`settleHatchCardAppearance` 保持调用；`flashGenes` 有设置走 `tuneNewPet(..., hatchRandom(seed + ':gm-quality'))`，否则走原 `finalizeFlashBirthGenes`。
    - 不要丢掉当前版的 `sealHatchAptitude` / `applyHatchAptitude` / `aptitude_birth` / `hatchAptitudeEnabled`，旧备份没有这些。
8. **`src/hatch-cards.js`**
    - `settleHatchCardAppearance` 的 v2 分支调用增加第四参数 `job.pet_generation?.revision`。当前版 `applyHatchCardAppearance` 已有该形参和跳过逻辑，不要重复改。
9. **`src/handlers/pet-catch.js`**
    - 顶部导入 `petGeneration`、`wildAppearance`、`tuneNewPet`。
    - `catchSpecimen` 在旧预览兼容处理之后、构造 `specimen` 之前按 `generation.wild && !customizedId && !sameSource` 分支：`Object.assign(rolled, wildAppearance(...))` + `tuneNewPet(...)`；否则保持原 `finalizeFlashBirthGenes`。`specimen` 加 `...(tuned ? { generation_revision: generation.revision } : {})`。
    - `CatchPet` 保存 `const specimen = catchSpecimen(...)`，`profile` 从 `specimen.profile` 克隆，`applyPetCardAppearance(..., plan, specimen.generation_revision)`。
    - 当前版新字段 `wildCatchLabor:true`、`finalizeFlashBirthGenes(..., { fixed: customized?.dnaType===1 })` 等必须保留。
10. **`src/world-random-habitats.js`**
    - 顶部 `import { markRandomHabitat } from './pet-generation.js'`。
    - 构造新 `group` 后、生成 `next` 前，若 `replacement || !current || sceneReset`，调用 `markRandomHabitat(c.tables, group, roster, source, !!current && !replacement)`。
    - `wireChanged` 增加 `current.source.pet_marker?.revision !== source.pet_marker?.revision`；保留当前版 `locked(...leaseIds,sceneIds)`、`verified` 和 `putWorld` 重构。

## 5. 前端再合并顺序

1. **`web/index.html`**
    - 导航增加 `data-page="generation"`、`data-page="pet-editor"`。
    - `#panel-saves` 开头增加 `#pet-editor-tools`（实验提示、`#pet-refresh`、`#pet-rollback-box`、`#pet-backup-time`、`#pet-rollback`、`#pet-feedback`）。
    - `#asset-editor` 中增加 `#pet-quick`；在 `panel-saves` 与 `panel-tasks` 之间增加 `#panel-generation` / `#generation-form`。
2. **`web/app.js`**
    - `titles` 增加 `generation`、`'pet-editor'`。
    - `saveDraft` 资产草稿增加 `petEditor`；`restoreDraft` 按 `draft.asset.petEditor` 设置 `state.page='pet-editor'`，在线专属页阻止字段恢复。
    - `navigate` 处理进入/离开属性页确认、把 `pet-editor` 映射到 `panel-saves`、进入 `selectSaveView('assets','pets', true)` 并加载备份、生成页隐藏 `#target` 并加载设置。
    - `selectSaveView(view, kind, force=false)` 第三参数用于已确认丢弃后的强制切换。
    - `renderPlayer`、`resetAssetEditor`、`renderSaveView`、`markChanges`、`assetChanges`、`loadAsset`、`previewAsset` 识别 `pet-editor`：保存按钮“保存修改”、在线只读、分组、范围提示、快捷按钮；专属页保存走 `persistPet` 不弹预览框。
    - `navigate` 后加入 `readGeneration`、`checkGeneration`、`renderGeneration`、`loadGeneration` 及表单监听。
    - `previewAsset` 后加入 `petBackup`、`resetPetEditorState`、`readPetBackup`、`persistPet`、`setupPetTools`。
    - `refresh` 检测属性页上下线变化，保留未保存草稿；事件绑定加入 `#pet-rollback`、`#pet-refresh`。
3. **`web/style.css`**
    - 保留文末“Pet generation”“Pet attribute editor”样式；特别是 `.gen-*`、`.experimental-note`、`.pet-caption`、`.pet-rollback`、`#pet-feedback`、`#pet-quick`、`#panel-saves.pet-mode` 的隐藏规则。

## 6. 上游更新后的再次移植步骤

### 6.1 先保护和比对

1. 停止服务端，备份新上游的 `服务端` 目录和数据库；不要删除 `data`、`pet-backups` 等运行时数据，也不要覆盖 `configs/pet-generation.json`。
2. 用归档 `SHA256SUMS.txt` 确认 `_GM奇波功能移植记录_20261226` 没被改动。该清单是 v2 完整版；`_GM奇波功能移植记录_20261226_初版备份` 只作历史，不要照它重放。
3. 将新上游对应文件与归档 `after/` 比较：

    ```powershell
    $Archive = 'E:\Games\AzurPromilia\蓝色星源服务端\_GM奇波功能移植记录_20261226'
    git diff --no-index --stat -- 'E:\...\新上游\src\hatching.js' "$Archive\after\src\hatching.js"
    ```

4. 如果新上游对应文件与 `after/` 完全相同，则无需重复改；如果只改了无关内容，按第 4、5 节函数/锚点合并。

### 6.2 两种重放方式

- 新上游正好仍是本次迁移前原始状态：在 `服务端` 根目录先 `git apply --check '...\patches\GM-pet-tools-all.patch'`，通过后 `git apply`。**不要跳过 check**。
- 新上游已有其他更新：优先按函数/锚点手工合并；单文件可对照 `patches/01-...` 到 `16-...`。冲突时不要把新版 `admin-accounts.js`、`admin-assets.js`、`hatching.js`、`pet-catch.js` 等整个换成旧备份，否则会丢失在线编辑、新版孵化资质、邮件、新版存储等能力。

补丁相对 `服务端` 根的路径如下（`before/` 有 14 个原文件快照，`after/` 有 16 个最终文件快照，新增的是两个测试）：

- `src/admin-pets.js`
- `src/admin-assets.js`
- `src/admin-accounts.js`
- `src/admin-server.js`
- `src/pet-birth-genes.js`
- `src/hatch-cards.js`
- `src/hatching.js`
- `src/handlers/pet-catch.js`
- `src/world-random-habitats.js`
- `src/pet-generation-settings.js`
- `web/index.html`
- `web/app.js`
- `web/style.css`
- `README.md`
- `test/admin-gm-pet-tools.test.js`（新增）
- `test/gm-pet-generation-wiring.test.js`（新增）

补丁不包含运行时 `configs/pet-generation.json`、数据库、截图和本日志。本日志在目标 `docs/` 的副本与归档根目录的副本一致。

### 6.3 合并后必须核对的约束

- 生成设置必须真正被 `hatching.js` 和 `handlers/pet-catch.js` 读取；只保留后台接口/页面不算完成。改完必须跑 `test/gm-pet-generation-wiring.test.js`。
- 孵化必须保留 job-level `pet_generation` 快照（开始后修改配置不影响在途蛋）和 `hatch-cards.js` 的版本传递。
- 野外必须保留“仅新预览调优、既有预览不重抽、捕获卡不覆盖 GM 外观”的条件；随机栖息地需保留 `markRandomHabitat` 与 `wireChanged` 版本比较。
- `pet-birth-genes.js` 的 `tuning` 参数是基因数量/最低品质设置的关键；仅接线不改它，会出现“页面保存成功但基因/资质仍不匹配”。
- `applyPetEdits` 的参数顺序保持 `(tables, state, pet, changes, fields, rng)`；`savePetChange` 必须继续使用当前版 `preview`/`commit`、V5 `afterFlush`、审计和 `validateState`。
- 属性页在线只读、自动备份、生产中的奇波保护、离页提示和当前版在线编辑/邮件/任务编辑都需回归。

## 7. 回归验证

### 7.1 本次 v2 实际测试

1. 新生成链路测试 `test/gm-pet-generation-wiring.test.js`（4 项全部通过）：
    - 真实孵化领取的宠物受外观权重、最低资质 9、最少 8 基因、最低品质 5 影响；在途蛋使用启动时快照；切换关闭后新任务不再携带设置。
    - 特殊孵化卡（1000091）不能覆盖已启用的 GM 外观。
    - 真实野外扫描/捕捉得到的预览与已拥有宠物受设置影响；配置修改后已有预览保持不变。
    - 特殊捕获卡不能覆盖已启用的 GM 野外外观。
    - 新声明的随机栖息地带有当前 revision 的 `pet_marker` 与配置的 `special_type`。
2. 后台测试 `test/admin-gm-pet-tools.test.js`（4 项全部通过）：生成设置校验/落盘/版本冲突、GM 开关、属性自动备份和回档、生产记录保护。
3. 关联后台回归共 **27 项全部通过**：

```powershell
$env:LURUKAPS_TABLES = 'E:\Games\AzurPromilia\蓝色星源服务端\配置表\Tables'
node --test --test-concurrency=1 `
  test/admin-gm-pet-tools.test.js `
  test/gm-pet-generation-wiring.test.js `
  test/admin-accounts.test.js `
  test/admin-panel.test.js `
  test/admin-online-edits-current.test.js `
  test/admin-startup.test.js `
  test/admin-commands-current.test.js
```

新测试使用 `LURUKAPS_PET_GENERATION_FILE` 指向临时配置文件，不会覆盖当前 `configs/pet-generation.json`。在机器上 Node 不在 PATH 时，用实际 Node 可执行文件运行相同参数即可。

### 7.2 GM 关闭时的既有生成规则回归

将 `LURUKAPS_PET_GENERATION_FILE` 指向一份 `wild:false,hatch:false` 的临时副本，运行：

```powershell
node --test --test-concurrency=1 `
  test/hatch-aptitude-current.test.js `
  test/hatching.test.js `
  test/pet-catch.test.js `
  test/pet-birth-genes-current.test.js `
  test/world-random-habitat-current.test.js
```

结果：10 项通过、7 项失败。把 `pet-birth-genes.js`、`hatch-cards.js`、`hatching.js`、`handlers/pet-catch.js`、`world-random-habitats.js`、`pet-generation-settings.js` 换回 `_GM生成接线修复前备份_20261226` 的版本后，在隔离副本中用同样关闭设置的临时配置运行，得到**完全相同的 10 项通过、7 项失败**。7 项是原有 `hatching.test.js`（5 项，当前测试表/卡配置不匹配）和 `pet-catch.test.js`（2 项，额外返回值包）的既有失败，不是 v2 引入。与生成接线直接相关的 `hatch-aptitude-current.test.js`、`pet-birth-genes-current.test.js`、`world-random-habitat-current.test.js` 均通过。

已知的另一组基线失败仍是 `test/admin-assets.test.js` 的 4 项；在未移植基线的隔离副本中同样存在（与当前表数据/旧测试预期有关）。

## 8. 应急回退

### 8.1 只撤销 v2 的生成接线修复

仅在需要退回“后台能保存但生成流程不生效”的初版状态时，用 `_GM生成接线修复前备份_20261226` 的 6 个文件覆盖当前对应路径：`src/pet-birth-genes.js`、`src/hatch-cards.js`、`src/hatching.js`、`src/handlers/pet-catch.js`、`src/world-random-habitats.js`、`src/pet-generation-settings.js`。这会丢失真实生成效果，不建议保留。

### 8.2 回到本次移植前的原始状态

1. 停止服务端，备份当前源码和数据库。
2. 用归档 `before/` 的 14 个原文件覆盖目标对应路径；删除新增的 `test/admin-gm-pet-tools.test.js`、`test/gm-pet-generation-wiring.test.js` 和本日志。
3. 重启。`configs/pet-generation.json` 从未被补丁修改，不需要还原；运行产生的 `pet-backups` 按运维需要保留。

## 9. 归档目录说明

归档根目录：`E:\Games\AzurPromilia\蓝色星源服务端\_GM奇波功能移植记录_20261226`

```text
_GM奇波功能移植记录_20261226/
├── 移植修改日志.md
├── manifest.json
├── SHA256SUMS.txt
├── patches/
│   ├── GM-pet-tools-all.patch
│   ├── 01-src-admin-pets.patch
│   ├── 02-src-admin-assets.patch
│   ├── 03-src-admin-accounts.patch
│   ├── 04-src-admin-server.patch
│   ├── 05-src-pet-birth-genes.patch
│   ├── 06-src-hatch-cards.patch
│   ├── 07-src-hatching.patch
│   ├── 08-src-handlers-pet-catch.patch
│   ├── 09-src-world-random-habitats.patch
│   ├── 10-src-pet-generation-settings.patch
│   ├── 11-web-index.patch
│   ├── 12-web-app.patch
│   ├── 13-web-style.patch
│   ├── 14-README.patch
│   ├── 15-new-admin-gm-pet-tools-test.patch
│   └── 16-new-gm-pet-generation-wiring-test.patch
├── before/                 # 移植前 14 个原文件快照
├── after/                  # 最终 16 个文件快照（含两个新测试）
├── reference/
│   ├── pet-generation-before-port.json # 移植前运行时设置副本（rev 7）
│   └── pet-generation-live-at-fix.json # v2 修复时线上运行时设置副本（rev 8）
└── evidence/
    ├── gm-generation-smoke.png
    └── gm-pet-editor-smoke.png
```

`patches/GM-pet-tools-all.patch` 已实际做正向应用到 `before/` 并逐文件哈希等于 `after/`，也对最终 `服务端` 做过反向匹配校验。补丁使用 `a/...`、`b/...` 相对路径，应在 `服务端` 根目录使用 `git apply`。

`_GM奇波功能移植记录_20261226_初版备份` 是第一次归档的原样保留（含当时不完整的日志、快照和补丁），仅用于历史追溯，不再作为重放依据。
