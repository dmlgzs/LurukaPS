import fs from 'node:fs'
import path from 'node:path'

// statfs(2) magic numbers of file systems shared with another machine.
const remoteTypes = new Set([
    0x6969, // NFS
    0x517b, // SMB
    0xff534d42, // CIFS
    0xfe534d42, // SMB2
    0x65735546, // FUSE: vmhgfs-fuse, sshfs
    0x01021997, // 9P: WSL drives, virtio shares
    0xbacbacbc, // legacy vmhgfs
])
export function isNetworkPath(directory, { platform = process.platform, realpath, statfs } = {}) {
    // Native realpath resolves mapped drive letters to their UNC share.
    const full = (realpath ?? fs.realpathSync.native)(path.resolve(directory))
    if (platform === 'win32') return /^\\\\(?![?.]\\(?!UNC\\))/i.test(full)
    return remoteTypes.has(Number((statfs ?? fs.statfsSync)(full).type) >>> 0)
}
// WAL needs memory shared by every connection, which SQLite does not support
// on network file systems. Those paths keep the rollback journal.
export function selectJournalMode(requested, filename, logger, detect = isNetworkPath) {
    if (requested !== 'wal' || filename === ':memory:') return 'delete'
    let remote
    try {
        remote = detect(path.dirname(path.resolve(filename)))
    } catch (error) {
        logger?.warn?.('Database location check failed, WAL disabled: ' + error.message)
        return 'delete'
    }
    if (remote) logger?.warn?.('Database is on a network path, WAL disabled. Use a local disk for normal play.')
    return remote ? 'delete' : 'wal'
}
