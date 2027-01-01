import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// The original table contains only challenges. New rows share the table
// with stake training, which has no paid chest, stars or crisis clear.
export function isCrisisChallenge(row) {
    return row.dungeontype === undefined || row.dungeontype === 1
}

export function requireCrisisChallenge(row) {
    ensure(isCrisisChallenge(row), 'This dungeon is not a crisis challenge', ErrorCode.FunctionClosed)
}
