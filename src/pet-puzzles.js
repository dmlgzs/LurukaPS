import fs from 'node:fs'

const rules = new Map(
    JSON.parse(fs.readFileSync(new URL('../configs/pet-puzzle-rules.json', import.meta.url), 'utf8')).blueprints.map(
        (rule) => [rule.path.toLowerCase(), rule],
    ),
)
export function petPuzzleRule(tables, row, spawner) {
    const blueprint = tables.find('world_blueprint', row.blueprint || spawner.blueprint)
    return rules.get(blueprint?.path?.toLowerCase())
}
