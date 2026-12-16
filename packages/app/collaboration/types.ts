import { ObjectId } from 'mongodb'
import type { User } from '../declarations'

export type CollaboratorPresence = {
    canEdit: boolean
    documentTitle: string
    isEditing: boolean
    modelName: string
    name: string
    uid: string
    updatedAt: string
}

export type CollaboratorPresenceInput = Omit<CollaboratorPresence, 'updatedAt'>

export type CollaboratorPresenceRecord = CollaboratorPresenceInput & {
    updatedAt: Date
}

export type DocumentConflict = {
    _id: string
    actorUid: string
    affectedUids: string[]
    createdAt: string
    documentModifiedOn: string
    documentTitle: string
    modelName: string
    notifiedAt: string | null
    pendingRecipients: string[]
    previousModifiedOn?: string
    resolvedAt: string | null
    resolvedBy: string | null
    trigger: ConflictTrigger
}

export type ConflictTrigger =
    | 'active_editor'
    | 'racing_state_change'
    | 'rapid_succession'
    | 'stale_base'

export type DocumentConflictInput = Pick<
    DocumentConflict,
    | 'actorUid'
    | 'affectedUids'
    | 'documentModifiedOn'
    | 'documentTitle'
    | 'modelName'
    | 'previousModifiedOn'
    | 'trigger'
>

export type DocumentConflictRecord = Omit<
    DocumentConflict,
    '_id' | 'createdAt' | 'notifiedAt' | 'resolvedAt'
> & {
    _id?: ObjectId
    createdAt: Date
    notifiedAt: Date | null
    resolvedAt: Date | null
}

export type ResolveConflictInput = {
    conflictId: string
    resolvedBy: string
}

export type MarkRecipientNotifiedInput = {
    conflictIds: string[]
    uid: string
}

export type UserModelActivity = {
    uid: string
    modelName: string
    lastWriteAt: string
}

export type UserModelActivityRecord = ActivityKey & {
    lastWriteAt: Date
}

export type ActivityLookupInput = {
    modelName: UserModelActivity['modelName']
    uids: UserModelActivity['uid'][]
}

export type CollaborationEvent =
    | { type: 'presence'; data: { collaborators: CollaboratorPresence[] } }
    | {
          type: 'documentSaved'
          data: DocumentKey & { actorUid: string; modifiedOn: string }
      }
    | {
          type: 'stateChanged'
          data: DocumentKey & { actorUid: string; state: string; modifiedOn: string }
      }
    | { type: 'conflict'; data: { conflict: DocumentConflict } }
    | {
          type: 'conflictResolved'
          data: { conflictId: string; resolvedBy: string }
      }

export type ConnectionRegistrationInput = PresenceKey & { connectionId: string }

export type SubscribeInput = DocumentKey & {
    listener: (event: CollaborationEvent) => void
}

export type PublishInput = DocumentKey & { event: CollaborationEvent }

export type ActivityKey = Pick<UserModelActivity, 'uid' | 'modelName'>

export type ModelKey = Pick<CollaboratorPresence, 'modelName'>

export type DocumentKey = Pick<CollaboratorPresence, 'modelName' | 'documentTitle'>

export type PresenceKey = Pick<
    CollaboratorPresence,
    'uid' | 'modelName' | 'documentTitle'
>

export type UpdatePresenceInput = DocumentKey & {
    user: User
    isEditing: boolean
}

export type ResolveDocumentConflictInput = Pick<
    ResolveConflictInput,
    'conflictId'
> & {
    user: User
}

export type CollaborationPublisher = {
    publish: (input: PublishInput) => void
}

export type PreviousDocumentSnapshot = {
    modifiedOn: string
    modifiedBy: string
}

export type PreviousStateChangeSnapshot = {
    source: string
    modifiedOn: string
    modifiedBy?: string
}

export type HandleDocumentSavedInput = DocumentKey & {
    actorUid: string
    documentModifiedOn: string
    incomingModifiedOn?: string
    previousVersion: PreviousDocumentSnapshot | null
    skipVersionChecks?: boolean
    hub?: CollaborationPublisher
}

export type HandleDocumentStateChangedInput = DocumentKey & {
    actorUid: string
    newState: string
    documentModifiedOn: string
    documentModifiedBy: string
    stateChangedOn: string
    expectedVersion?: string
    previousStateChange: PreviousStateChangeSnapshot | null
    hub?: CollaborationPublisher
}

export type PendingDigestGroup = {
    recipientUid: string
    modelName: string
    conflicts: DocumentConflict[]
}
