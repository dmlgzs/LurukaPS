import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { applyLayoutUpgrade, planLayoutUpgrade } from './layout-upgrade.js'

function requireCleanPath(file) {
    for (const suffix of ['-journal', '-wal', '-shm']) {
        if (fs.lstatSync(file + suffix, { throwIfNoEntry: false }))
            throw Error('Unresolved SQLite recovery file: ' + file + suffix)
    }
}

function syncDirectory(dir) {
    if (process.platform === 'win32') return
    const fd = fs.openSync(dir, 'r')
    try {
        fs.fsyncSync(fd)
    } finally {
        fs.closeSync(fd)
    }
}

async function backUp(file, label, announce) {
    const dir = path.join(path.dirname(file), 'backups')
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, path.parse(file).name + '-' + label + '.sqlite')
    announce(target)
    const reader = new Database(file, { readonly: true, fileMustExist: true })
    try {
        const partial = target + '.partial'
        fs.closeSync(fs.openSync(partial, 'wx', 0o600))
        await reader.backup(partial)
        fs.renameSync(partial, target)
    } finally {
        reader.close()
    }
    syncDirectory(dir)
    return target
}

// Bring an existing v5 file up to the tables, columns and kinds this code
// writes. A file that lacks nothing is only read.
async function prepareLayout(db, file, logger) {
    // Store reports an experimental v5 file itself.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('players') WHERE name='layout_version'").get()) return
    const { Store } = await import('./store.js')
    const reference = new Store(':memory:', { layoutVersion: 5 })
    try {
        db.pragma('busy_timeout = 5000')
        db.pragma('foreign_keys = ON')
        db.pragma('synchronous = FULL')
        const plan = planLayoutUpgrade(db, reference.db)
        for (const note of plan.notes) logger.info('SQLite v5 layout: ' + note)
        if (!plan.pending) return
        // Additions leave every stored row alone. Rebuilding a table does not.
        if (plan.rebuild.length)
            await backUp(file, 'v5-' + new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID(), (target) =>
                logger.info(`Rebuilding ${plan.rebuild.join(', ')} for this version. Backup: ${target}`),
            )
        applyLayoutUpgrade(db, reference.db, plan)
        const added = [
            ...plan.create,
            ...plan.add.map(([table, column]) => table + '.' + column),
            ...plan.rebuild.map((table) => table + ' (rebuilt)'),
            ...plan.index,
        ]
        logger.info('SQLite v5 layout updated: ' + added.join(', '))
    } finally {
        reference.close()
    }
}

// Store.openServer holds the same owner lock through publication and normal operation.
export async function prepareStorage(file, logger) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return requireCleanPath(file)
    const db = new Database(file, { fileMustExist: true, timeout: 0 })
    let stage, backup, report
    try {
        const version = db.pragma('user_version', { simple: true })
        if (version === 5) return await prepareLayout(db, file, logger)
        if (version === 0) return
        if (version !== 3 && version !== 4) throw Error('Unsupported player database version ' + version)
        if (!stat.isFile() || stat.nlink > 1)
            throw Error('Automatic migration requires a regular database without aliases')
        const { buildStorage } = await import('../scripts/migrate-storage.mjs')
        const { verifyStorage } = await import('../scripts/verify-storage.mjs')
        // Exclude other SQLite writers while the backup and candidate use separate readers.
        db.exec('BEGIN IMMEDIATE')
        const id = new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID()
        stage = file + '.partial-' + id
        backup = await backUp(file, 'v' + version + '-' + id, (target) =>
            logger.info(`Upgrading SQLite v${version} to v5. Backup: ${target}`),
        )
        syncDirectory(path.dirname(file))
        report = await buildStorage(backup, stage)
        verifyStorage(file, stage)
    } finally {
        db.close()
    }
    // No rename-away gap. A restart sees either the original or the verified v5.
    requireCleanPath(file)
    requireCleanPath(stage)
    fs.renameSync(stage, file)
    syncDirectory(path.dirname(file))
    logger.info(
        `SQLite v5 verified: ${report.players} players, ${report.omittedRuntimeJournals} runtime journals omitted. Backup: ${backup}`,
    )
}
