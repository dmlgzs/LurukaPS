import { Store } from './store.js'

const steps = [
    ['CSProtoMapLoadFinish', {}],
    ['CSProtoGamePause', { operate: true, game_time: '0' }],
    ['CSProtoGamePause', { operate: false, game_time: '0' }],
]
// Tables, task graphs and codecs load on first use. Without this the first
// player pays for hundreds of file reads while every other client waits.
// Rehearse one login in a private memory database before listening. The live
// database is only read, and no packet or change leaves this function.
export async function warmUp({ protocol, store, createGame, logger = console }) {
    const started = performance.now()
    let sample, rehearsal
    try {
        const recent = store.db
            .prepare(
                'SELECT a.id,a.open_id FROM players p JOIN accounts a ON a.id=p.account_id ORDER BY p.updated_at DESC LIMIT 1',
            )
            .get()
        if (recent) sample = { ...recent, state: store.load(recent.id).state }
        rehearsal = new Store(':memory:', { layoutVersion: 5 })
        const game = createGame(rehearsal)
        if (sample) {
            rehearsal.db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('accounts',?)").run(sample.id - 1)
            rehearsal.login(sample.open_id, () => sample.state, { identityOnly: true })
        }
        const session = {},
            open_id = sample?.open_id ?? 'warm-up'
        let seq = 0
        const call = async (name, value) => {
            const entry = protocol.byName.get(name)
            await game.dispatch(session, {
                id: entry.id,
                seq: ++seq,
                payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0),
            })
        }
        await call('CSProtoLogin', { open_id })
        await call('CSProtoEnterGame', { open_id })
        for (const [name, value] of steps) await call(name, value)
        logger.info?.(`Warm-up finished in ${Math.round(performance.now() - started)} ms`)
        return true
    } catch (error) {
        // An optimisation must never decide whether the server can start.
        logger.warn?.('Warm-up skipped: ' + error.message)
        return false
    } finally {
        rehearsal?.close()
    }
}
