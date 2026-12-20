import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export function windowsMetadata(root) {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-[-\w.]+)?(?:\+[-\w.]+)?$/.exec(pkg.version)
    if (!match || match.slice(1).some((part) => Number(part) > 65535))
        throw Error('Package version cannot be represented in Windows file information: ' + pkg.version)
    return {
        icon: path.join(root, 'tools/shell/shell.ico'),
        title: 'LurukaPS Server',
        publisher: 'LurukaPS',
        version: match.slice(1).map(Number).concat(0).join('.'),
        description: pkg.description,
        copyright: `LurukaPS contributors. ${pkg.license}.`,
        productVersion: pkg.version,
    }
}

const utf16 = (value) => Buffer.from(value + '\0', 'utf16le')
const padding = (size) => Buffer.alloc((4 - (size % 4)) % 4)
function block(key, value, type, children = []) {
    const header = Buffer.alloc(6)
    const name = utf16(key)
    const prefix = Buffer.concat([header, name, padding(header.length + name.length)])
    const bytes = Buffer.concat([prefix, value, padding(value.length), ...children])
    if (bytes.length > 65535) throw Error('Windows version resource is too large')
    bytes.writeUInt16LE(bytes.length, 0)
    bytes.writeUInt16LE(type === 1 ? value.length / 2 : value.length, 2)
    bytes.writeUInt16LE(type, 4)
    return bytes
}

export function versionResource(metadata, executable) {
    const [major, minor, patch, build] = metadata.version.split('.').map(Number)
    const high = ((major << 16) | minor) >>> 0
    const low = ((patch << 16) | build) >>> 0
    const fixed = Buffer.alloc(52)
    const values = [0xfeef04bd, 0x10000, high, low, high, low, 0x3f, 0, 0x40004, 1, 0, 0, 0]
    values.forEach((value, index) => fixed.writeUInt32LE(value, index * 4))
    const fields = {
        CompanyName: metadata.publisher,
        FileDescription: metadata.description,
        FileVersion: metadata.version,
        InternalName: path.basename(executable, '.exe'),
        LegalCopyright: metadata.copyright,
        OriginalFilename: path.basename(executable),
        ProductName: metadata.title,
        ProductVersion: metadata.productVersion,
    }
    const strings = Object.entries(fields).map(([key, value]) => block(key, utf16(value), 1))
    const table = block('040904b0', Buffer.alloc(0), 1, strings)
    const translation = Buffer.alloc(4)
    translation.writeUInt16LE(0x409, 0)
    translation.writeUInt16LE(1200, 2)
    return block('VS_VERSION_INFO', fixed, 0, [
        block('StringFileInfo', Buffer.alloc(0), 1, [table]),
        block('VarFileInfo', Buffer.alloc(0), 1, [block('Translation', translation, 0)]),
    ])
}

export function setWindowsVersion(root, executable, metadata) {
    const resource = path.join(path.dirname(executable), '.lurukaps-version.bin')
    fs.writeFileSync(resource, versionResource(metadata, executable), { flag: 'wx' })
    try {
        execFileSync(
            'powershell.exe',
            [
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy',
                'Bypass',
                '-File',
                path.join(root, 'scripts/set-windows-version.ps1'),
                '-Executable',
                executable,
                '-Resource',
                resource,
            ],
            { stdio: 'inherit' },
        )
    } finally {
        fs.unlinkSync(resource)
    }
}
