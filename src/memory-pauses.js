import v8 from 'node:v8'
import vm from 'node:vm'

// Every client waits while the main thread collects garbage. Two engine habits
// make that pause several times longer than an ordinary collection.

// Eight seconds after a collection V8 compacts the whole heap to hand memory
// back to the system. That suits a browser tab, not a resident server. Once
// anything was collected, even a small part of the young heap, the engine keeps
// its own delay and silently ignores this. Loading a handful of modules is
// already enough, so call this before every other import is evaluated.
export function keepHeapReserved() {
    if (!process.versions.bun) v8.setFlagsFromString('--gc-memory-reducer-start-delay-ms=2147483647')
}
// Loading tables and codecs ends far above the heap limit, and the first
// marking then has to catch up in one long step. Collect before listening, and
// return the unused memory now: keepHeapReserved stops the engine doing it later.
export function collectStartupGarbage() {
    if (process.versions.bun) {
        globalThis.Bun.gc(true)
        return
    }
    v8.setFlagsFromString('--expose-gc')
    vm.runInNewContext('gc')({ type: 'major', execution: 'sync', flavor: 'last-resort' })
}
