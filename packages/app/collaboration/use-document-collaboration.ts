import { useEffect, useRef, useState } from 'react'
import {
    getCollaborationStreamUrl,
    postDocumentPresence,
    schedulePresenceLeaveBeacon,
} from './http'
import type { CollaboratorPresence, DocumentKey } from './types'

export type LiveDocumentUpdate =
    | {
          kind: 'saved'
          actorUid: string
          modifiedOn: string
      }
    | {
          kind: 'stateChanged'
          actorUid: string
          state: string
          modifiedOn: string
      }

export type UseDocumentCollaborationOptions = DocumentKey & {
    currentUid: string
    isEditing: boolean
    enabled?: boolean
    onRemoteUpdate?: (update: LiveDocumentUpdate) => void
}

export type DocumentCollaborationState = {
    collaborators: CollaboratorPresence[]
    liveUpdate: LiveDocumentUpdate | null
}

function parseEventData<T>(event: MessageEvent): T | null {
    try {
        return JSON.parse(event.data) as T
    } catch {
        return null
    }
}

/**
 * Manages a document editor's real-time SSE collaboration stream, state-change-only
 * `isEditing` presence updates, and deferred tab-leave beacon.
 */
export function useDocumentCollaboration({
    modelName,
    documentTitle,
    currentUid,
    isEditing,
    enabled = true,
    onRemoteUpdate,
}: UseDocumentCollaborationOptions): DocumentCollaborationState {
    const [collaborators, setCollaborators] = useState<CollaboratorPresence[]>([])
    const [liveUpdate, setLiveUpdate] = useState<LiveDocumentUpdate | null>(null)

    const hasSentInitialEditingRef = useRef(false)
    const lastSentEditingRef = useRef(false)
    const leaveBeaconControllerRef = useRef<AbortController | null>(null)
    const onRemoteUpdateRef = useRef(onRemoteUpdate)

    useEffect(() => {
        onRemoteUpdateRef.current = onRemoteUpdate
    }, [onRemoteUpdate])

    useEffect(() => {
        setLiveUpdate(null)
    }, [modelName, documentTitle])

    // Open the document's SSE stream for presence snapshots and remote save/state events.
    useEffect(() => {
        if (
            !enabled ||
            !modelName ||
            !documentTitle ||
            typeof window === 'undefined' ||
            typeof EventSource === 'undefined'
        ) {
            setCollaborators([])
            return
        }

        const streamUrl = getCollaborationStreamUrl({
            modelName,
            documentTitle,
        })
        const eventSource = new EventSource(streamUrl)

        const handlePresence = (event: MessageEvent) => {
            const payload = parseEventData<{
                collaborators: CollaboratorPresence[]
            }>(event)

            if (payload?.collaborators) {
                setCollaborators(payload.collaborators)
            }
        }

        const handleDocumentSaved = (event: MessageEvent) => {
            const payload = parseEventData<{
                actorUid: string
                modifiedOn: string
                isNoOp?: boolean
            }>(event)

            if (!payload || payload.actorUid === currentUid) {
                return
            }

            // Ignore saves whose body content and workflow state are identical to
            // the prior revision so no-op writes do not show false conflict warnings.
            if (payload.isNoOp) {
                return
            }

            const update: LiveDocumentUpdate = {
                kind: 'saved',
                actorUid: payload.actorUid,
                modifiedOn: payload.modifiedOn,
            }
            setLiveUpdate(update)
            onRemoteUpdateRef.current?.(update)
        }

        const handleStateChanged = (event: MessageEvent) => {
            const payload = parseEventData<{
                actorUid: string
                state: string
                modifiedOn: string
            }>(event)

            if (!payload || payload.actorUid === currentUid) {
                return
            }

            const update: LiveDocumentUpdate = {
                kind: 'stateChanged',
                actorUid: payload.actorUid,
                state: payload.state,
                modifiedOn: payload.modifiedOn,
            }
            setLiveUpdate(update)
            onRemoteUpdateRef.current?.(update)
        }

        // Fail closed on network sleep/disconnect or auth expiry so stale avatars
        // from an earlier session never remain frozen on screen.
        const handleError = () => {
            setCollaborators([])
        }

        eventSource.addEventListener('presence', handlePresence)
        eventSource.addEventListener('documentSaved', handleDocumentSaved)
        eventSource.addEventListener('stateChanged', handleStateChanged)
        eventSource.addEventListener('error', handleError)

        return () => {
            eventSource.removeEventListener('presence', handlePresence)
            eventSource.removeEventListener('documentSaved', handleDocumentSaved)
            eventSource.removeEventListener('stateChanged', handleStateChanged)
            eventSource.removeEventListener('error', handleError)
            eventSource.close()
        }
    }, [enabled, modelName, documentTitle, currentUid])

    // Send a lightweight POST only when `isEditing` flips (stream connect already initializes `false`).
    useEffect(() => {
        if (!modelName || !documentTitle || typeof window === 'undefined') {
            return
        }

        // Abort any previously queued leave beacon before updating state.
        leaveBeaconControllerRef.current?.abort()
        leaveBeaconControllerRef.current = null

        if (!enabled) {
            hasSentInitialEditingRef.current = false
            lastSentEditingRef.current = false
            return
        }

        if (!hasSentInitialEditingRef.current) {
            hasSentInitialEditingRef.current = true
            lastSentEditingRef.current = isEditing

            if (!isEditing) {
                return
            }
        } else if (lastSentEditingRef.current === isEditing) {
            return
        }

        lastSentEditingRef.current = isEditing

        void postDocumentPresence({
            modelName,
            documentTitle,
            isEditing,
        }).then(([error, updated]) => {
            if (error) {
                setCollaborators([])
            } else if (updated) {
                setCollaborators(updated)
            }
        })

        if (isEditing) {
            const controller = new AbortController()
            leaveBeaconControllerRef.current = controller
            schedulePresenceLeaveBeacon({
                modelName,
                documentTitle,
                signal: controller.signal,
            })
        }
    }, [enabled, modelName, documentTitle, isEditing])

    // Cancel any queued deferred leave beacon on clean unmount (SSE close handles removal).
    useEffect(() => {
        return () => {
            leaveBeaconControllerRef.current?.abort()
            leaveBeaconControllerRef.current = null
        }
    }, [])

    return {
        collaborators,
        liveUpdate,
    }
}
