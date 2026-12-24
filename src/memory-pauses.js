import v8 from 'node:v8'
import vm from 'node:vm'

// Every client waits while the main thread collects garbage. Two engine habits
// make that pause several times longer than an ordinary collection.

// Eight seconds after a collection V8 compacts the whole heap to hand memory
// back to the system. That suits a browser tab, not a resident server. The
// delay only counts from the next time it is read, so call this before loading
// anything large; a timer that is already running cannot be moved.
export function keepHeapReserved() {
    if (!process.versions.bun) v8.setFlagsFromString('--gc-memory-reducer-start-delay-ms=2147483647')
}
// Loading tables and codecs ends far above the heap limit, and the first
// marking then has to catch up in one long step. Collect before listening.
export function collectStartupGarbage() {
    if (process.versions.bun) {
        globalThis.Bun.gc(true)
        return
    }
    v8.setFlagsFromString('--expose-gc')
    vm.runInNewContext('gc')()
}
