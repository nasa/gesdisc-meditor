import assert from 'assert'
import createError from 'http-errors'
import { privilegesForModelAndWorkflowNode, rolesForModel } from '../auth/utilities'
import type { ErrorData } from '../declarations'
import { getDocumentsDb } from '../documents/db'
import log from '../lib/log'
import { getModelWithWorkflow } from '../models/service'
import { getPresenceDb } from './db'
import type {
    CollaboratorPresence,
    ModelKey,
    PresenceKey,
    UpdatePresenceInput,
} from './types'

/**
 * Records or updates a browser session's live presence on a document and returns the current
 * fresh collaborator list for SSE broadcasting.
 *
 * External context & invariants:
 * - Identity (`uid`, `name`), `canEdit`, and workflow transition privileges are always derived
 *   server-side from the authenticated session and the document's current workflow state—never
 *   trusted from client request bodies.
 * - Only users who can currently modify the document (`canEdit`) or advance its workflow state
 *   (`canTransition`) are persisted in `collaboration-presence`, preventing read-only viewers from
 *   cluttering collaborator avatars or generating unnecessary DB/SSE traffic.
 * - `isEditing` is clamped to `false` whenever `!canEdit` so Reviewers and Publishers appear as
 *   gray viewing avatars without triggering `active_editor` collision alerts.
 * - Queries `getDocumentsDb()` directly instead of `documents/service` so write hooks in
 *   `documents/service` can import this module without introducing a circular dependency.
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

        const currentState = document['x-meditor'].state
        const currentNode = modelWithWorkflow.workflow.nodes.find(
            node => node.id === currentState
        )
        const canEdit = privilegesForModelAndWorkflowNode(
            user,
            modelName,
            currentNode
        ).includes('edit')

        const userRoles = rolesForModel(user, modelName)
        const banTransitions = Boolean(document['x-meditor'].banTransitions)
        const canTransition =
            !banTransitions &&
            modelWithWorkflow.workflow.edges.some(
                edge => edge.source === currentState && userRoles.includes(edge.role)
            )

        const presenceDb = await getPresenceDb()

        if (canEdit || canTransition) {
            await presenceDb.upsertPresence({
                uid: user.uid,
                name: user.name?.trim() || user.uid,
                modelName,
                documentTitle,
                canEdit,
                isEditing: canEdit && !!isEditing,
            })
        }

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
