import assert from 'assert'
import { getServerSession } from 'auth/user'
import { getCollaborationHub } from 'collaboration/hub'
import { resolveDocumentConflict } from 'collaboration/service'
import createError from 'http-errors'
import { withApiErrorHandler } from 'lib/with-api-error-handler'
import type { NextApiRequest, NextApiResponse } from 'next'
import { respondAsJson, safeDecodeURIComponent } from 'utils/api'

/**
 * Marks an unresolved concurrent-edit conflict as reviewed by the authenticated user and returns
 * the updated conflict record (preserving original resolver metadata if already resolved).
 */
const handler = async (request: NextApiRequest, response: NextApiResponse) => {
    assert(request.method === 'POST', new createError.MethodNotAllowed())

    const session = await getServerSession(request, response)
    assert(session?.user?.uid, new createError.Unauthorized())

    const conflictId = safeDecodeURIComponent(request.query.conflictId.toString())

    const [resolveError, resolvedConflict] = await resolveDocumentConflict({
        conflictId,
        user: session.user,
    })

    if (resolveError) {
        throw resolveError
    }

    getCollaborationHub().publish({
        modelName: resolvedConflict.modelName,
        documentTitle: resolvedConflict.documentTitle,
        event: {
            type: 'conflictResolved',
            data: {
                conflictId: resolvedConflict._id,
                resolvedBy: resolvedConflict.resolvedBy ?? session.user.uid,
            },
        },
    })

    return respondAsJson(resolvedConflict, request, response)
}

// Intentionally omits `withUserCanAccessModelCheck`: this route is keyed by `[conflictId]` rather
// than `[modelName]`, and that wrapper requires `request.query.modelName` to be present.
export default withApiErrorHandler(handler)
