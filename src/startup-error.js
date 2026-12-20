import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

export function requireTableDirectory(directory) {
    if (fs.statSync(directory).isDirectory()) return
    const error = new Error('游戏表格路径不是目录 / table path is not a directory: ' + directory)
    error.code = 'ENOTDIR'
    error.path = directory
    throw error
}

export async function reportStartupError(error, { tables, input = process.stdin, output = process.stderr } = {}) {
    output.write('\nLurukaPS 启动失败 / startup failed.\n')
    output.write(String(error?.stack ?? error) + '\n')
    if (tables) {
        output.write('表格目录 / Tables: ' + path.resolve(tables) + '\n')
        if (['ENOENT', 'ENOTDIR'].includes(error?.code) && typeof error.path === 'string') {
            const relative = path.relative(path.resolve(tables), path.resolve(error.path))
            if (!relative || (!relative.startsWith('..') && !path.isAbsolute(relative)))
                output.write(
                    '游戏表格目录或文件不存在。请将完整 Tables 导出放在程序同目录（Tables/Tables、Tables/Config），\n' +
                        '或设置 LURUKAPS_TABLES 指向导出内层的 Tables 目录。修正后重新启动。\n',
                )
        }
    }
    // Double-clicked console launches remain readable; pipes/services still
    // finish with the caller's failure exit code and never wait for stdin.
    if (!input.isTTY || input.destroyed || input.readableEnded) return
    await new Promise((resolve) => {
        const reader = createInterface({ input, output, terminal: false })
        reader.once('close', resolve)
        reader.question('按 Enter 键退出 / Press Enter to exit...', () => reader.close())
    })
}
