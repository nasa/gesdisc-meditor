import { useCallback, useEffect, useRef, useState } from 'react'
import type { ErrorData } from '../declarations'
import {
    getCollaborationStreamUrl,
    postDocumentPresence,
    resolveConflictById,
    schedulePresenceLeaveBeacon,
} from './http'
import type { CollaboratorPresence, DocumentConflict, DocumentKey } from './types'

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
    initialConflicts?: DocumentConflict[]
    onRemoteUpdate?: (update: LiveDocumentUpdate) => void
    onConflictDetected?: (conflict: DocumentConflict) => void
}

export type DocumentCollaborationState = {
    collaborators: CollaboratorPresence[]
    unresolvedConflicts: DocumentConflict[]
    liveUpdate: LiveDocumentUpdate | null
    resolveConflict: (conflictId: string) => Promise<ErrorData<DocumentConflict>>
    dismissLiveUpdate: () => void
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
 * `isEditing` presence updates, deferred tab-leave beacon, and conflict resolution.
 */
export function useDocumentCollaboration({
    modelName,
    documentTitle,
    currentUid,
    isEditing,
    initialConflicts = [],
    onRemoteUpdate,
    onConflictDetected,
}: UseDocumentCollaborationOptions): DocumentCollaborationState {
    const [collaborators, setCollaborators] = useState<CollaboratorPresence[]>([])
    const [unresolvedConflicts, setUnresolvedConflicts] =
        useState<DocumentConflict[]>(initialConflicts)
    const [liveUpdate, setLiveUpdate] = useState<LiveDocumentUpdate | null>(null)

    const hasSentInitialEditingRef = useRef(false)
    const lastSentEditingRef = useRef(false)
    const leaveBeaconControllerRef = useRef<AbortController | null>(null)
    const onRemoteUpdateRef = useRef(onRemoteUpdate)
    const onConflictDetectedRef = useRef(onConflictDetected)

    useEffect(() => {
        onRemoteUpdateRef.current = onRemoteUpdate
    }, [onRemoteUpdate])

    useEffect(() => {
        onConflictDetectedRef.current = onConflictDetected
    }, [onConflictDetected])

    // Keep SSR-seeded conflicts in sync if the user navigates between documents.
    useEffect(() => {
        setUnresolvedConflicts(initialConflicts)
        setLiveUpdate(null)
    }, [modelName, documentTitle, initialConflicts])

    // Open the document's SSE stream for presence snapshots, save/state events, and live conflicts.
    useEffect(() => {
        if (
            !modelName ||
            !documentTitle ||
            typeof window === 'undefined' ||
            typeof EventSource === 'undefined'
        ) {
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
            }>(event)

            if (!payload || payload.actorUid === currentUid) {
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

        const handleConflict = (event: MessageEvent) => {
            const payload = parseEventData<{ conflict: DocumentConflict }>(event)

            if (!payload?.conflict) {
                return
            }

            setUnresolvedConflicts(prev => {
                if (prev.some(item => item._id === payload.conflict._id)) {
                    return prev
                }
                return [payload.conflict, ...prev]
            })
            onConflictDetectedRef.current?.(payload.conflict)
        }

        const handleConflictResolved = (event: MessageEvent) => {
            const payload = parseEventData<{
                conflictId: string
                resolvedBy: string
            }>(event)

            if (!payload?.conflictId) {
                return
            }

            setUnresolvedConflicts(prev =>
                prev.filter(conflict => conflict._id !== payload.conflictId)
            )
        }

        eventSource.addEventListener('presence', handlePresence)
        eventSource.addEventListener('documentSaved', handleDocumentSaved)
        eventSource.addEventListener('stateChanged', handleStateChanged)
        eventSource.addEventListener('conflict', handleConflict)
        eventSource.addEventListener('conflictResolved', handleConflictResolved)

        return () => {
            eventSource.removeEventListener('presence', handlePresence)
            eventSource.removeEventListener('documentSaved', handleDocumentSaved)
            eventSource.removeEventListener('stateChanged', handleStateChanged)
            eventSource.removeEventListener('conflict', handleConflict)
            eventSource.removeEventListener(
                'conflictResolved',
                handleConflictResolved
            )
            eventSource.close()
        }
    }, [modelName, documentTitle, currentUid])

    // Send a lightweight POST only when `isEditing` flips (stream connect already initializes `false`).
    useEffect(() => {
        if (!modelName || !documentTitle || typeof window === 'undefined') {
            return
        }

        // Abort any previously queued leave beacon before updating state.
        leaveBeaconControllerRef.current?.abort()
        leaveBeaconControllerRef.current = null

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
            if (!error && updated) {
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
    }, [modelName, documentTitle, isEditing])

    // Cancel any queued deferred leave beacon on clean unmount (SSE close handles removal).
    useEffect(() => {
        return () => {
            leaveBeaconControllerRef.current?.abort()
            leaveBeaconControllerRef.current = null
        }
    }, [])

    const resolveConflict = useCallback(
        async (conflictId: string): Promise<ErrorData<DocumentConflict>> => {
            const [error, resolved] = await resolveConflictById(conflictId)

            if (!error && resolved) {
                setUnresolvedConflicts(prev =>
                    prev.filter(conflict => conflict._id !== conflictId)
                )
            }

            return [error, resolved]
        },
        []
    )

    const dismissLiveUpdate = useCallback(() => {
        setLiveUpdate(null)
    }, [])

    return {
        collaborators,
        unresolvedConflicts,
        liveUpdate,
        resolveConflict,
        dismissLiveUpdate,
    }
}
