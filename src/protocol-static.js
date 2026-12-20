import protobuf from 'protobufjs'

// Each Protocol owns its constructors, prototypes and nested type references.
// Only the compiled factories are shared between instances.
export function bindProtocolCodecs(root, entries) {
    const bindings = entries.map(([name, factory]) => {
        const type = root.lookupType(name),
            references = [],
            codec = factory(references)
        type.ctor = codec.ctor
        return { type, references, codec }
    })
    return () => {
        for (const { type, references, codec } of bindings) {
            for (const field of type.fieldsArray) references.push(field.resolvedType)
            for (const key of ['encode', 'decode', 'verify', 'fromObject', 'toObject']) type[key] = codec[key]
            // Match Type.setup's standard wrappers, including google.protobuf.Any.
            const wrapper = protobuf.wrappers[type.fullName]
            if (wrapper) {
                const original = Object.create(type)
                original.fromObject = type.fromObject
                original.toObject = type.toObject
                type.fromObject = wrapper.fromObject.bind(original)
                type.toObject = wrapper.toObject.bind(original)
            }
        }
        return new Set(bindings.map(({ type }) => type))
    }
}
