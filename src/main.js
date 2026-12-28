import { keepHeapReserved } from './memory-pauses.js'
import packageInfo from '../package.json' with { type: 'json' }

// Keep every other module behind a dynamic import: loading them collects
// garbage for the first time, and from then on the engine ignores this.
keepHeapReserved()

if (process.argv.includes('--version')) {
    console.log(`LurukaPS ${packageInfo.version}`)
} else if (process.argv.includes('--check-runtime')) {
    const { checkRuntime } = await import('./runtime-check.js')
    console.log(JSON.stringify(await checkRuntime()))
} else {
    const [{ configuration, tableDirectory }, { requireTableDirectory, reportStartupError }] = await Promise.all([
        import('./config.js'),
        import('./startup-error.js'),
    ])
    let config
    try {
        config = configuration({ adminByDefault: true, recordSlowRequests: true })
        if (process.argv.includes('--mutation-test')) config.mutationTest = true
        requireTableDirectory(config.tables)
        const { startServer } = await import('./server.js')
        const server = await startServer(config)
        console.log(
            `LurukaPS ${server.game.protocol.clientVersion ?? config.version}: TCP ${server.tcp.address().address}:${server.tcp.address().port}, HTTP ${server.web.address().port}`,
        )
        console.log(
            `Runtime ${server.runtime.revision}; local payments=${server.runtime.offlinePayments}; handlers=${server.game.handlers.size}; source=${config.base}`,
        )
        console.log('Local sandbox: client connection and gameplay compatibility still under validation.')
        if (server.admin) {
            const address = server.admin.server.address(),
                host = address.address === '0.0.0.0' ? '127.0.0.1' : address.address === '::' ? '::1' : address.address,
                urlHost = host.includes(':') ? `[${host}]` : host
            console.log(`GM panel: http://${urlHost}:${address.port}/gm/`)
            console.log(`GM login key: ${config.adminKey}`)
            console.log(
                config.adminKeyGenerated
                    ? 'GM key: generated for this start; restarting the server generates a new key.'
                    : 'GM key: using LURUKAPS_ADMIN_KEY / AZUR_ADMIN_KEY from configuration.',
            )
        } else console.log('GM panel: disabled (LURUKAPS_ADMIN_ENABLED=0).')
        let closing = false
        for (const signal of ['SIGINT', 'SIGTERM'])
            process.on(signal, async () => {
                if (closing) return
                closing = true
                try {
                    await server.close()
                } catch (error) {
                    process.exitCode = 1
                    console.error('Shutdown did not complete, pending state may not have been saved.', error)
                }
            })
    } catch (error) {
        process.exitCode = 1
        await reportStartupError(error, { tables: config?.tables ?? tableDirectory() })
    }
}
