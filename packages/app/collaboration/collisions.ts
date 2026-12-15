import log from '../lib/log'
import { onlyTruthy, onlyUnique } from '../utils/array'
import { getActivityDb, getConflictsDb, getPresenceDb } from './db'
import { getCollaborationHub } from './hub'
import type {
    ConflictTrigger,
    DocumentConflict,
    HandleDocumentSavedInput,
    HandleDocumentStateChangedInput,
    PreviousDocumentSnapshot,
    PreviousStateChangeSnapshot,
} from './types'

const RAPID_SUCCESSION_WINDOW_MS = 60_000

type DetectedCollision = {
    trigger: ConflictTrigger
    affectedUids: string[]
    previousModifiedOn?: string
}

/**
 * Compares two ISO timestamps as epoch milliseconds, falling back to plain string comparison if
 * either fails `Date.parse` (ISO-8601 UTC strings sort chronologically as text, so malformed
 * legacy timestamps still compare predictably).
 */
function isEarlierTimestamp(candidateIso: string, referenceIso: string): boolean {
    const candidateMs = Date.parse(candidateIso)
    const referenceMs = Date.parse(referenceIso)

    if (Number.isNaN(candidateMs) || Number.isNaN(referenceMs)) {
        return candidateIso < referenceIso
    }

    return candidateMs < referenceMs
}

function isWithinRapidWindow(laterIso: string, earlierIso: string): boolean {
    const laterMs = Date.parse(laterIso)
    const earlierMs = Date.parse(earlierIso)

    if (Number.isNaN(laterMs) || Number.isNaN(earlierMs)) {
        return false
    }

    return Math.abs(laterMs - earlierMs) <= RAPID_SUCCESSION_WINDOW_MS
}

/**
 * Evaluates collision rules for a completed document save (`createDocument` / `patchDocument`).
 *
 * Precedence (`stale_base` > `rapid_succession` > `active_editor`) ensures a single save records
 * at most one conflict while still collecting every impacted user into `affectedUids`.
 * Normal sequential saves (`incomingModifiedOn === previousVersion.modifiedOn`), self-edits
 * (`actorUid === previousVersion.modifiedBy`), brand-new documents, and view-only or idle tabs
 * intentionally return `null`.
 */
function evaluateSaveCollision({
    actorUid,
    documentModifiedOn,
    incomingModifiedOn,
    previousVersion,
    skipVersionChecks,
    concurrentEditors,
}: {
    actorUid: string
    documentModifiedOn: string
    incomingModifiedOn?: string
    previousVersion: PreviousDocumentSnapshot | null
    skipVersionChecks?: boolean
    concurrentEditors: string[]
}): DetectedCollision | null {
    const hasOtherPreviousAuthor = Boolean(
        previousVersion && previousVersion.modifiedBy !== actorUid
    )

    if (!skipVersionChecks && hasOtherPreviousAuthor && previousVersion) {
        if (
            incomingModifiedOn &&
            isEarlierTimestamp(incomingModifiedOn, previousVersion.modifiedOn)
        ) {
            return {
                trigger: 'stale_base',
                affectedUids: [previousVersion.modifiedBy, ...concurrentEditors]
                    .filter(onlyTruthy)
                    .filter(onlyUnique),
                previousModifiedOn: previousVersion.modifiedOn,
            }
        }

        // API clients that strip or omit `x-meditor` before POSTing supply no `incomingModifiedOn`,
        // so we cannot verify which version they read. Flag only when another user saved within
        // the rapid-succession window to catch blind overwrites without noisy false positives.
        if (
            !incomingModifiedOn &&
            isWithinRapidWindow(documentModifiedOn, previousVersion.modifiedOn)
        ) {
            return {
                trigger: 'rapid_succession',
                affectedUids: [previousVersion.modifiedBy, ...concurrentEditors]
                    .filter(onlyTruthy)
                    .filter(onlyUnique),
                previousModifiedOn: previousVersion.modifiedOn,
            }
        }
    }

    if (concurrentEditors.length > 0) {
        return {
            trigger: 'active_editor',
            affectedUids: concurrentEditors.filter(onlyTruthy).filter(onlyUnique),
            previousModifiedOn: previousVersion?.modifiedOn,
        }
    }

    return null
}

/**
 * Evaluates collision rules for a completed workflow state transition (`changeDocumentState`).
 *
 * Excludes normal Author save -> Publisher handoffs: saving a document creates a root state with
 * `source === 'Init'` (and no `modifiedBy`), so only prior non-`Init` transitions by another user
 * count as a `racing_state_change`.
 */
function evaluateStateChangeCollision({
    actorUid,
    documentModifiedOn,
    documentModifiedBy,
    stateChangedOn,
    expectedVersion,
    previousStateChange,
    concurrentEditors,
}: {
    actorUid: string
    documentModifiedOn: string
    documentModifiedBy: string
    stateChangedOn: string
    expectedVersion?: string
    previousStateChange: PreviousStateChangeSnapshot | null
    concurrentEditors: string[]
}): DetectedCollision | null {
    if (
        expectedVersion &&
        expectedVersion !== documentModifiedOn &&
        documentModifiedBy !== actorUid
    ) {
        return {
            trigger: 'stale_base',
            affectedUids: [documentModifiedBy, ...concurrentEditors]
                .filter(onlyTruthy)
                .filter(onlyUnique),
            previousModifiedOn: expectedVersion,
        }
    }

    const isRacingTransition = Boolean(
        previousStateChange &&
            previousStateChange.source !== 'Init' &&
            previousStateChange.modifiedBy &&
            previousStateChange.modifiedBy !== actorUid &&
            isWithinRapidWindow(stateChangedOn, previousStateChange.modifiedOn)
    )

    if (isRacingTransition && previousStateChange?.modifiedBy) {
        return {
            trigger: 'racing_state_change',
            affectedUids: [previousStateChange.modifiedBy, ...concurrentEditors]
                .filter(onlyTruthy)
                .filter(onlyUnique),
            previousModifiedOn: previousStateChange.modifiedOn,
        }
    }

    if (concurrentEditors.length > 0) {
        return {
            trigger: 'active_editor',
            affectedUids: concurrentEditors.filter(onlyTruthy).filter(onlyUnique),
            previousModifiedOn: previousStateChange?.modifiedOn,
        }
    }

    return null
}

/**
 * Returns the UIDs of other users who currently have this document open with edit privileges and
 * unsaved edits in progress (`canEdit && isEditing`). View-only and idle tabs are excluded.
 */
async function findConcurrentEditors({
    actorUid,
    modelName,
    documentTitle,
}: {
    actorUid: string
    modelName: string
    documentTitle: string
}): Promise<string[]> {
    const presenceDb = await getPresenceDb()
    const presence = await presenceDb.getDocumentPresence({
        modelName,
        documentTitle,
    })

    return presence
        .filter(
            collaborator =>
                collaborator.uid !== actorUid &&
                collaborator.canEdit &&
                collaborator.isEditing
        )
        .map(collaborator => collaborator.uid)
}

/**
 * Post-save collaboration hook for `createDocument` and `patchDocument`.
 *
 * External context & invariants:
 * - Strictly non-blocking: errors are logged and swallowed so collaboration plumbing never turns
 *   a successful `2xx` save into an error for automated API clients that abort on non-2xx statuses.
 * - Always advances `collaboration-activity` and broadcasts `documentSaved` even when no
 *   collision occurred, keeping digest debounce clocks accurate during bulk runs and giving open
 *   UI tabs real-time save signifiers.
 */
export async function handleDocumentSaved({
    modelName,
    documentTitle,
    actorUid,
    documentModifiedOn,
    incomingModifiedOn,
    previousVersion,
    skipVersionChecks = false,
    hub = getCollaborationHub(),
}: HandleDocumentSavedInput): Promise<DocumentConflict | null> {
    try {
        const activityDb = await getActivityDb()
        await activityDb.recordWrite({ uid: actorUid, modelName })

        hub.publish({
            modelName,
            documentTitle,
            event: {
                type: 'documentSaved',
                data: {
                    actorUid,
                    modifiedOn: documentModifiedOn,
                    modelName,
                    documentTitle,
                },
            },
        })

        const concurrentEditors = await findConcurrentEditors({
            actorUid,
            modelName,
            documentTitle,
        })

        const detected = evaluateSaveCollision({
            actorUid,
            documentModifiedOn,
            incomingModifiedOn,
            previousVersion,
            skipVersionChecks,
            concurrentEditors,
        })

        if (!detected) {
            return null
        }

        const conflictsDb = await getConflictsDb()
        const conflict = await conflictsDb.recordConflict({
            modelName,
            documentTitle,
            documentModifiedOn,
            previousModifiedOn: detected.previousModifiedOn,
            trigger: detected.trigger,
            actorUid,
            affectedUids: detected.affectedUids,
        })

        hub.publish({
            modelName,
            documentTitle,
            event: { type: 'conflict', data: { conflict } },
        })

        return conflict
    } catch (error) {
        log.error(error)

        return null
    }
}

/**
 * Post-transition collaboration hook for `changeDocumentState`.
 *
 * Strictly non-blocking (logs and swallows failures) so workflow transitions remain `2xx` for
 * automated API clients even if collaboration persistence encounters an error.
 */
export async function handleDocumentStateChanged({
    modelName,
    documentTitle,
    actorUid,
    newState,
    documentModifiedOn,
    documentModifiedBy,
    stateChangedOn,
    expectedVersion,
    previousStateChange,
    hub = getCollaborationHub(),
}: HandleDocumentStateChangedInput): Promise<DocumentConflict | null> {
    try {
        const activityDb = await getActivityDb()
        await activityDb.recordWrite({ uid: actorUid, modelName })

        hub.publish({
            modelName,
            documentTitle,
            event: {
                type: 'stateChanged',
                data: {
                    actorUid,
                    state: newState,
                    modifiedOn: stateChangedOn,
                    modelName,
                    documentTitle,
                },
            },
        })

        const concurrentEditors = await findConcurrentEditors({
            actorUid,
            modelName,
            documentTitle,
        })

        const detected = evaluateStateChangeCollision({
            actorUid,
            documentModifiedOn,
            documentModifiedBy,
            stateChangedOn,
            expectedVersion,
            previousStateChange,
            concurrentEditors,
        })

        if (!detected) {
            return null
        }

        const conflictsDb = await getConflictsDb()
        const conflict = await conflictsDb.recordConflict({
            modelName,
            documentTitle,
            documentModifiedOn,
            previousModifiedOn: detected.previousModifiedOn,
            trigger: detected.trigger,
            actorUid,
            affectedUids: detected.affectedUids,
        })

        hub.publish({
            modelName,
            documentTitle,
            event: { type: 'conflict', data: { conflict } },
        })

        return conflict
    } catch (error) {
        log.error(error)

        return null
    }
}
