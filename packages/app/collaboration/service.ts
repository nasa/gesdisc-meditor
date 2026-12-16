import assert from 'assert'
import createError from 'http-errors'
import {
    canAcknowledgeModelConflicts,
    privilegesForModelAndWorkflowNode,
} from '../auth/utilities'
import type { ErrorData } from '../declarations'
import { getDocumentsDb } from '../documents/db'
import log from '../lib/log'
import { getModelWithWorkflow } from '../models/service'
import { getConflictsDb, getPresenceDb } from './db'
import type {
    CollaboratorPresence,
    DocumentConflict,
    DocumentKey,
    ModelKey,
    PresenceKey,
    ResolveDocumentConflictInput,
    UpdatePresenceInput,
} from './types'

/**
 * Records or updates a browser session's live presence on a document and returns the current
 * fresh collaborator list for SSE broadcasting.
 *
 * External context & invariants:
 * - Identity (`uid`, `name`) and `canEdit` are always derived server-side from the authenticated
 *   session and the document's current workflow node—never trusted from client request bodies.
 * - View-only users are persisted (rather than dropped) so the editor can render viewer avatars,
 *   while `isEditing` is clamped to `false` whenever `!canEdit` so viewers cannot trigger
 *   `active_editor` collision alerts.
 * - Queries `getDocumentsDb()` directly instead of `documents/service` so Phase 3's write hooks
 *   in `documents/service` can import this module without introducing a circular dependency (and
 *   avoids fetching the model+workflow twice).
 */
export async function updateDocumentPresence({
    modelName,
    documentTitle,
    user,
    isEditing,
}: UpdatePresenceInput): Promise<ErrorData<CollaboratorPresence[]>> {
    try {
        assert(user?.uid, new createError.Unauthorized())

        const [modelError, modelWithWorkflow] = await getModelWithWorkflow(modelName)

        if (modelError) {
            throw modelError
        }

        const documentsDb = await getDocumentsDb()
        const document = await documentsDb.getDocument(
            documentTitle,
            undefined,
            modelName,
            {},
            modelWithWorkflow.titleProperty,
            user.uid
        )

        assert(
            document,
            new createError.NotFound(
                `Requested document, ${documentTitle}, in model, ${modelName}, was not found`
            )
        )

        const currentNode = modelWithWorkflow.workflow.nodes.find(
            node => node.id === document['x-meditor'].state
        )
        const canEdit = privilegesForModelAndWorkflowNode(
            user,
            modelName,
            currentNode
        ).includes('edit')

        const presenceDb = await getPresenceDb()

        await presenceDb.upsertPresence({
            uid: user.uid,
            name: user.name?.trim() || user.uid,
            modelName,
            documentTitle,
            canEdit,
            isEditing: canEdit && !!isEditing,
        })

        const presence = await presenceDb.getDocumentPresence({
            modelName,
            documentTitle,
        })

        return [null, presence]
    } catch (error) {
        log.error(error)

        return [error, null]
    }
}

export async function getDocumentPresence({
    modelName,
    documentTitle,
}: DocumentKey): Promise<ErrorData<CollaboratorPresence[]>> {
    try {
        const presenceDb = await getPresenceDb()

        return [
            null,
            await presenceDb.getDocumentPresence({ modelName, documentTitle }),
        ]
    } catch (error) {
        log.error(error)

        return [error, null]
    }
}

export async function getModelPresence({
    modelName,
}: ModelKey): Promise<ErrorData<CollaboratorPresence[]>> {
    try {
        const presenceDb = await getPresenceDb()

        return [null, await presenceDb.getModelPresence({ modelName })]
    } catch (error) {
        log.error(error)

        return [error, null]
    }
}

/**
 * Refreshes a user's `updatedAt` timestamp on each ~25s SSE keep-alive tick so long-lived open
 * tabs stay inside the 90s freshness window without requiring client-side polling.
 */
export async function touchDocumentPresence({
    uid,
    modelName,
    documentTitle,
}: PresenceKey): Promise<ErrorData<void>> {
    try {
        const presenceDb = await getPresenceDb()

        await presenceDb.touchPresence({ uid, modelName, documentTitle })

        return [null, undefined]
    } catch (error) {
        log.error(error)

        return [error, null]
    }
}

/**
 * Removes a user's presence record for a document (invoked once their last SSE tab closes) and
 * returns the remaining collaborators so the caller can broadcast the updated presence state.
 */
export async function removeDocumentPresence({
    uid,
    modelName,
    documentTitle,
}: PresenceKey): Promise<ErrorData<CollaboratorPresence[]>> {
    try {
        const presenceDb = await getPresenceDb()

        await presenceDb.removePresence({ uid, modelName, documentTitle })

        return [
            null,
            await presenceDb.getDocumentPresence({ modelName, documentTitle }),
        ]
    } catch (error) {
        log.error(error)

        return [error, null]
    }
}

export async function getUnresolvedDocumentConflicts({
    modelName,
    documentTitle,
}: DocumentKey): Promise<ErrorData<DocumentConflict[]>> {
    try {
        const conflictsDb = await getConflictsDb()

        return [
            null,
            await conflictsDb.getUnresolvedDocumentConflicts({
                modelName,
                documentTitle,
            }),
        ]
    } catch (error) {
        log.error(error)

        return [error, null]
    }
}

export async function getUnresolvedModelConflicts({
    modelName,
}: ModelKey): Promise<ErrorData<DocumentConflict[]>> {
    try {
        const conflictsDb = await getConflictsDb()

        return [
            null,
            await conflictsDb.getUnresolvedModelConflicts({
                modelName,
            }),
        ]
    } catch (error) {
        log.error(error)

        return [error, null]
    }
}

/**
 * Marks a conflict as acknowledged by an authorized user with write or workflow
 * permissions on the conflict's model and returns the updated record.
 */
export async function resolveDocumentConflict({
    conflictId,
    user,
}: ResolveDocumentConflictInput): Promise<ErrorData<DocumentConflict>> {
    try {
        assert(user?.uid, new createError.Unauthorized())

        const conflictsDb = await getConflictsDb()
        const existingConflict = await conflictsDb.getConflictById(conflictId)

        assert(
            existingConflict,
            new createError.NotFound(`Conflict not found: ${conflictId}`)
        )

        const [modelError, modelWithWorkflow] = await getModelWithWorkflow(
            existingConflict.modelName
        )

        if (modelError) {
            throw modelError
        }

        assert(
            canAcknowledgeModelConflicts(user, modelWithWorkflow),
            new createError.Forbidden(
                `User is not authorized to acknowledge conflicts for model ${existingConflict.modelName}`
            )
        )

        const resolved = await conflictsDb.resolveConflict({
            conflictId,
            resolvedBy: user.uid,
        })

        assert(
            resolved,
            new createError.NotFound(`Conflict not found: ${conflictId}`)
        )

        return [null, resolved]
    } catch (error) {
        log.error(error)

        return [error, null]
    }
}
