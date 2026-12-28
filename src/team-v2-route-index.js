// Single-writer metadata cache. Other connections require a process restart.
const indices = new WeakMap()

class TeamRouteIndex {
    #writes = 0n
    #seen = -1n
    #version
    #members
    #routes = new Map()

    constructor(db) {
        this.db = db
        db.function('lurukaps_team_route_dirty', () => {
            this.#writes++
            return null
        })
        db.transaction(() => {
            db.exec(`CREATE TEMP TABLE lurukaps_team_route_version(member_version INTEGER,route_version INTEGER);
                INSERT INTO lurukaps_team_route_version VALUES(0,0);`)
            for (const table of ['team_v2_members', 'team_v2_rooms', 'team_v2_runs'])
                for (const operation of ['INSERT', 'UPDATE', 'DELETE'])
                    db.exec(`CREATE TEMP TRIGGER lurukaps_route_${table}_${operation}
                        AFTER ${operation} ON main.${table} BEGIN
                        UPDATE lurukaps_team_route_version SET
                            ${table === 'team_v2_members' ? 'member_version=member_version+1,' : ''}
                            route_version=route_version+1;
                        SELECT lurukaps_team_route_dirty(); END;`)
        })()
        this.revision = db.prepare('SELECT * FROM temp.lurukaps_team_route_version').safeIntegers(true)
        this.memberRows = db.prepare('SELECT player_id,team_id FROM team_v2_members')
        if (!db.inTransaction) this.#refresh()
    }
    get token() {
        return this.#writes
    }
    #refresh() {
        if (this.#seen === this.#writes) return
        // TEMP revisions roll back with the write. The JS signal may advance
        // on a rollback, but that must not replace a committed cache snapshot.
        const version = this.revision.get(),
            members =
                this.#version?.member_version === version.member_version
                    ? this.#members
                    : new Map(this.memberRows.all().map((row) => [row.player_id, row.team_id])),
            routes = this.#version?.route_version === version.route_version ? this.#routes : new Map()
        this.#members = members
        this.#routes = routes
        this.#version = version
        this.#seen = this.#writes
    }
    member(id, statement) {
        if (this.db.inTransaction) return statement.get(id)
        this.#refresh()
        const team = this.#members.get(id)
        return team === undefined ? undefined : { team_id: team }
    }
    // True only if the committed members are current and this player is none of
    // them. Every write is signalled at once, so that also holds for reads in a
    // transaction that wrote nothing here; after any write the answer is no.
    solo(id) {
        if (!this.db.inTransaction) this.#refresh()
        return this.#seen === this.#writes && !this.#members.has(id)
    }
    route(id, statement) {
        if (this.db.inTransaction) return statement.get(id)
        this.#refresh()
        if (!this.#members.has(id)) return undefined
        // Resolve only this member's room: unrelated malformed room JSON must
        // not newly prevent startup or another player's solo battle.
        if (!this.#routes.has(id)) this.#routes.set(id, statement.get(id))
        const row = this.#routes.get(id)
        return row && { ...row }
    }
}

export function teamRouteIndex(db) {
    if (!indices.has(db)) indices.set(db, new TeamRouteIndex(db))
    return indices.get(db)
}
