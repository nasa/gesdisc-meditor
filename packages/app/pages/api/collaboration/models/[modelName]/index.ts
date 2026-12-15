import assert from 'assert'
import { getServerSession } from 'auth/user'
import { decodeModelKey } from 'collaboration/api'
import { getModelPresence, getUnresolvedModelConflicts } from 'collaboration/service'
import createError from 'http-errors'
import { withApiErrorHandler } from 'lib/with-api-error-handler'
import { withUserCanAccessModelCheck } from 'lib/with-user-can-access-model-check'
import type { NextApiRequest, NextApiResponse } from 'next'
import { respondAsJson } from 'utils/api'

/**
 * Returns active UI sessions and unresolved conflicts for all documents in a model.
 *
 * Powers the model document list view's active-editor avatars and "possible collision" badges in
 * a single HTTP round-trip.
 */
const handler = async (request: NextApiRequest, response: NextApiResponse) => {
    assert(request.method === 'GET', new createError.MethodNotAllowed())

    // `withUserCanAccessModelCheck` permits unauthenticated access to non-`Users` models;
    // require a logged-in session here so active collaborator names are never exposed publicly.
    const session = await getServerSession(request, response)
    assert(session?.user?.uid, new createError.Unauthorized())

    const { modelName } = decodeModelKey(request.query)

    const [[presenceError, presence], [conflictsError, conflicts]] =
        await Promise.all([
            getModelPresence({ modelName }),
            getUnresolvedModelConflicts({ modelName }),
        ])

    if (presenceError) {
        throw presenceError
    }

    if (conflictsError) {
        throw conflictsError
    }

    return respondAsJson({ presence, conflicts }, request, response)
}

export default withApiErrorHandler(withUserCanAccessModelCheck(handler))
