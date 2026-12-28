# GM 野外采集倍数移植修改日志

- 归档日期：2026-12-26（Asia/Shanghai）
- 目标版本：`E:\Games\AzurPromilia\蓝色星源服务端\服务端`
- 迁移前快照：`E:\Games\AzurPromilia\蓝色星源服务端\_野外采集倍数移植前备份_20261226`
- 自包含归档：`E:\Games\AzurPromilia\蓝色星源服务端\_野外采集倍数移植记录_20261226`
- 前置功能归档：`E:\Games\AzurPromilia\蓝色星源服务端\_GM奇波功能移植记录_20261226`（奇波生成、奇波属性调整）

本日志记录在已有 GM 后台基础上新增“野外采集倍数”功能的全部改动。以后上游更新 `服务端` 时，请以本日志、补丁和快照为参照重新合并，不要用运行时存档或旧目录整包覆盖新版本。

## 1. 功能说明

- GM 后台新增独立页面 **采集倍数**（页面标题“野外采集倍数”）。
- 全服开关：`enabled`，默认关闭。
- `multiplier`：允许 1 至 20 的整数，默认 10；页面提供 1×、2×、5×、10×、20× 选项。关闭时保留已选倍率，重新开启直接沿用。
- 仅放大**野外采集节点实际发放的物品类材料（`itemtype === 3`）数量**。例如原始掉落 3 个材料，启用 10× 后本次获得 30 个。
- 只改变最终数量，不改变：
    - 掉落池、随机权重/抽取结果、`drop_ids`；
    - 采集次数、节点完成速度、节点完成成就计数（`worldMaterialCollectionProgress` 仍按一次成功采集 +1）；
    - 宝箱/任务/副本/敌人掉落/货币及其它 `itemtype`；
    - 野外蛋拾取、星盘拾取、剧情/自定义奖励；
    - 家园自动采集（`CollectGetReward`）、农场/生产基地/餐厅等家园产出。
- 实际发放增加后，相关的物品获得统计、任务所需材料的实际持有/消耗链路按真实发放数量工作；这是“多获得了材料”的自然结果。
- 设置保存到 `configs/world-collection-multiplier.json`，当前进程立即生效，无需重开游戏或重启服务端；影响所有玩家之后发生的野外采集。
- 默认配置为关闭、候选倍率 10：

```json
{
    "revision": 1,
    "enabled": false,
    "multiplier": 10
}
```

## 2. 后台接口

- `GET /api/admin/world-collection-multiplier`：读取当前设置（需要已登录管理会话）。
- `POST /api/admin/world-collection-multiplier`：校验并原子保存，返回递增后的 `revision`。
- 保存受后台会话、CSRF、`gmEnabled` 保护；每次保存通过当前版 `store.afterFlush` 检查和执行；过期 `revision` 返回 409，非法倍率/开关类型/多余字段返回 400。
- 环境变量 `LURUKAPS_WORLD_COLLECTION_MULTIPLIER_FILE` 可覆盖设置文件路径，主要用于测试隔离；生产默认仍读取 `configs/world-collection-multiplier.json`。

## 3. 修改文件与哈希

哈希只显示前 16 位；完整 SHA-256 在归档 `manifest.json`、`SHA256SUMS.txt` 和逐文件补丁中。

| 文件                                          | 修改前 SHA-256     | 修改后 SHA-256     | 关键改动                                                                                                          |
| --------------------------------------------- | ------------------ | ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `src/world-collection-multiplier-settings.js` | 修改前不存在       | `40E238F0546767DC` | 新增设置存储、校验、版本冲突、原子写文件；提供 `activeWorldCollectionMultiplier` 与 `scaleWorldCollectionRewards` |
| `configs/world-collection-multiplier.json`    | 修改前不存在       | `B843319C940BDEBF` | 默认配置：`revision:1, enabled:false, multiplier:10`                                                              |
| `src/handlers/world-objects.js`               | `68A76FC9B2CA8396` | `B6CB19DFC10FBD14` | 导入缩放函数；在野外采集奖励进入 `grantRewards` 前、仅对 `collectionMode                                          |     | elemental`调用`scaleWorldCollectionRewards(rewards)` |
| `src/admin-server.js`                         | `5BB1E25B1B439E6E` | `EBD9D71AC89FA7CD` | 导入 `worldCollectionMultiplier`；在 `pet-generation` 路由后增加 `world-collection-multiplier` GET/POST           |
| `web/index.html`                              | `3B5DCAB4B42186B0` | `A5314E3E89A66946` | 新增导航 `data-page="world-collection"`、页面 `#panel-world-collection`、开关/倍率表单                            |
| `web/app.js`                                  | `B5C2F3E9D9852F03` | `01141ACDC6C7E8F1` | 标题/导航/隐藏目标玩家、读取与保存设置、预览/状态/校验逻辑                                                        |
| `web/style.css`                               | `1CA75A02AD2FAC15` | `B0ED7875CB48F2A8` | 采集倍数页面的卡片、开关、状态样式                                                                                |
| `README.md`                                   | `81F25938AA70E81D` | `8B9DE1A80D488A24` | GM 面板说明增加野外采集倍数                                                                                       |
| `test/world-collection-multiplier.test.js`    | 修改前不存在       | `702295167D43AB6B` | 新增 4 项后台/纯函数/真实野外材料/元素采集测试                                                                    |

## 4. 上游更新后的再次移植

### 4.1 合并顺序

1. 先确认前置的两个奇波功能已经存在或已按 `_GM奇波功能移植记录_20261226` 合并（本功能的 `admin-server.js`、`web/*` 快照是在这些功能之后的状态）。
2. 新增 `src/world-collection-multiplier-settings.js` 与 `configs/world-collection-multiplier.json`。
    - 设置校验：只允许字段 `revision`、`enabled`、`multiplier`；`revision` 为 1..0x7fffffff 的整数；`enabled` 为布尔；`multiplier` 为 1..20 的整数。
    - `worldCollectionMultiplierStore(path).save`：先校验旧 `revision` 与新值，再递增 `revision`，写临时文件（`wx`、`flush:true`）后同目录重命名；失败清临时文件。与 `pet-generation-settings.js` 的原子保存模式一致。
    - `activeWorldCollectionMultiplier()`：`enabled ? multiplier : 1`。
    - `scaleWorldCollectionRewards(rewards, multiplier)`：倍率 1 原样返回；否则只对 `reward.itemtype === 3` 浅拷贝并把 `itemnum` 乘以倍率（上限 `0xffffffff`），其它奖励原样返回，不修改原数组。
3. `src/handlers/world-objects.js`
    - 顶部导入 `scaleWorldCollectionRewards`。
    - 在 `WorldObjInteract` 中，完成本次采集选择并构造 `rewards` 后、`if (rewards.length) { rewards = grantRewards(...) ... }` 之前，加：

        ```js
        if (collectionMode || elemental) rewards = scaleWorldCollectionRewards(rewards)
        ```

    - 必须在 `grantRewards` 之前缩放，这样回给客户端、入库、任务/成就同步使用同一批量；只改这个条件分支，不动 `drops` 的宝箱/状态奖励、野外蛋、星盘等分支。不要改 `world-material-count.js` 的“一次完成只计一次”逻辑。
4. `src/admin-server.js`
    - 顶部导入 `{ worldCollectionMultiplier } from './world-collection-multiplier-settings.js'`。
    - 在已有 `write` 定义和 `pet-generation` 路由之后加入：

        ```js
        if (url.pathname === '/api/admin/world-collection-multiplier') {
            if (req.method === 'GET') {
                json(200, worldCollectionMultiplier.get())
                return
            }
            if (!gm.gmEnabled) throw new AdminError(403, '服务端 GM 已关闭')
            const body = await jsonBody(req)
            json(200, await write(() => worldCollectionMultiplier.save(body)))
            return
        }
        ```

5. `web/index.html`
    - 导航在两个奇波工具后增加“采集倍数”按钮，`data-page="world-collection"`，图标任意清晰即可。
    - 在 `#panel-generation` 与 `#panel-tasks` 之间增加 `#panel-world-collection`：`.wc-intro` 说明卡、`#world-collection-multiplier-form`、`#world-collection-fields`、`#wc-enabled`、`#wc-multiplier`、`#wc-save`、`#wc-reload`、`#wc-version`、`#wc-preview`、`#wc-status`。倍率选项含 1/2/5/10/20。
6. `web/app.js`
    - `titles` 加 `'world-collection': '野外采集倍数'`。
    - `navigate`：`#target` 对 `['generation', 'world-collection']` 隐藏；页面加载时调用 `loadWorldCollectionMultiplier()`。
    - `loadGeneration` 相关代码后加入：
        - `worldCollectionFields`/`worldCollectionEnabled`/`worldCollectionSelect`/`worldCollectionSaved`/`worldCollectionBusy`；
        - `worldCollectionMessage`、`readWorldCollectionMultiplier`、`checkWorldCollectionMultiplier`、`renderWorldCollectionMultiplier`、`loadWorldCollectionMultiplier`；
        - 表单 `input`/`change`/`submit` 监听和 `#wc-reload` 点击。
    - 行为：读取时默认禁用控件直至加载成功；变更后启用保存；关闭保存仍保留所选倍率；API 错误显示在 `#wc-status`；成功状态文案区分开启/关闭。
7. `web/style.css`
    - 在“Pet attribute editor”样式前保留 `/* World collection multiplier */` 区块，并让 `#wc-status.invalid` 与生成页错误同色。`.gen-scope`/`.gen-grid` 等生成页通用样式要保留。
8. `README.md`：GM 面板说明增加采集倍数用途与范围。
9. `test/world-collection-multiplier.test.js`：复制并更新路径后运行；该测试通过环境变量使用临时配置，不写线上配置。

### 4.2 合并时必须核对的约束

- 只在 `WorldObjInteract` 的野外采集结算处分派数量，且必须在 `grantRewards` 之前。
- 只缩放 `itemtype === 3`，不要缩放 `drop_ids`、掉落结果、其它奖励类型或采集计数。
- `collectionMode` 覆盖普通材料采集（含 `collectionFinalDrops` / `world_collecting`）；`elemental` 覆盖带元素工具结果的采集。不要扩大到 `drops` 状态奖励（宝箱等）、`wildEggPlan`、星盘拾取或 `CollectGetReward` 家园采集。
- 设置保存必须保留当前版 `afterFlush`/会话/CSRF/gmEnabled/版本冲突校验。
- 该功能默认 `enabled:false`，不要用开发测试的临时倍率配置覆盖线上 `configs/world-collection-multiplier.json`。

## 5. 回归验证

### 5.1 新增测试

归档中的 `test/world-collection-multiplier.test.js` 实际运行 4 项全部通过：

1. GM 设置 API：默认读取、非法值拒绝且不写文件、20× 原子保存/版本递增、旧 revision 409、关闭保留倍率、`gmEnabled=false` 返回 403。
2. 纯缩放函数：只缩放 3 类材料的数量，货币/奇波等其它类型不变，原奖励数组不被修改。
3. 真实野外材料采集：默认原始数量、10×、20× 严格按倍数；只记一次 `worldMaterialCollectionProgress`；重复交互不再给奖；宝箱（`statusReward`）在 20× 下与关闭时奖励完全一致。
4. 真实元素工具采集：10×/20× 数量正确，选择的 `drop_ids` 与关闭时一致，采集完成计数仍为 1。

运行命令（本机 Node 不在 PATH 时使用实际 Node 可执行文件）：

```powershell
$env:LURUKAPS_TABLES = 'E:\Games\AzurPromilia\蓝色星源服务端\配置表\Tables'
node --test --test-concurrency=1 test/world-collection-multiplier.test.js
```

### 5.2 关联回归

- 本次新增测试与 `admin-panel`、`admin-gm-pet-tools`、`gm-pet-generation-wiring` 合计 **20 项全部通过**（2026-12-26）。
- `world-material-count-current.test.js`、`world-elemental-drops-current.test.js`、`world-daily-collection-current.test.js`、`inventory-sync.test.js` 均通过，确认默认关闭时既有采集规则、引导进度、元素掉落、每日刷新和库存同步没有回退。
- `collection-multi-item.test.js`（家园自动采集，未修改该链路）在当前数据环境中的 7 项测试于夹具准备阶段因旧测试所依赖的对象字段不存在而失败，属于本项目当前表/旧测试的数据基线问题；该测试与本次野外采集修改无调用关系。
- 无头 Edge 实际登录 GM 页面通过 6 项 UI 断言：新导航入口、默认关闭且显示 10×、切换开启/20× 后保存按钮可用、保存后文件为 `{enabled:true,multiplier:20,revision:2}`、关闭后保留 20 并升到 revision 3、无未捕获浏览器异常。截图在归档 `evidence/gm-world-collection-smoke.png`。
- 线上 `configs/world-collection-multiplier.json` 最终仍为默认 `revision:1, enabled:false, multiplier:10`；测试和 UI 快速验证只使用临时文件。现有线上 `configs/pet-generation.json` 未被触碰。

## 6. 回退

1. 停止服务端，备份当前数据库。
2. 用归档 `before/` 的 6 个文件覆盖目标对应路径。
3. 删除新增的 `src/world-collection-multiplier-settings.js`、`configs/world-collection-multiplier.json`、`test/world-collection-multiplier.test.js` 和本日志。
4. 重启服务端。回退不清除已经发放到背包的材料。

## 7. 归档目录

归档根目录：`E:\Games\AzurPromilia\蓝色星源服务端\_野外采集倍数移植记录_20261226`

```text
_野外采集倍数移植记录_20261226/
├── 移植修改日志.md
├── manifest.json
├── SHA256SUMS.txt
├── patches/
│   ├── GM-world-collection-multiplier.patch
│   ├── 01-new-world-collection-multiplier-settings.patch
│   ├── 02-new-world-collection-multiplier-config.patch
│   ├── 03-src-handlers-world-objects.patch
│   ├── 04-src-admin-server.patch
│   ├── 05-web-index.patch
│   ├── 06-web-app.patch
│   ├── 07-web-style.patch
│   ├── 08-README.patch
│   └── 09-new-world-collection-multiplier-test.patch
├── before/                 # 功能加入前 6 个文件快照
├── after/                  # 功能完成后 9 个文件快照（含 3 个新文件）
└── evidence/
    └── gm-world-collection-smoke.png
```

`patches/GM-world-collection-multiplier.patch` 在 `before/` 上做过正向应用并逐文件哈希等于 `after/`，也对功能完成后的目标做过反向匹配校验。由于 `before/` 已包含此前奇波功能，本补丁是在 `_GM奇波功能移植记录_20261226` 的 v2 归档之上的增量。
