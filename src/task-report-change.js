import reportChanges from '../configs/task-report-changes.json' with { type: 'json' }

// Only adapt the client-owned 9904 tuple. Graph edges, completion receipts
// and rewards continue to use the loaded task. A table update invalidates
// the adaptation once the original condition is no longer present.
export function reportChange(c, task, node, index, condition) {
    if (!c.worldGridActive || condition?.conditionId !== 2519) return
    const rule = reportChanges[task + ':' + node + ':' + index]
    if (!rule || rule.from.type !== condition.contentType) return
    const base = condition.__type_TaskConditionBaseData
    if (base?.conditionInfoId !== rule.info || !!base.unneedCompleted !== rule.optional) return
    const scene = base.__type_TaskCondInSceneData
    const npc = base.__type_TaskCondActiveNPCTriggerData
    const target = scene?.sceneId ?? (npc?.isNowCreate ? npc.npcData?.createNpcId : npc?.createNpcId)
    const map = scene?.sceneId ?? (base.mapData?.sceneId || npc?.npcData?.sceneId || 0)
    if (target === rule.from.target && map === rule.from.map) return rule.to
}
