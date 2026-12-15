import EventEmitter from 'node:events'
import type {
    CollaborationEvent,
    ConnectionRegistrationInput,
    PublishInput,
    SubscribeInput,
} from './types'

/**
 * In-process SSE event bus and multi-tab connection registry for document collaboration.
 *
 * External context & invariants:
 * - mEditor runs as a single long-lived `meditor_app` Node container, so an in-process
 *   `EventEmitter` fans out real-time presence, save, state-change, and conflict events to open
 *   SSE streams without needing Redis or cross-instance pub/sub.
 * - `collaboration-presence` stores one row per `(uid, modelName, documentTitle)`, while a single
 *   curator may open multiple browser tabs for the same document. `#connections` tracks active
 *   SSE stream IDs per `(uid, modelName, documentTitle)` so disconnect cleanup only removes the
 *   user's presence row when their last tab closes.
 */
class CollaborationHub {
    constructor() {
        // Node's EventEmitter warns once more than 10 listeners subscribe to a single event name
        // (`defaultMaxListeners = 10`). More than 10 concurrent tabs on one document is valid here;
        // listener cleanup is enforced by calling the `unsubscribe` callback on `response.on('close')`.
        this.#emitter.setMaxListeners(Infinity)
    }

    // JSON-encoded keys avoid delimiter collisions when model names or document titles contain
    // underscores, slashes, or spaces (e.g., ("A_B", "C") vs. ("A", "B_C")).
    // Callers inside this class must pass object properties in a consistent order.
    static #toKey = (json: Record<string, unknown>): string => JSON.stringify([json])

    #emitter = new EventEmitter()
    #connections = new Map<string, Set<string>>()

    /**
     * Subscribes an open SSE stream to all collaboration events for one document.
     *
     * Returns an `unsubscribe` closure so the SSE route can tear down its listener on
     * `response.on('close')` without needing to retain the internal channel key or callback reference.
     */
    subscribe({ modelName, documentTitle, listener }: SubscribeInput) {
        const key = CollaborationHub.#toKey({ modelName, documentTitle })
        this.#emitter.on(key, listener)

        return () => {
            this.#emitter.off(key, listener)
        }
    }

    /**
     * Broadcasts a typed collaboration event to every open SSE stream watching this document.
     */
    publish({ modelName, documentTitle, event }: PublishInput) {
        const key = CollaborationHub.#toKey({ modelName, documentTitle })

        this.#emitter.emit(key, event)
    }

    /**
     * Registers a newly opened SSE stream (`connectionId`) for a user on a document and returns
     * how many tabs that user currently has open on it.
     */
    registerConnection({
        uid,
        modelName,
        documentTitle,
        connectionId,
    }: ConnectionRegistrationInput) {
        const key = CollaborationHub.#toKey({
            uid,
            modelName,
            documentTitle,
        })

        let active = this.#connections.get(key)

        if (!active || active.size === 0) {
            active = new Set<string>()

            this.#connections.set(key, active)
        }

        active.add(connectionId)

        return active.size
    }

    /**
     * Unregisters a closing SSE stream and prunes empty Map entries so closed documents do not
     * accumulate over long container uptimes.
     *
     * Callers should only remove the user's `collaboration-presence` record when
     * `remainingConnections === 0` (meaning their last tab for this document just closed).
     */
    unregisterConnection({
        uid,
        modelName,
        documentTitle,
        connectionId,
    }: ConnectionRegistrationInput) {
        const key = CollaborationHub.#toKey({
            uid,
            modelName,
            documentTitle,
        })
        const active = this.#connections.get(key)
        active?.delete(connectionId)

        if (!active || active.size === 0) {
            this.#connections.delete(key)

            return { remainingConnections: 0 }
        }

        return { remainingConnections: active.size }
    }
}

/**
 * Encodes a `CollaborationEvent` into a W3C Server-Sent Events frame (`event:` + `data:` + `\n\n`).
 *
 * `JSON.stringify` escapes embedded newlines as `\\n`, keeping `data:` safely on a single SSE line.
 */
export function formatSseEvent(event: CollaborationEvent): string {
    return [
        `event: ${event.type}`,
        `data: ${JSON.stringify(event.data)}`,
        ``,
        ``,
    ].join(`\n`)
}

/**
 * Creates an isolated hub instance (used by tests to avoid cross-test listener/connection state).
 */
export function createCollaborationHub() {
    return new CollaborationHub()
}

/**
 * Returns the process-wide collaboration hub, anchored on `globalThis`.
 *
 * In `next dev`, HMR re-evaluates modules on save; storing the instance on
 * `globalThis` keeps existing open SSE streams connected to the
 * same event bus that newly reloaded API routes publish to.
 */
export function getCollaborationHub() {
    const globalRef = globalThis as typeof globalThis & {
        _collaborationHub?: CollaborationHub
    }

    globalRef._collaborationHub ??= createCollaborationHub()

    return globalRef._collaborationHub
}
