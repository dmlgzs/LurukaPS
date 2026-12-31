import config from '../configs/mail-question-links.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

function guid(value, code) {
    if (typeof value === 'number') ensure(Number.isSafeInteger(value), 'Mail identity lost precision', code)
    const text = String(value ?? '')
    ensure(/^[1-9]\d*$/.test(text) && BigInt(text) <= 0xffffffffffffffffn, 'Invalid mail identity', code)
    return text
}
function u32(value) {
    return Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
}

// MailStore.GetArgsDictByMailContent / MailURLData: only "url" is a
// questionnaire. "web" and "sdk" have separate client-side actions.
function inlineQuestionLink(mail) {
    ensure(typeof mail.content === 'string', 'Saved mail body is missing', ErrorCode.MailConfigError)
    const bytes = Buffer.from(mail.content, 'base64')
    const body = bytes.toString('utf8')
    ensure(
        bytes.toString('base64') === mail.content && !body.includes('\uFFFD'),
        'Invalid saved mail body',
        ErrorCode.MailConfigError,
    )
    const tags = body.match(/\{url\|[^{}]*\}/g)
    ensure(tags, 'Mail has no question link', ErrorCode.MailUrlNotFound)
    ensure(tags.length === 1, 'Ambiguous question links', ErrorCode.MailConfigError)
    const fields = tags[0].slice(1, -1).split('|')
    const id = (value) => /^\d{1,10}$/.test(value) && Number(value) <= 0x7fffffff
    ensure(
        fields.length === 5 && fields[1] && id(fields[3]) && id(fields[4]),
        'Malformed question mail fields',
        ErrorCode.MailConfigError,
    )
    return fields[2]
}

function templateQuestionLink(tables, mail) {
    const rows = tables.get('mail')
    ensure(Array.isArray(rows), 'Current mail templates are malformed', ErrorCode.MailConfigError)
    const templates = rows.filter((row) => row?.id === mail.template_id)
    ensure(templates.length === 1, 'Mail template is missing or duplicated', ErrorCode.MailConfigError)
    const template = templates[0]
    ensure(Number.isInteger(template.jumpType), 'Mail jump type is malformed', ErrorCode.MailConfigError)
    ensure(template.jumpType === 3, 'Mail has no question link', ErrorCode.MailUrlNotFound)
    return template.link
}

export function mailQuestionLink(c, request, source = config) {
    const selected = guid(request.u64, ErrorCode.InvalidMailID)
    ensure(Array.isArray(c.state.mail), 'Saved mail collection is malformed', ErrorCode.MailConfigError)
    const matches = c.state.mail.filter((mail) => {
        const value = mail?.guid
        if (typeof value === 'number' && !Number.isSafeInteger(value)) return false
        return String(value ?? '') === selected
    })
    ensure(matches.length > 0, 'Mail is not owned', ErrorCode.NoMail)
    ensure(matches.length === 1, 'Duplicate saved mail identity', ErrorCode.MailConfigError)
    const mail = matches[0],
        duration = mail.effecttm ?? 0,
        collect = mail.collect ?? false
    ensure(u32(duration) && typeof collect === 'boolean', 'Saved mail lifetime is malformed', ErrorCode.MailConfigError)
    ensure(!mail.is_delete, 'Mail was deleted', ErrorCode.NoMail)
    if (duration !== 0 && !collect) {
        ensure(
            u32(mail.createtm) && Number.isSafeInteger(c.now) && c.now >= 0,
            'Saved mail creation time is malformed',
            ErrorCode.MailConfigError,
        )
        const expires = mail.createtm + duration
        ensure(expires <= 0xffffffff, 'Saved mail lifetime overflows', ErrorCode.MailConfigError)
        ensure(expires > c.now, 'Mail has expired', ErrorCode.MailOverTime)
    }
    ensure(u32(mail.template_id), 'Saved mail template is missing', ErrorCode.MailConfigError)
    ensure(
        source?.schema_version === 1 && source.mode === 'public-template-link' && Array.isArray(source.allowed_origins),
        'Mail link configuration is malformed',
        ErrorCode.MailConfigError,
    )
    const link = mail.template_id === 0 ? inlineQuestionLink(mail) : templateQuestionLink(c.tables, mail)
    ensure(typeof link === 'string' && link.length > 0, 'Mail question link is missing', ErrorCode.MailUrlNotFound)
    let url
    try {
        url = new URL(link)
    } catch {
        ensure(false, 'Mail question URL is malformed', ErrorCode.MailConfigError)
    }
    ensure(
        url.protocol === 'https:' &&
            !url.username &&
            !url.password &&
            !url.port &&
            !url.hash &&
            url.href === link &&
            source.allowed_origins.includes(url.origin),
        'Mail question URL is outside configured HTTPS origins',
        ErrorCode.MailConfigError,
    )
    // Local public-link policy: the client opens the returned string unchanged.
    // No questionnaireParam interpretation, per-user signing, completion or reward.
    return { link }
}
