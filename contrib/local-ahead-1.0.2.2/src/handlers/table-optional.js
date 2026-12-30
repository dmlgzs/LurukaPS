import { tableExportManifest } from '../table-source.js'

// Tables.get() throws for a table that is not part of the export. The export
// manifest is the project's only sanctioned way to distinguish "definition not
// shipped in this client version" from a missing or corrupt file, so optional
// feature code reads through here. A real read error is never replaced by [].
export function optionalRows(tables, name) {
    const manifest = tableExportManifest(tables)
    if (manifest && !manifest.names.has(name)) return []
    return tables.get(name)
}
