import { indexRoster } from './roster-index.js'

// Symbols belong only to the storage view. Never reserve a user field in extra.
export const bindingFlags = Symbol('bindingFlags'),
    accessorySlot = Symbol('accessorySlot')
export const heroList = 'player.heros_info.heros',
    soulList = 'player.soulessence_infos.soulessences'
const projections = new WeakMap()
function owners(rows, field) {
    const index = new Map()
    for (const row of rows ?? []) {
        const owner = row[field]
        if (!owner || owner === '0') continue
        index.set(owner, index.has(owner) ? null : row.guid)
    }
    return index
}
export function compactBindings(state, previous) {
    const heroes = state.player?.heros_info?.heros,
        ornaments = state.ornaments
    if (!heroes?.length) return
    const cached = projections.get(previous)
    if (
        cached &&
        heroes === cached.heroes &&
        ornaments === cached.ornaments &&
        state.pets === previous.get('pets')?.value &&
        state.player.soulessence_infos?.soulessences === previous.get(soulList)?.value
    )
        return { heroes: previous.get(heroList).value, ornaments: previous.get('ornaments')?.value }
    const pets = owners(state.pets, 'hero_id')
    const souls = owners(state.player.soulessence_infos?.soulessences, 'wear_hero')
    const gear = new Map(ornaments?.map((row, i) => [row.guid, i]))
    let equipment = ornaments
    const actors = heroes.map((hero) => {
        const pet = hero.pet_id && hero.pet_id !== '0' && pets.get(hero.guid) === hero.pet_id
        const soul = hero.wguid && souls.get(hero.guid) === hero.wguid
        let flags = (pet ? 1 : 0) | (soul ? 2 : 0),
            slots
        if (Array.isArray(hero.oguid))
            for (let i = 0; i < Math.min(5, hero.oguid.length); i++) {
                const id = hero.oguid[i],
                    at = gear.get(id)
                if (
                    !id ||
                    at === undefined ||
                    ornaments[at].wear_hero !== hero.guid ||
                    hero.oguid.indexOf(id) !== hero.oguid.lastIndexOf(id)
                )
                    continue
                if (equipment === ornaments) equipment = ornaments.slice()
                equipment[at] = { ...ornaments[at], [accessorySlot]: i + 1 }
                slots ??= hero.oguid.slice()
                slots[i] = 0
                flags |= 4 << i
            }
        if (!flags) return hero
        const saved = { ...hero, [bindingFlags]: flags }
        if (pet) delete saved.pet_id
        if (soul) delete saved.wguid
        if (slots) saved.oguid = slots
        return saved
    })
    return { heroes: actors, ornaments: equipment }
}

// A commit creates a new group map even when none of these four changed.
const latest = new WeakMap()
const bindingNames = ['ornaments', 'pets', soulList]
function project(groups) {
    const cached = projections.get(groups)
    if (cached) return cached
    const heroGroup = groups.get(heroList),
        kept = heroGroup && latest.get(heroGroup)
    if (kept && bindingNames.every((name, i) => groups.get(name) === kept.sources[i])) {
        projections.set(groups, kept.value)
        return kept.value
    }
    const actors = groups.get(heroList)?.value
    const gear = groups.get('ornaments')?.value
    const slots = new Map()
    const ornaments =
        gear &&
        Object.freeze(
            gear.map((row) => {
                const slot = row[accessorySlot]
                if (slot === undefined) return row
                const key = row.wear_hero + ':' + slot
                if (!Number.isInteger(slot) || slot < 1 || slot > 5 || slots.has(key))
                    throw Error('Invalid stored accessory slot')
                slots.set(key, row.guid)
                const copy = { ...row }
                delete copy[accessorySlot]
                return Object.freeze(copy)
            }),
        )
    let pets, souls
    const heroes =
        actors &&
        Object.freeze(
            actors.map((row) => {
                const mask = row[bindingFlags]
                if (mask === undefined) return row
                if (!Number.isInteger(mask) || mask < 1 || mask > 127) throw Error('Invalid hero binding flags')
                const actor = { ...row }
                delete actor[bindingFlags]
                if (mask & 1) {
                    pets ??= owners(groups.get('pets')?.value, 'hero_id')
                    if (!pets.get(row.guid) || Object.hasOwn(row, 'pet_id')) throw Error('Invalid pet owner')
                    actor.pet_id = pets.get(row.guid)
                }
                if (mask & 2) {
                    souls ??= owners(groups.get(soulList)?.value, 'wear_hero')
                    if (!souls.get(row.guid) || Object.hasOwn(row, 'wguid')) throw Error('Invalid soul owner')
                    actor.wguid = souls.get(row.guid)
                }
                if (mask & 124) {
                    const ids = row.oguid.slice()
                    for (let i = 0; i < 5; i++)
                        if (mask & (4 << i)) {
                            const key = row.guid + ':' + (i + 1)
                            if (ids[i] !== 0 || !slots.has(key)) throw Error('Invalid accessory owner')
                            ids[i] = slots.get(key)
                            slots.delete(key)
                        }
                    actor.oguid = Object.freeze(ids)
                }
                return Object.freeze(actor)
            }),
        )
    if (slots.size) throw Error('Orphan accessory slot')
    if (heroes) indexRoster({ value: heroes, rows: new Map(heroes.map((value) => [value.guid, { value }])) })
    const value = { heroes, ornaments }
    projections.set(groups, value)
    if (heroGroup) latest.set(heroGroup, { sources: bindingNames.map((name) => groups.get(name)), value })
    return value
}
export function shareBindings(draft, groups) {
    if (!groups.has(heroList)) return
    const { heroes, ornaments } = project(groups)
    draft.share(heroList.split('.'), heroes)
    if (groups.has('ornaments')) draft.share(['ornaments'], ornaments)
}
export function restoreBindings(state, groups, borrow) {
    if (!groups.has(heroList)) return
    function install(target, field, name) {
        if (!borrow) {
            target[field] = structuredClone(project(groups)[name])
            return
        }
        Object.defineProperty(target, field, {
            enumerable: true,
            configurable: true,
            get: () => project(groups)[name],
            set(value) {
                Object.defineProperty(this, field, { value, enumerable: true, configurable: true, writable: true })
            },
        })
    }
    install(state.player.heros_info, 'heros', 'heroes')
    if (groups.has('ornaments')) install(state, 'ornaments', 'ornaments')
}
