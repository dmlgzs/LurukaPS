# NPC 宠物对决死亡结算报错修复日志

- 日期：2026-12-26（Asia/Shanghai）
- 目标服务端：`E:\Games\AzurPromilia\蓝色星源服务端\服务端`
- 归档目录：`E:\Games\AzurPromilia\蓝色星源服务端\_NPC宠物对决死亡结算修复记录_20261226`
- 修复前备份：`E:\Games\AzurPromilia\蓝色星源服务端\_NPC宠物对决死亡结算修复前备份_20261226`

## 现象

宠物对决（NPC 竞技场）中，服务端收到 `CSProtoBattleInfoReduce` 时出现原生异常：

```text
Cannot convert null to a BigInt
```

`data/protocol-errors.jsonl` 记录了三次失败请求（UTC 2026-12-26T07:33:39Z、07:33:54Z、07:34:04Z）。异常使整次事务回滚，客户端提交的该批伤害、HP、评分和击败通知都没有落盘；玩家侧表现为对决胜点或击败结算未生效。后续出现的 `CSProtoGamePause: NPC arena presentation or settlement cannot be paused` 是另一个独立的状态校验：NPC 召唤演出或结算阶段不允许开始暂停，不是本次 BigInt 异常的根因。

## 根因与调用链

`src/handlers/combat.js` 的 `reduceBattleInfo` 在伤害把目标 HP 扣到 0 时，无论该目标是否属于普通世界敌人，都会把它加入 `deadGroups`：

```js
if (died) deadGroups.add(id)
```

随后同一请求末尾执行：

```text
for (const id of deadGroups) finishEnemyGroupRelations(c, id)
```

NPC 宠物对决的角色是竞技场专用的 kind 20 身份，不是普通世界的敌人容器。对这类 id：

1. `combatEnemyRoot(id)` 只接受 kind 3/4/7，返回 `null`；
2. `finishEnemyGroupRelations` 最终进入 `finishCaughtGroupRelations`；
3. `groupMembers` 用 `null` 作为根节点调用 `enemyDefinition`；
4. `src/enemy-state.js:108` 的 `BigInt(uuid)` 收到 `null`，抛出 `Cannot convert null to a BigInt`。

因此出错位置虽在 `enemy-state.js`，责任在 `combat.js` 把竞技场角色误交给普通世界敌人分组结算。竞技场角色的击败统计、积分、击杀通知与结算由 `recordNpcArenaDeaths`、`recordArenaHpStatistics` 等竞技场路径处理，不应进入世界地图的 `deadGroups` 清理。

## 修改

文件：`src/handlers/combat.js`，仅一处条件加护栏：

```diff
-                    if (died) deadGroups.add(id)
+                    // NPC duel actors use kind20 identities and have no world enemy
+                    // group. Their deaths are settled by the arena statistics path;
+                    // adding them here makes the ordinary world cleanup treat the
+                    // non-world UUID as an enemy root (null) and throw.
+                    if (died && !definition.npc_duel) deadGroups.add(id)
```

没有改动伤害量、死亡判定、竞技场计分、奖励、存档结构或玩家数据；普通世界敌人在死亡时仍按原逻辑进入 `deadGroups`。

## 验证

- 复现：从当前数据库快照重新激活同一场对决后，用日志中的三条原始 `CSProtoBattleInfoReduce` 请求回放；修复前均在同一路径抛 `Cannot convert null to a BigInt`，堆栈为 `enemy-state.js:108 → groupMembers → finishCaughtGroupRelations → finishEnemyGroupRelations → reduceBattleInfo:1160`。
- `node --test test/npc-arena-kill-notify-current.test.js`：修复前失败，修复后 **1/1 通过**；该测试真实提交击杀敌方竞技场宠物的致命伤害，并检查 HP、积分、击杀通知与 ACK 顺序。
- `node --test test/npc-arena*.test.js`（38 个文件，55 项测试）：修复前 **37 通过 / 18 失败**，修复后 **43 通过 / 12 失败**。新增通过的 6 项均与竞技场伤害或死亡结算相关：
  - `accepted own death restores table PlayerCost immediately and atomically without duplicate refunds`
  - `accepted enemy death restores NpcCost and enables a real replacement without sending NPC points as player points`
  - `current10705 executes configured guide cost once after real prerequisites, with rollback and no UID replay`
  - `11103 stops the returned caster once and the surviving attacker only when its last opponent dies`
  - `accepted NPC10705 emits one10757 after HP and score, with whole-request rollback and no duplicate death notices`
  - `late arena bullet damage remains valid after owner death and each batch acknowledges final target HP`
- 其余 12 项在修复前的同一套测试中也失败，主要来自当前表数据的 `Time condition identity or clock is malformed` 等既有基线问题，不是本次改动引入，也不在本修复范围内。

## 生效方式

`src/handlers/combat.js` 是服务启动时加载的代码。需要**重启实际运行的服务端进程**后生效；无需回档、删除存档或重新开始对决。重启后如果服务端还开着旧的 `data/protocol-errors.jsonl`，可保留它作为修复前的对照。
