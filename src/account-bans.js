import { ErrorCode } from './error-codes.js'

// 2099-12-31 23:59:59 +08:00. The client only fills in the ban text when it
// gets an end time, so there is no permanent ban, only this latest end.
export const LATEST_BAN_END = 4102415999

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
                    // Bans saved as permanent (0) before this limit existed.
                    { until: until || LATEST_BAN_END, reason, createdAt: created_at },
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

// Client LoginManager.OnReceiveCSProtoKickOffline -> ShowBanNetTip: error 10009
// formats errorCode 10009 with Kickout.uuid (UID), timestamp and reason, closes
// the socket and returns to the login screen. An EnterGame reply carrying the
// same error has no such data and would show the unfilled text.
export function banNotice(game, id, ban) {
    return {
        ...game.packet('CSProtoKickOffline', {
            uid: id,
            uuid: String(id),
            timestamp: ban.until,
            reason: ban.reason,
        }),
        error: ErrorCode.Ban,
    }
}
