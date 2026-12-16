import createError from 'http-errors'
import type { APIError, ErrorData } from '../declarations'
import type { DocumentHistory } from '../documents/types'
import type { CollaboratorPresence, DocumentConflict, DocumentKey } from './types'

type FetchLaterInit = RequestInit & {
    activateAfter?: number
}

type FetchLaterResult = {
    readonly activated: boolean
}

type FetchLaterFn = (url: string, init?: FetchLaterInit) => FetchLaterResult

type GlobalWithFetchLater = typeof globalThis & {
    fetchLater?: FetchLaterFn
}

async function getApiError(response: Response) {
    try {
        const { status, error }: APIError = await response.json()
        return createError(status, error)
    } catch {
        return createError(500, 'An unknown error occurred and has been logged')
    }
}

function encodeDocumentPath({ modelName, documentTitle }: DocumentKey): string {
    return `/meditor/api/collaboration/models/${encodeURIComponent(
        modelName
    )}/documents/${encodeURIComponent(documentTitle)}`
}

export function getCollaborationStreamUrl(key: DocumentKey): string {
    return `${encodeDocumentPath(key)}/stream`
}

export function getCollaborationPresenceUrl(key: DocumentKey): string {
    return `${encodeDocumentPath(key)}/presence`
}

export function getResolveConflictUrl(conflictId: string): string {
    return `/meditor/api/collaboration/conflicts/${encodeURIComponent(
        conflictId
    )}/resolve`
}

export function getModelCollaborationUrl(modelName: string): string {
    return `/meditor/api/collaboration/models/${encodeURIComponent(modelName)}`
}

export async function postDocumentPresence({
    modelName,
    documentTitle,
    isEditing,
}: DocumentKey & { isEditing: boolean }): Promise<ErrorData<CollaboratorPresence[]>> {
    try {
        const response = await fetch(
            getCollaborationPresenceUrl({ modelName, documentTitle }),
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isEditing }),
            }
        )

        if (!response.ok) {
            throw await getApiError(response)
        }

        const collaborators: CollaboratorPresence[] = await response.json()
        return [null, collaborators]
    } catch (error) {
        return [error, null]
    }
}

export async function resolveConflictById(
    conflictId: string
): Promise<ErrorData<DocumentConflict>> {
    try {
        const response = await fetch(getResolveConflictUrl(conflictId), {
            method: 'POST',
        })

        if (!response.ok) {
            throw await getApiError(response)
        }

        const conflict: DocumentConflict = await response.json()
        return [null, conflict]
    } catch (error) {
        return [error, null]
    }
}

export const POSSIBLE_COLLISION_FILTER = 'collaboration:possible-collision'

export type ModelCollaborationSummary = {
    presence: CollaboratorPresence[]
    conflicts: DocumentConflict[]
}

/**
 * Fetches active presence sessions and unresolved conflicts across all documents
 * in a model in one round-trip (powers the model document list view).
 */
export async function fetchModelCollaborationSummary(
    modelName: string
): Promise<ErrorData<ModelCollaborationSummary>> {
    try {
        const response = await fetch(getModelCollaborationUrl(modelName))

        if (!response.ok) {
            throw await getApiError(response)
        }

        const summary: ModelCollaborationSummary = await response.json()
        return [null, summary]
    } catch (error) {
        return [error, null]
    }
}

/**
 * Fetches the latest revision timeline for a document without reloading the
 * page or overwriting unsaved form state.
 */
export async function fetchDocumentHistory({
    modelName,
    documentTitle,
}: DocumentKey): Promise<ErrorData<DocumentHistory[]>> {
    try {
        const response = await fetch(
            `/meditor/api/models/${encodeURIComponent(
                modelName
            )}/documents/${encodeURIComponent(documentTitle)}/history`
        )

        if (!response.ok) {
            throw await getApiError(response)
        }

        const history: DocumentHistory[] = await response.json()
        return [null, history]
    } catch (error) {
        return [error, null]
    }
}

/**
 * Installs a minimal `fetchLater()` polyfill in browsers that lack native support
 * (Firefox, Safari), falling back to `fetch(..., { keepalive: true })` or
 * `navigator.sendBeacon()` on `pagehide` so brief tab switches do not prematurely
 * clear active-editing presence while still preserving bfcache eligibility.
 */
export function ensureFetchLaterPolyfill(): void {
    if (typeof window === 'undefined') {
        return
    }

    const globalRef = globalThis as GlobalWithFetchLater

    globalRef.fetchLater ??= function fetchLater(
        url: string,
        init: FetchLaterInit = {}
    ): FetchLaterResult {
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined
        let activated = false

        function destroy() {
            window.removeEventListener('pagehide', sendNow)
            if (timeoutHandle !== undefined) {
                clearTimeout(timeoutHandle)
            }
        }

        function sendNow() {
            if (!(init.signal && init.signal.aborted)) {
                const supportsKeepalive =
                    typeof Request !== 'undefined' && 'keepalive' in Request.prototype

                if (supportsKeepalive || init.method !== 'POST' || init.headers) {
                    void fetch(url, Object.assign({}, init, { keepalive: true }))
                    activated = true
                } else if (
                    typeof navigator !== 'undefined' &&
                    typeof navigator.sendBeacon === 'function'
                ) {
                    activated = navigator.sendBeacon(
                        url,
                        init.body as BodyInit | null
                    )
                }
            }

            destroy()
        }

        window.addEventListener('pagehide', sendNow)

        if (typeof init.activateAfter === 'number' && init.activateAfter >= 0) {
            timeoutHandle = setTimeout(sendNow, init.activateAfter)
        }

        if (init.signal) {
            init.signal.addEventListener('abort', destroy)
        }

        return {
            get activated() {
                return activated
            },
        }
    }
}

/**
 * Queues a deferred `{ isEditing: false }` presence update via `fetchLater()` so
 * abruptly closed tabs still clear active-editing state quickly if the TCP/SSE
 * close lags behind.
 *
 * Callers abort the provided `AbortController` signal whenever editing ends
 * normally or the component unmounts cleanly. Wrapped in `try/catch` to absorb
 * browser `fetchLater()` per-origin quota errors safely.
 */
export function schedulePresenceLeaveBeacon({
    modelName,
    documentTitle,
    signal,
}: DocumentKey & { signal: AbortSignal }): void {
    ensureFetchLaterPolyfill()

    const globalRef = globalThis as GlobalWithFetchLater

    if (typeof globalRef.fetchLater !== 'function') {
        return
    }

    try {
        globalRef.fetchLater(
            getCollaborationPresenceUrl({ modelName, documentTitle }),
            {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ isEditing: false }),
                signal,
            }
        )
    } catch {
        // Quota or environment errors must never interrupt editing; the SSE close
        // handler and 90s presence TTL still clean up stale sessions server-side.
    }
}
