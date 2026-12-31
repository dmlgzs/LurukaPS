import protobuf from 'protobufjs'

// Use the installed library's own generators, including its field ordering,
// conversions, recursion limits and validation. No wire rules are reimplemented.
export function generateProtocolCodecs(protocol) {
    if (!protocol.codecSignature) throw Error('Static codec generation requires prepareCodecs')
    const entries = []
    function visit(namespace) {
        for (const type of namespace.nestedArray ?? []) {
            if (type instanceof protobuf.Type) {
                const functions = {
                    ctor: protobuf.Type.generateConstructor(type),
                    encode: protobuf.encoder(type),
                    decode: protobuf.decoder(type),
                    verify: protobuf.verifier(type),
                    fromObject: protobuf.converter.fromObject(type),
                    toObject: protobuf.converter.toObject(type),
                }
                entries.push(
                    `[${JSON.stringify(type.fullName.slice(1))}, types => ({\n${Object.entries(functions)
                        .map(([key, generator]) => `${key}: ${generator.toString()}`)
                        .join(',\n')}\n})]`,
                )
            }
            visit(type)
        }
    }
    visit(protocol.root)
    return {
        count: entries.length,
        signature: protocol.codecSignature,
        source: `import protobuf from 'protobufjs'\nconst { Reader, Writer, util } = protobuf\nexport default { signature: ${JSON.stringify(protocol.codecSignature)}, entries: [\n${entries.join(',\n')}\n] }\n`,
    }
}
