import assert from 'assert'
import { getServerSession } from 'auth/user'
import { decodeDocumentKey } from 'collaboration/api'
import { formatSseEvent, getCollaborationHub } from 'collaboration/hub'
import {
    removeDocumentPresence,
    touchDocumentPresence,
    updateDocumentPresence,
} from 'collaboration/service'
import createError from 'http-errors'
import log from 'lib/log'
import { withApiErrorHandler } from 'lib/with-api-error-handler'
import { withUserCanAccessModelCheck } from 'lib/with-user-can-access-model-check'
import type { NextApiRequest, NextApiResponse } from 'next'

// Stays well under the conventional 60s proxy/load-balancer idle timeout while refreshing
// `collaboration-presence.updatedAt` inside the 90s freshness window without client-side polling.
const KEEP_ALIVE_INTERVAL_MS = 25_000

const handler = async (request: NextApiRequest, response: NextApiResponse) => {
    // All guards and initial presence validation must run before `flushHeaders()`: once
    // `flushHeaders()` commits `200 OK` and `text/event-stream` onto the TCP socket, HTTP cannot
    // rewrite the status or content type, and `withApiErrorHandler`'s JSON response would throw
    // `ERR_HTTP_HEADERS_SENT`.
    assert(request.method === 'GET', new createError.MethodNotAllowed())

    const session = await getServerSession(request, response)
    assert(session?.user?.uid, new createError.Unauthorized())

    const { modelName, documentTitle } = decodeDocumentKey(request.query)

    const [presenceError, collaborators] = await updateDocumentPresence({
        modelName,
        documentTitle,
        user: session.user,
        isEditing: false,
    })

    if (presenceError) {
        throw presenceError
    }

    response.setHeaders(
        new Headers({
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            // Bypasses Next.js's default `compress: true` middleware, which otherwise buffers chunks.
            'content-encoding': 'none',
            connection: 'keep-alive',
        })
    )
    response.flushHeaders()

    const hub = getCollaborationHub()
    const connectionId = globalThis.crypto.randomUUID()
    const uid = session.user.uid
    // View-only users are omitted from `collaboration-presence` so they don't appear as avatars;
    // they still receive live presence snapshots without generating DB touches or peer broadcasts.
    const isTrackedCollaborator = collaborators.some(
        collaborator => collaborator.uid === uid
    )

    if (isTrackedCollaborator) {
        hub.registerConnection({ uid, modelName, documentTitle, connectionId })
    }

    const unsubscribe = hub.subscribe({
        modelName,
        documentTitle,
        listener: event => {
            if (!response.writableEnded) {
                response.write(formatSseEvent(event))
            }
        },
    })

    if (isTrackedCollaborator) {
        // Publishing after subscribing delivers the initial snapshot to this stream and notifies all
        // other open tabs on the same document in a single step.
        hub.publish({
            modelName,
            documentTitle,
            event: { type: 'presence', data: { collaborators } },
        })
    } else if (!response.writableEnded) {
        response.write(formatSseEvent({ type: 'presence', data: { collaborators } }))
    }

    const keepAliveId = globalThis.setInterval(() => {
        if (response.writableEnded) {
            return
        }

        // SSE comment frame resets proxy idle timers without firing client EventSource listeners.
        response.write(`: ping\n\n`)
        if (isTrackedCollaborator) {
            void touchDocumentPresence({ uid, modelName, documentTitle })
        }
    }, KEEP_ALIVE_INTERVAL_MS)

    let isClosed = false

    // Listen on `response` (not `request`): in Node 18+/22 over HTTP/2 behind a reverse proxy or
    // load balancer, `request` can emit `close` as soon as the request body is consumed rather
    // than when the client disconnects.
    response.on('close', async () => {
        if (isClosed) {
            return
        }
        isClosed = true

        globalThis.clearInterval(keepAliveId)
        unsubscribe()

        let remainingConnections = 0

        if (isTrackedCollaborator) {
            const unregistered = hub.unregisterConnection({
                uid,
                modelName,
                documentTitle,
                connectionId,
            })
            remainingConnections = unregistered.remainingConnections

            // Only remove the user's presence row once their last tab for this document closes.
            if (remainingConnections === 0) {
                const [removeError, remaining] = await removeDocumentPresence({
                    uid,
                    modelName,
                    documentTitle,
                })

                if (!removeError && remaining) {
                    hub.publish({
                        modelName,
                        documentTitle,
                        event: {
                            type: 'presence',
                            data: { collaborators: remaining },
                        },
                    })
                }
            }
        }

        if (!response.writableEnded) {
            response.end()
        }

        log.debug(
            `SSE stream closed for ${uid} on ${modelName}/${documentTitle} (remaining tabs: ${remainingConnections})`
        )
    })
}

// Next.js Pages Router warns ("API resolved without sending a response") when a handler's Promise
// resolves before `response.end()`. `externalResolver: true` signals that this SSE route
// intentionally keeps `response` open and manages closing it via `response.on('close')`.
export const config = { api: { externalResolver: true } }

export default withApiErrorHandler(withUserCanAccessModelCheck(handler))
