import type { Db } from 'mongodb'
import { getDb } from '../../lib/connections'
import { handleDocumentSaved, handleDocumentStateChanged } from '../collisions'
import { getActivityDb, getConflictsDb, getPresenceDb } from '../db'
import { createCollaborationHub } from '../hub'
import type { CollaborationEvent } from '../types'

describe('Collaboration Collision Detection', () => {
    let db: Db

    beforeAll(async () => {
        db = await getDb()
    })

    afterEach(async () => {
        await Promise.all([
            db.collection('collaboration-presence').deleteMany({}),
            db.collection('collaboration-conflicts').deleteMany({}),
            db.collection('collaboration-activity').deleteMany({}),
        ])
    })

    describe('handleDocumentSaved', () => {
        test('skips conflicts for brand-new documents, sequential saves, self-saves, and view-only/idle tabs while still recording activity and broadcasting', async () => {
            const hub = createCollaborationHub()
            const events: CollaborationEvent[] = []
            hub.subscribe({
                modelName: 'News',
                documentTitle: 'Doc A',
                listener: event => events.push(event),
            })

            // View-only user and idle editor must not trigger active_editor conflicts
            const presenceDb = await getPresenceDb()
            await presenceDb.upsertPresence({
                uid: 'viewer',
                name: 'View Only',
                modelName: 'News',
                documentTitle: 'Doc A',
                canEdit: false,
                isEditing: false,
            })
            await presenceDb.upsertPresence({
                uid: 'idle-editor',
                name: 'Idle Editor',
                modelName: 'News',
                documentTitle: 'Doc A',
                canEdit: true,
                isEditing: false,
            })

            // 1. Brand-new document
            const brandNew = await handleDocumentSaved({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'alice',
                documentModifiedOn: '2026-12-15T12:00:00.000Z',
                previousVersion: null,
                hub,
            })
            expect(brandNew).toBeNull()

            // 2. Clean sequential save (writer loaded latest version)
            const sequential = await handleDocumentSaved({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'bob',
                documentModifiedOn: '2026-12-15T12:00:10.000Z',
                incomingModifiedOn: '2026-12-15T12:00:00.000Z',
                previousVersion: {
                    modifiedOn: '2026-12-15T12:00:00.000Z',
                    modifiedBy: 'alice',
                },
                hub,
            })
            expect(sequential).toBeNull()

            // 3. Same user saving rapidly without incomingModifiedOn (self-edit excluded)
            const selfEdit = await handleDocumentSaved({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'bob',
                documentModifiedOn: '2026-12-15T12:00:20.000Z',
                previousVersion: {
                    modifiedOn: '2026-12-15T12:00:10.000Z',
                    modifiedBy: 'bob',
                },
                hub,
            })
            expect(selfEdit).toBeNull()

            const conflictsDb = await getConflictsDb()
            expect(
                await conflictsDb.getUnresolvedDocumentConflicts({
                    modelName: 'News',
                    documentTitle: 'Doc A',
                })
            ).toHaveLength(0)

            const activityDb = await getActivityDb()
            const activity = await activityDb.getActivityForUsers({
                modelName: 'News',
                uids: ['alice', 'bob'],
            })
            expect(activity.map(a => a.uid).sort()).toEqual(['alice', 'bob'])
            expect(events.map(e => e.type)).toEqual([
                'documentSaved',
                'documentSaved',
                'documentSaved',
            ])
        })

        test('flags stale_base when incomingModifiedOn is older than latest and unions active editors into affectedUids', async () => {
            const hub = createCollaborationHub()
            const events: CollaborationEvent[] = []
            hub.subscribe({
                modelName: 'News',
                documentTitle: 'Doc A',
                listener: event => events.push(event),
            })

            const presenceDb = await getPresenceDb()
            await presenceDb.upsertPresence({
                uid: 'charlie',
                name: 'Charlie Editor',
                modelName: 'News',
                documentTitle: 'Doc A',
                canEdit: true,
                isEditing: true,
            })

            const conflict = await handleDocumentSaved({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'alice',
                documentModifiedOn: '2026-12-15T12:05:00.000Z',
                incomingModifiedOn: '2026-12-15T12:00:00.000Z',
                previousVersion: {
                    modifiedOn: '2026-12-15T12:03:00.000Z',
                    modifiedBy: 'bob',
                },
                hub,
            })

            expect(conflict).toMatchObject({
                trigger: 'stale_base',
                actorUid: 'alice',
                previousModifiedOn: '2026-12-15T12:03:00.000Z',
            })
            expect(conflict.affectedUids.sort()).toEqual(['bob', 'charlie'])
            expect(events.map(e => e.type)).toEqual(['documentSaved', 'conflict'])
        })

        test('flags rapid_succession only within 1 minute for blind saves and respects skipVersionChecks for patchDocument', async () => {
            const hub = createCollaborationHub()

            // Blind save (no incomingModifiedOn) 30s after Bob's save -> rapid_succession
            const rapid = await handleDocumentSaved({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'alice',
                documentModifiedOn: '2026-12-15T12:00:30.000Z',
                previousVersion: {
                    modifiedOn: '2026-12-15T12:00:00.000Z',
                    modifiedBy: 'bob',
                },
                hub,
            })
            expect(rapid?.trigger).toBe('rapid_succession')
            expect(rapid?.affectedUids).toEqual(['bob'])

            // Blind save 2 minutes later -> no conflict
            const outsideWindow = await handleDocumentSaved({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'alice',
                documentModifiedOn: '2026-12-15T12:02:01.000Z',
                previousVersion: {
                    modifiedOn: '2026-12-15T12:00:00.000Z',
                    modifiedBy: 'bob',
                },
                hub,
            })
            expect(outsideWindow).toBeNull()

            // patchDocument (skipVersionChecks: true) skips rapid_succession but still flags active_editor
            const skippedPatch = await handleDocumentSaved({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'alice',
                documentModifiedOn: '2026-12-15T12:00:15.000Z',
                previousVersion: {
                    modifiedOn: '2026-12-15T12:00:00.000Z',
                    modifiedBy: 'bob',
                },
                skipVersionChecks: true,
                hub,
            })
            expect(skippedPatch).toBeNull()

            const presenceDb = await getPresenceDb()
            await presenceDb.upsertPresence({
                uid: 'bob',
                name: 'Bob Editor',
                modelName: 'News',
                documentTitle: 'Doc A',
                canEdit: true,
                isEditing: true,
            })

            const activeEditorPatch = await handleDocumentSaved({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'alice',
                documentModifiedOn: '2026-12-15T12:00:15.000Z',
                previousVersion: {
                    modifiedOn: '2026-12-15T12:00:00.000Z',
                    modifiedBy: 'bob',
                },
                skipVersionChecks: true,
                hub,
            })
            expect(activeEditorPatch?.trigger).toBe('active_editor')
            expect(activeEditorPatch?.affectedUids).toEqual(['bob'])
        })
    })

    describe('handleDocumentStateChanged', () => {
        test('excludes normal Author save -> Publisher handoff (source === Init) while recording activity and emitting stateChanged', async () => {
            const hub = createCollaborationHub()
            const events: CollaborationEvent[] = []
            hub.subscribe({
                modelName: 'News',
                documentTitle: 'Doc A',
                listener: event => events.push(event),
            })

            const conflict = await handleDocumentStateChanged({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'publisher',
                newState: 'Published',
                documentModifiedOn: '2026-12-15T12:00:00.000Z',
                documentModifiedBy: 'author',
                stateChangedOn: '2026-12-15T12:00:15.000Z',
                previousStateChange: {
                    source: 'Init',
                    modifiedOn: '2026-12-15T12:00:00.000Z',
                },
                hub,
            })

            expect(conflict).toBeNull()
            expect(events.map(e => e.type)).toEqual(['stateChanged'])

            const activityDb = await getActivityDb()
            const activity = await activityDb.getActivityForUsers({
                modelName: 'News',
                uids: ['publisher'],
            })
            expect(activity).toHaveLength(1)
        })

        test('flags opt-in expectedVersion mismatch, racing_state_change within 1m, and active_editor', async () => {
            const hub = createCollaborationHub()
            const events: CollaborationEvent[] = []
            hub.subscribe({
                modelName: 'News',
                documentTitle: 'Doc A',
                listener: event => events.push(event),
            })

            // 1. Opt-in expectedVersion mismatch
            const staleVersion = await handleDocumentStateChanged({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'publisher',
                newState: 'Published',
                documentModifiedOn: '2026-12-15T12:05:00.000Z',
                documentModifiedBy: 'author',
                stateChangedOn: '2026-12-15T12:06:00.000Z',
                expectedVersion: '2026-12-15T12:00:00.000Z',
                previousStateChange: {
                    source: 'Init',
                    modifiedOn: '2026-12-15T12:05:00.000Z',
                },
                hub,
            })
            expect(staleVersion).toMatchObject({
                trigger: 'stale_base',
                actorUid: 'publisher',
                affectedUids: ['author'],
                previousModifiedOn: '2026-12-15T12:00:00.000Z',
            })

            // 2. Racing state change by another user within 1 minute
            const racing = await handleDocumentStateChanged({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'publisher-2',
                newState: 'Published',
                documentModifiedOn: '2026-12-15T12:05:00.000Z',
                documentModifiedBy: 'author',
                stateChangedOn: '2026-12-15T12:06:30.000Z',
                previousStateChange: {
                    source: 'Draft',
                    modifiedOn: '2026-12-15T12:06:00.000Z',
                    modifiedBy: 'publisher-1',
                },
                hub,
            })
            expect(racing).toMatchObject({
                trigger: 'racing_state_change',
                actorUid: 'publisher-2',
                affectedUids: ['publisher-1'],
            })

            // 3. Active editor while transitioning state
            const presenceDb = await getPresenceDb()
            await presenceDb.upsertPresence({
                uid: 'editor',
                name: 'Active Editor',
                modelName: 'News',
                documentTitle: 'Doc A',
                canEdit: true,
                isEditing: true,
            })

            const activeEditor = await handleDocumentStateChanged({
                modelName: 'News',
                documentTitle: 'Doc A',
                actorUid: 'publisher-2',
                newState: 'Hidden',
                documentModifiedOn: '2026-12-15T12:05:00.000Z',
                documentModifiedBy: 'author',
                stateChangedOn: '2026-12-15T12:10:00.000Z',
                previousStateChange: {
                    source: 'Draft',
                    modifiedOn: '2026-12-15T12:06:30.000Z',
                    modifiedBy: 'publisher-2',
                },
                hub,
            })
            expect(activeEditor).toMatchObject({
                trigger: 'active_editor',
                actorUid: 'publisher-2',
                affectedUids: ['editor'],
            })

            expect(events.filter(e => e.type === 'conflict')).toHaveLength(3)
        })
    })
})
