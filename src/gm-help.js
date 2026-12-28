const sections = [
    [
        'GM 指令说明（1/4）：物品与货币',
        '在世界聊天输入指令，参数用空格分隔；/help 仅向自己显示本说明。',
        '/item <id> <数量>（/additem）：添加普通物品。',
        '/give <类型> <id> <数量> [奇波特殊类型]：类型5可追加0普通/1异色/2闪光/3闪光异色/4星彩/5闪光星彩，也可用中文名称。',
        '/gold <数量>：添加尤尼；/diamond <数量>：添加秘虹晶。',
        '/giveall：普通物品各999，单件物品补齐1件，并补齐每种魂器。',
        '/giveallgifts：角色礼物及有效角色宿舍家具各999。',
        '/monthcard <份数>：购买对应份数的本地模拟月卡。',
    ].join('\n'),
    [
        'GM 指令说明（2/4）：角色与战斗',
        '/giveallheroes（/allheroes）：补齐当前可用的永久角色，不重复发放。',
        '/giveallpets（/allpets）：补齐当前可用的永久奇波，需要足够的已解锁盒子空位。',
        '/unlockallsaddles（/allsaddles）：补齐当前配置中的骑鞍。',
        '/level <等级>：设置玩家等级并清空当前经验；等级须在当前表中存在。',
        '/statboost [on|off]：当前连接内，编队角色及奇波攻击/防御/生命上限各+10000；默认on，不叠加，重连失效。',
        '/catchalways [on|off]：当前连接后续合法捕捉必成；默认on，off恢复概率，重连失效，不补改旧结果。',
        '/heal：恢复已拥有角色的生命和SP，并解除死亡状态。',
        '/duelsp <奇波配置ID或GUID>：充满当前对决中己方存活手牌的技能能量，供预览测试；仅本场生效。',
    ].join('\n'),
    [
        'GM 指令说明（3/4）：任务、地图与家园',
        '/acceptall [dev]：接取当前可接的未完成非主线任务；dev额外包含开发测试任务。',
        '/cleardevtasks：移除当前活动中的开发测试任务。',
        '/taskgoal：完成当前任务流程的第一个未完成目标，不是完成整条任务。',
        '/tp <出生点id>（/teleport）：传送至world_borthpos中的配置点。',
        '/unlockpoints（/allpoints）：解锁当前可用传送点。',
        '/unlockmaps：标记解锁全部世界地图，并解锁当前可用传送点。',
        '/finishwait [all|hatch|production|farm]：立即完成家园的孵化、生产、种植等待，默认全部；未浇水的作物除外。',
    ].join('\n'),
    [
        'GM 指令说明（4/4）：参数与示例',
        '/help：再次显示帮助；[]为可选参数，<>为必填参数，输入时不要带括号。',
        '数量和份数为1至1000000的整数；ID须有效，唯一奖励通常只能发1件。',
        '常用奖励类型：1角色、3普通物品、5奇波、9魂器、10货币、25骑鞍。',
        '示例：/item 300000 10、/gold 10000、/level 20、/statboost off。',
        'GM默认开启；服务端LURUKAPS_ENABLE_GM=0时，指令（含/help）不可用。',
    ].join('\n'),
]

export const gmHelpText = sections.join('\n\n')
export const gmHelpMessages = sections
