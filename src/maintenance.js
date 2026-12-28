import { ErrorCode } from './error-codes.js'

// While maintenance lasts nobody can enter the game. It is stored, so a server
// restarted during maintenance stays closed. An `until` of zero has no end.
export class Maintenance {
    #row
    constructor(db) {
        this.db = db
        db.exec(`CREATE TABLE IF NOT EXISTS server_maintenance (
            id INTEGER PRIMARY KEY CHECK(id=1), until INTEGER NOT NULL, started_at INTEGER NOT NULL
        )`)
        const row = db.prepare('SELECT until,started_at FROM server_maintenance').get()
        this.#row = row ? { until: row.until, startedAt: row.started_at } : null
        this.write = db.prepare(`INSERT INTO server_maintenance(id,until,started_at) VALUES (1,?,?)
            ON CONFLICT(id) DO UPDATE SET until=excluded.until,started_at=excluded.started_at`)
        this.remove = db.prepare('DELETE FROM server_maintenance')
    }
    active(now) {
        return this.#row && (!this.#row.until || this.#row.until > now) ? this.#row : null
    }
    // `row` null ends it. `also` commits with it, such as its audit row.
    save(row, also) {
        this.db
            .transaction(() => {
                if (row) this.write.run(row.until, row.startedAt)
                else this.remove.run()
                also?.()
            })
            .immediate()
        this.#row = row
    }
}

// Client LoginManager.OnReceiveCSProtoKickOffline shows the text of this error,
// "服务器正在维护中", closes the socket and returns to the login screen. Before
// connecting, PatchSlot.CheckCallBack reads the server's `state` and shows its
// own maintenance text for any value but zero.
export const MAINTENANCE_STATE = 1
export function maintenanceNotice(game) {
    return { ...game.packet('CSProtoKickOffline', {}), error: ErrorCode.KickByGM }
}
