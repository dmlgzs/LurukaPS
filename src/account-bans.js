import { ErrorCode } from './error-codes.js'

// 2099-12-31 23:59:59 +08:00, the end of bans once saved as permanent (0).
const LONG_BAN_END = 4102415999
// Kickout.timestamp is uint32. A later end is enforced here all the same, but
// the client can only show this moment (2106-02-07) for it.
const LATEST_SHOWN_END = 0xffffffff

// Bans belong to the account, not to the player's save, so restoring a backup
// neither lifts nor brings back a ban. Rows are few and read on every entry;
// they stay in memory and every change is written through.
export class AccountBans {
    #rows
    constructor(db) {
        this.db = db
        db.exec(`CREATE TABLE IF NOT EXISTS account_bans (
            account_id INTEGER PRIMARY KEY, until INTEGER NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL
        )`)
        this.#rows = new Map(
            db
                .prepare('SELECT account_id,until,reason,created_at FROM account_bans')
                .all()
                .map(({ account_id, until, reason, created_at }) => [
                    account_id,
                    { until: until || LONG_BAN_END, reason, createdAt: created_at },
                ]),
        )
        this.insert = db.prepare(`INSERT INTO account_bans(account_id,until,reason,created_at) VALUES (?,?,?,?)
            ON CONFLICT(account_id) DO UPDATE SET until=excluded.until,reason=excluded.reason,created_at=excluded.created_at`)
        this.remove = db.prepare('DELETE FROM account_bans WHERE account_id=?')
    }
    active(id, now) {
        const ban = this.#rows.get(id)
        return ban?.until > now ? ban : null
    }
    // `also` commits together with the ban, such as its audit row.
    change(id, ban, also) {
        this.db
            .transaction(() => {
                if (ban) this.insert.run(id, ban.until, ban.reason, ban.createdAt)
                else this.remove.run(id)
                also?.()
            })
            .immediate()
        if (ban) this.#rows.set(id, ban)
        else this.#rows.delete(id)
    }
}

// The same client path fills the text of error 10056 ("disconnected, reason: …")
// with Kickout.reason. Nothing stops the player from logging in again.
export function kickNotice(game, id, reason) {
    return {
        ...game.packet('CSProtoKickOffline', { uid: id, uuid: String(id), reason }),
        error: ErrorCode.KickOffMsg,
    }
}

// Client LoginManager.OnReceiveCSProtoKickOffline -> ShowBanNetTip: error 10009
// formats errorCode 10009 with Kickout.uuid (UID), timestamp and reason, closes
// the socket and returns to the login screen. An EnterGame reply carrying the
// same error has no such data and would show the unfilled text.
export function banNotice(game, id, ban) {
    return {
        ...game.packet('CSProtoKickOffline', {
            uid: id,
            uuid: String(id),
            timestamp: Math.min(ban.until, LATEST_SHOWN_END),
            reason: ban.reason,
        }),
        error: ErrorCode.Ban,
    }
}
