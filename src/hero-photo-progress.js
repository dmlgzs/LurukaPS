import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

export function heroPhotoRule(tables, tokens) {
    // The current table only asks whether any hero has been photographed once.
    // One shutter may emit several hero reports and has no shared shot identity.
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens[0] === 16073 &&
        tokens[1] === 0 &&
        tokens[2] === 1 &&
        tables.find('common_condition', 16073)?.name === 'PhotographToHero'
    )
}

export function heroPhotoRevision(state) {
    const saved = state.heroPhotoProgress
    if (saved === undefined) return 0
    ensure(
        saved &&
            typeof saved === 'object' &&
            !Array.isArray(saved) &&
            saved.version === 1 &&
            positive(saved.firstHeroId),
        'Malformed committed hero-photo fact',
        ErrorCode.GameConfig,
    )
    // Past valid evidence survives a later table removing that hero definition.
    return 1
}

export function heroPhotoValue(tables, state, tokens) {
    return heroPhotoRule(tables, tokens) ? heroPhotoRevision(state) : null
}

// Current PhotoPlayManager.RecordHeros0600896d sends9904/16073/[heroConfigId,1].
// Both pagePhoto.capture and pageSituation.capture invoke it at the shutter,
// before the asynchronous image-render/save callback. This is client-declared
// in-view evidence, not server-side image verification or a completed save.
export function recordHeroPhoto(c, request) {
    if (request.key !== 16073) return false
    ensure(
        Array.isArray(request.args) &&
            request.args.length === 2 &&
            positive(request.args[0]) &&
            request.args[1] === 1 &&
            c.tables.find('hero', request.args[0]),
        'Hero-photo report does not match its current producer',
        ErrorCode.InvalidArgument,
    )
    ensure(
        heroPhotoRule(c.tables, [16073, 0, 1]),
        'Hero-photo condition configuration is unavailable',
        ErrorCode.GameConfig,
    )
    // UIHeroEntity is also a real sender; ownership/permanent-formation filters
    // would reject legitimate photo models. Never import old bounded telemetry.
    if (!heroPhotoRevision(c.state)) c.state.heroPhotoProgress = { version: 1, firstHeroId: request.args[0] }
    return true
}
