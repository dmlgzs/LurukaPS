# 孵化加速 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有 GM 倍率页新增独立“孵化加速”开关（默认关闭，10×/20×），立即加速进行中和之后的孵化。

**Architecture:** 复用 `world-collection-multiplier` 的配置、校验、原子保存和 API。`hatchSeconds()` 在原有科技/工人/最低时长计算完成后除以倍率（向上取整，最少 1 秒）；在孵托管任务每拍重算 `entry.seconds`，旧式任务由 `retimeProduction()` 按已完成比例重排，因此无需改蛋、队列或领奖逻辑。

**Tech Stack:** Node.js ESM、原生 HTML/JS GM 页面、仓库现有 `node:test` 回归。

**Spec:** 用户已确认的推荐方案：复用现有倍率页；默认关闭；10×/20×；对正在进行和之后的孵化生效；关闭后恢复原速。

## Global Constraints

- 默认 `hatchSpeedEnabled: false`、`hatchSpeedMultiplier: 10`；倍率只允许整数 `10` 或 `20`。
- 不改孵化产物、概率、资质、基因、队列数量、奖励、消耗或领取凭据；已完成/已领取不受影响。
- 现有三个运行时开关和 revision 原值保留；只在配置中增加两个新字段并把 revision 加一。
- 旧配置缺新字段时按关闭/10× 载入；沿用单次保存只增一次 revision。

## Review Focus

- 关闭开关后当前蛋恢复原速，已完成进度不丢。
- 加速后有效时长向上取整且至少 1 秒，不出 0 秒或非整数。
- 10×/20× 以外的值、非布尔开关、旧配置和并发 revision 冲突均按现有规则处理。
- 停用后在孵任务不意外完成、不重复扣粮或领奖。
- UI 保存失败/切换其他倍率时，另外两项倍率不丢失。

---

### Task 1: 扩展倍率配置与 API

**Files:** Modify `src/world-collection-multiplier-settings.js`; test `test/world-collection-multiplier.test.js`.

**Interfaces:** `checkedWorldCollectionMultiplier(value)` 返回新增两字段的冻结对象；新增 `activeHatchSpeedMultiplier(): 1|10|20`、`accelerateHatchSeconds(seconds, multiplier): positive integer`。

- [ ] 先加失败断言：旧三字段配置得到 `hatchSpeedEnabled:false,hatchSpeedMultiplier:10`；新字段非法值抛错；API 可只开启孵化加速、保留另外两项开关及 revision 单调递增。
- [ ] 扩展字段白名单与默认值、校验、active helper；保持原倍率逻辑不变。
- [ ] 直接运行 `node test/world-collection-multiplier.test.js`，确认通过。

### Task 2: 接入孵化时长并验证实时生效

**Files:** Modify `src/hatching-time.js`; test `test/world-collection-multiplier.test.js`（复用已隔离的临时配置）。

**Interfaces:** `hatchSeconds()` 保持原签名，只把最终 `seconds` 交给 `accelerateHatchSeconds`。

- [ ] 先加失败断言：`accelerateHatchSeconds(601,10)===61`、`(3,10)===1`、关闭时原样返回；用真实当前表的 `hatchSeconds()` 对照关闭/10×/20×，确认最终有效时长恰为向上取整；切回关闭恢复原值。
- [ ] 仅改 `hatchSeconds()` 返回值，不动已有减时、科技、工人、最低时长公式。
- [ ] 运行真实材料副本/现有孵化测试，确认开启或关闭均可启动、推进、取消和领取，托管在孵任务的 `entry.seconds` 下一拍使用新值。

### Task 3: GM 页面与说明

**Files:** Modify `web/index.html`, `web/app.js`, `README.md`; create `docs/孵化加速功能日志.md`.

- [ ] 倍率页增加第三张独立卡片：`#hs-enabled` 复选框、`#hs-multiplier` 仅 10/20 选项、`#hs-preview`；默认关闭/10×，保存后立即生效。
- [ ] 表单读写加入两个字段；有效倍率只允许 10/20；保存文案包含三项状态；不改另两项保存语义和 disabled 行为。
- [ ] 更新说明：只缩短最终有效孵化秒数，不改变蛋/奖励/概率/队列/消耗。

### Task 4: 备份、安装与完整验证

**Files:** Modify runtime `configs/world-collection-multiplier.json` revision 5→6，旧值保留并新增关闭/10×。

- [ ] 备份全部受管理文件及配置后安装。
- [ ] 运行 7 个本地回归文件（新增孵化用例）、上游孵化计时/队列相关测试、Prettier 和 JS 语法检查。
- [ ] 用无头 Edge 验证页面显示第三卡片、默认关闭/10×、可切换20×并保存，另两项设置不变。
- [ ] 逐文件 SHA-256 校验安装目录与测试树一致，写功能记录和回退说明。
