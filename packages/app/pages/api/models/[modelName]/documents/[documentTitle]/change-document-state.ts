import assert from 'assert'
import createError from 'http-errors'
import { changeDocumentState } from '../../../../../../documents/service'
import { getServerSession } from '../../../../../../auth/user'
import { respondAsJson, safeDecodeURIComponent } from '../../../../../../utils/api'
import { withApiErrorHandler } from 'lib/with-api-error-handler'
import { withUserCanAccessModelCheck } from 'lib/with-user-can-access-model-check'
import type { NextApiRequest, NextApiResponse } from 'next'

const handler = async (req: NextApiRequest, res: NextApiResponse) => {
    assert(
        req.method === 'PUT' || req.method === 'POST',
        new createError.MethodNotAllowed()
    )

    const documentTitle = safeDecodeURIComponent(req.query.documentTitle.toString())
    const modelName = safeDecodeURIComponent(req.query.modelName.toString())
    const newState = safeDecodeURIComponent(req.query.state?.toString())
    // Optional opt-in concurrency check (`?expectedVersion=<modifiedOn>`): callers (including via
    // legacy `/api/changeDocumentState`, which forwards `req.query`) can declare the revision they
    // intended to transition. Omitting it skips stale-version detection; a mismatch against another
    // user's newer revision records a conflict without blocking the 2xx transition.
    const expectedVersion = req.query.expectedVersion
        ? safeDecodeURIComponent(req.query.expectedVersion.toString())
        : undefined

    const session = await getServerSession(req, res)

    const shouldUpdateDocument =
        req.method === 'PUT' && req.body && Object.keys(req.body).length > 0

    // update state done for a POST and a PUT
    const [error, document] = await changeDocumentState(
        documentTitle,
        modelName,
        newState,
        session?.user,
        {
            disableEmailNotifications: req.query.notify?.toString() === 'false',
            ...(expectedVersion && { expectedVersion }),

            ...(shouldUpdateDocument && {
                dangerouslyUpdateDocumentProperties: req.body,
            }),
        }
    )

    if (error) {
        throw error
    }

    return respondAsJson(document, req, res)
}

export default withApiErrorHandler(withUserCanAccessModelCheck(handler))
