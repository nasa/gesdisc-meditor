import assert from 'assert'
import { getServerSession } from 'auth/user'
import { decodeDocumentKey } from 'collaboration/api'
import { getCollaborationHub } from 'collaboration/hub'
import { updateDocumentPresence } from 'collaboration/service'
import createError from 'http-errors'
import { withApiErrorHandler } from 'lib/with-api-error-handler'
import { withUserCanAccessModelCheck } from 'lib/with-user-can-access-model-check'
import type { NextApiRequest, NextApiResponse } from 'next'
import { respondAsJson } from 'utils/api'
import { safeParseJSON } from 'utils/json'
import { z } from 'zod'

// Zod's default `strip` mode drops unknown properties at the HTTP boundary, reinforcing that
// identity (`uid`, `name`) and edit permissions (`canEdit`) are always derived server-side.
const presenceBodySchema = z.object({
    isEditing: z.boolean(),
})

/**
 * Lightweight presence state-change endpoint paired with `./stream.ts`.
 *
 * The browser calls this route only when local editing state flips (`isEditing`) or as a `pagehide`
 * fallback, replacing continuous polling. Broadcasting happens here rather than in `service.ts` so
 * the service layer stays transport-agnostic for unit tests and non-SSE callers.
 */
const handler = async (request: NextApiRequest, response: NextApiResponse) => {
    assert(request.method === 'POST', new createError.MethodNotAllowed())

    const session = await getServerSession(request, response)
    assert(session?.user?.uid, new createError.Unauthorized())

    const { modelName, documentTitle } = decodeDocumentKey(request.query)

    // `navigator.sendBeacon` (used on `pagehide`) commonly sends `Content-Type: text/plain`, which
    // Next.js leaves as a raw JSON string; `safeParseJSON` normalizes both strings and objects.
    const [parseError, parsedBody] = safeParseJSON(request.body ?? {})
    assert(!parseError, new createError.BadRequest('Request body must be valid JSON'))

    // ZodError is converted to a 400 BadRequest automatically by `withApiErrorHandler`.
    const { isEditing } = presenceBodySchema.parse(parsedBody)

    const [presenceError, collaborators] = await updateDocumentPresence({
        modelName,
        documentTitle,
        user: session.user,
        isEditing,
    })

    if (presenceError) {
        throw presenceError
    }

    if (collaborators.some(collaborator => collaborator.uid === session.user.uid)) {
        getCollaborationHub().publish({
            modelName,
            documentTitle,
            event: { type: 'presence', data: { collaborators } },
        })
    }

    return respondAsJson(collaborators, request, response)
}

export default withApiErrorHandler(withUserCanAccessModelCheck(handler))
