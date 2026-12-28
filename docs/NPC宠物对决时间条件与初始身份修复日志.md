# NPC 宠物对决时间条件与初始身份修复日志

- 日期：2026-12-26（Asia/Shanghai）
- 目标服务端：`E:\Games\AzurPromilia\蓝色星源服务端\服务端`
- 归档目录：`E:\Games\AzurPromilia\蓝色星源服务端\_NPC宠物对决时间与演员身份修复记录_20261226`
- 修复前备份：`E:\Games\AzurPromilia\蓝色星源服务端\_NPC宠物对决时间与演员身份修复前备份_20261226`
- 这是 `_NPC宠物对决死亡结算修复记录_20261226` 的后续修复；前一次对 `src/handlers/combat.js` 的修复保留不变。

## 一、竞技场结算持续报 `Time condition identity or clock is malformed`

### 现象

宠物对决结束后，服务端持续打印：

```text
Arena update: Time condition identity or clock is malformed
Production update: Time condition identity or clock is malformed
```

日志中一次对决可重复出现数十次。它不是普通提示：异常会让整个结算事务回滚，结果、奖励、记录和后续退出流程都没有提交，所以每一拍都会再次重试、再次失败。使用哪个奇波结束对局、结束于哪一个毫秒不同，表现会不一致；代码里没有“嘟噜”专用分支。

### 根因

`tickNpcArena` 会通过 `arenaContext` 把上下文切换到毫秒精度的竞技场时钟，`c.now = arenaMillis(c) / 1000`，例如 `1798271803.289`。竞技场结束或结算时会调用 `notifyJourney`；`journeyModel.timeFacts` 再把该 `c.now` 交给 `conditionTimeValue` / `conditionTimeWindow`。这两个函数要求 `now` 是 uint32 秒（`Number.isSafeInteger`），于是带毫秒小数的合法时钟被误判为 malformed，导致结算事务抛出并回滚。

`conditionTimeValue` 之后还要用 `BigInt(now)` 比较，因此仅在 `conditionTimeWindow` 去掉校验并不够，两个入口都必须先把瞬时时间归一到“包含当前时刻的整数秒”。

### 修改

`src/condition-time.js` 新增 `epochSeconds(now)`：有限数值向下取整，非数值保持原样让既有校验继续拒绝。`conditionTimeWindow` 和 `conditionTimeValue` 入口都先用它归一 `now`。时间窗仍是闭区间，判断语义不变。

`test/hot-update-conditions-current.test.js` 增加半秒边界的回归断言：时间窗结束时加 `0.5` 秒仍归属结束秒。

### 验证

- `node --test test/hot-update-conditions-current.test.js`：**2/2 通过**。
- `npc-arena*.test.js` 全套：修复前（仅有上一轮 BigInt 修复时）**43 通过 / 12 失败**；修复后、加入本轮新增用例前 **48 通过 / 7 失败**，本轮让 5 项结算相关用例恢复通过；最后加入 1 项时间条件新用例后 **49 通过 / 7 失败**。
- 这 5 项由失败转为通过：
  - `new10740 success_time uses proven elapsed seconds and preserves an existing legacy completion receipt`
  - `subsecond proven success keeps the nonzero completion sentinel without changing displayed elapsed time`
  - `10786 at the terminal score boundary cannot pause the ending story and leaves settlement to the normal tick`
  - `current arena result reports elapsed time, plays stage3 then exits once without replaying entry or rewards`
  - `passive score exhaustion publishes stage3 and EXIT together without a last-kill wait`
- 其余 7 项在修复前同样失败（测试数据缺 owned pet、已有尸体时序断言等旧基线），不是本轮引入。

## 二、`CSProtoSkillTimelinePosInfo` 报 `Skill timeline scene actor identity changed`

### 现象

日志文件中记录到一次：

```text
2026-12-26T07:51:59.460Z CSProtoSkillTimelinePosInfo code=1007
Skill timeline scene actor identity changed
```

请求来自 NPC 竞技场的一位敌方宠物。技能演出位置同步本身不应失败。

### 根因

`initializeNpcDuelBattle` 初始化 `battle.entities[uuid]` 时只写入了 `uuid/hp/sp/alive_state/updated_at/owner_id/npc_duel`，没有写入 `config_id`。但竞技场角色出现后，客户端在首次 HP 战斗报告到达之前就可能发送 `SkillTimelinePosInfo`。`requireSkillVisualActor` 比较 `entity.config_id === definition.config_id`，此时前者是 `undefined`，于是把合法的首次演出包误判成“actor identity changed”。

### 修改

`src/npc-kibo-battle.js` 初始化每个竞技场实体时直接写入 `config_id: info.pet_conf_id`，让身份从创建起就完整。后续 HP 报告仍会用同一权威 definition 覆盖同一字段，不改变血量、技能、计分或客户端战斗协议。`test/npc-arena-pet-timeline-current.test.js` 新增“首次 HP 报告前即可同步时间轴”回归用例（修复前实测会报同一 1007，修复后通过）。

### 验证

- `node --test test/npc-arena-pet-timeline-current.test.js`：**3/3 通过**（原 2 项 + 新增 1 项）。
- `npc-arena*.test.js` 全套：**56 项，49 通过 / 7 失败**；新增用例通过，没有新增回归。

## 关于 `CSProtoGamePause`

`CSProtoGamePause: NPC arena presentation or settlement cannot be paused` 是已有状态保护：NPC 召唤演出阶段或对决已经进入结算后，服务端拒绝开始一次暂停；对应的解除暂停请求仍可接受。它是正常的请求拒绝，不是本次要修的 tick 异常，也没有改动这条规则。

## 生效方式

本轮修改了 `src/condition-time.js` 和 `src/npc-kibo-battle.js`，均是启动时加载的源码。需要**重启实际运行的服务端进程**后生效。无需回档、替换存档或把“嘟噜”从编队中移除；玩家数据未改。
