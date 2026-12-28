import path from 'node:path'
export { createMutationSourceRuntime } from './pet-mutation-source.js'
export { registerPetMutations } from './handlers/pet-mutation.js'

// Explicit --mutation-test only. Use the configured ports so the same local
// client works without edits, but never use the normal save or remote binds.
export function isolatedSettings(config) {
    const directory = path.join(config.base, 'data', 'mutation-test')
    const database = path.join(directory, 'azur.sqlite')
    if (config.database && path.relative(path.resolve(config.database), path.resolve(database)) === '') {
        throw new Error('Mutation test database must differ from the configured normal server database')
    }
    return {
        ...config,
        database: config.database === ':memory:' ? ':memory:' : database,
        diagnosticsFile: path.join(directory, 'protocol-errors.jsonl'),
        slowRequestFile: path.join(directory, 'slow-requests.jsonl'),
        host: '127.0.0.1',
        publicHost: '127.0.0.1',
        adminHost: '127.0.0.1',
        serverDescription: 'LurukaPS [LOCAL mutation test]',
    }
}
