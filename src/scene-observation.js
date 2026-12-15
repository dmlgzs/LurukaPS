import { isDeepStrictEqual } from 'node:util'

// One observation window per live client. Its key is published with a
// successful player generation, never as part of the persistent save.
const windows = new WeakMap()

function onlyWorkClock(previous, next) {
    const a = previous.collections.get('home')?.value.head
    const b = next.collections.get('home')?.value.head
    if (!a?.productionWork || !b?.productionWork) return false
    return isDeepStrictEqual(
        { ...a, productionWork: { ...a.productionWork, settledAt: b.productionWork.settledAt } },
        b,
    )
}

function clean({ changes, index }, previous) {
    if (changes.core.length || changes.position.length) return false
    for (const [kind, key] of changes.rows) {
        if (
            kind.startsWith('enemyPresentation:') ||
            kind === 'enemyActivations' ||
            (kind === 'checkpoint' && key === 'nextEnemyGeneration')
        )
            continue
        return false
    }
    for (const [name] of changes.collections) {
        if (name === 'worldObjectAoi.agents') continue
        if (name !== 'home' || !onlyWorkClock(previous, index)) return false
    }
    return true
}

export function sceneObservation(game, session, now) {
    if (
        !session.entered ||
        game.store.layoutVersion !== 5 ||
        game.store.commitHook ||
        game.teamV2.runs.routingVersion.get(session.id)?.run_id
    )
        return
    let window = windows.get(session)
    if (
        !window ||
        window.now !== now ||
        window.tables !== game.tables ||
        window.policy !== game.productionWorkPolicy ||
        window.token !== session.token
    ) {
        window = { now, tables: game.tables, policy: game.productionWorkPolicy, token: session.token, key: Symbol() }
        windows.set(session, window)
    }
    return { key: window.key, clean }
}
