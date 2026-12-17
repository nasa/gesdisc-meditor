import type { Db } from 'mongodb'
import type { User } from '../../declarations'
import {
    changeDocumentState,
    createDocument,
    patchDocument,
} from '../../documents/service'
import { getDb } from '../../lib/connections'
import alertsModel from '../../models/__tests__/__fixtures__/models/alerts.json'
import editPublishWorkflow from '../../workflows/__tests__/__fixtures__/edit-publish.json'
import { getActivityDb, getConflictsDb, getPresenceDb } from '../db'
import { getCollaborationHub } from '../hub'
import type { CollaborationEvent } from '../types'

const alice: User = {
    id: 'alice',
    uid: 'alice',
    name: 'Alice Author',
    roles: [{ model: 'Alerts', role: 'Author' }],
}

const bob: User = {
    id: 'bob',
    uid: 'bob',
    name: 'Bob Author',
    roles: [{ model: 'Alerts', role: 'Author' }],
}

function makeAlert(overrides: Record<string, any> = {}) {
    return {
        title: 'Hook Test Alert',
        start: '2026-12-16T00:00:00.000Z',
        expiration: '2026-12-31T00:00:00.000Z',
        severity: 'normal',
        body: '<p>Initial body</p>',
        'x-meditor': {
            model: 'Alerts',
        },
        ...overrides,
    }
}

describe('Document Service Collaboration Hooks', () => {
    let db: Db

    beforeAll(async () => {
        db = await getDb()
    })

    beforeEach(async () => {
        await db.collection('Models').insertOne({ ...alertsModel, templates: [] })
        await db.collection('Workflows').insertOne({ ...editPublishWorkflow })
    })

    afterEach(async () => {
        await Promise.all([
            db.collection('Models').deleteMany({}),
            db.collection('Workflows').deleteMany({}),
            db.collection('Alerts').deleteMany({}),
            db.collection('collaboration-presence').deleteMany({}),
            db.collection('collaboration-conflicts').deleteMany({}),
            db.collection('collaboration-activity').deleteMany({}),
        ])
    })

    test('createDocument skips conflicts on clean sequential saves and flags stale_base non-blockingly when saving over a newer revision', async () => {
        const events: CollaborationEvent[] = []
        const unsubscribe = getCollaborationHub().subscribe({
            modelName: 'Alerts',
            documentTitle: 'Hook Test Alert',
            listener: event => events.push(event),
        })

        try {
            // 1. Alice creates v1 (brand-new document -> no conflict)
            const [v1Err, v1] = await createDocument(makeAlert(), 'Alerts', alice)
            expect(v1Err).toBeNull()
            const v1ModifiedOn = v1.insertedDocument['x-meditor'].modifiedOn

            // 2. Bob saves v2 based on v1ModifiedOn (clean sequential save -> no conflict)
            const [v2Err, v2] = await createDocument(
                makeAlert({
                    body: '<p>Bob update</p>',
                    'x-meditor': { model: 'Alerts', modifiedOn: v1ModifiedOn },
                }),
                'Alerts',
                bob
            )
            expect(v2Err).toBeNull()
            const v2ModifiedOn = v2.insertedDocument['x-meditor'].modifiedOn

            const conflictsDb = await getConflictsDb()
            expect(await conflictsDb.getPendingNotificationConflicts()).toHaveLength(
                0
            )

            // 3. Alice saves v3 using stale v1ModifiedOn -> save STILL succeeds, conflict recorded
            const [v3Err] = await createDocument(
                makeAlert({
                    body: '<p>Alice stale edit</p>',
                    'x-meditor': { model: 'Alerts', modifiedOn: v1ModifiedOn },
                }),
                'Alerts',
                alice
            )
            expect(v3Err).toBeNull()

            const conflicts = await conflictsDb.getPendingNotificationConflicts()
            expect(conflicts).toHaveLength(1)
            expect(conflicts[0]).toMatchObject({
                trigger: 'stale_base',
                actorUid: 'alice',
                affectedUids: ['bob'],
                previousModifiedOn: v2ModifiedOn,
            })

            const activityDb = await getActivityDb()
            const activity = await activityDb.getActivityForUsers({
                modelName: 'Alerts',
                uids: ['alice', 'bob'],
            })
            expect(activity.map(a => a.uid).sort()).toEqual(['alice', 'bob'])
            expect(events.map(e => e.type)).toEqual([
                'documentSaved',
                'documentSaved',
                'documentSaved',
            ])
        } finally {
            unsubscribe()
        }
    })

    test('patchDocument skips version checks when no one is editing and flags active_editor when another curator is editing', async () => {
        const [v1Err] = await createDocument(makeAlert(), 'Alerts', bob)
        expect(v1Err).toBeNull()

        // Patch right after Bob's save with no active editor -> no conflict
        const [cleanPatchErr] = await patchDocument(
            'Hook Test Alert',
            'Alerts',
            alice,
            [{ op: 'replace', path: '/body', value: '<p>Patched 1</p>' }]
        )
        expect(cleanPatchErr).toBeNull()

        const conflictsDb = await getConflictsDb()
        expect(await conflictsDb.getPendingNotificationConflicts()).toHaveLength(0)

        // Now Bob is actively editing in the UI -> patch flags active_editor
        const presenceDb = await getPresenceDb()
        await presenceDb.upsertPresence({
            uid: 'bob',
            name: 'Bob Author',
            modelName: 'Alerts',
            documentTitle: 'Hook Test Alert',
            canEdit: true,
            isEditing: true,
        })

        const [collidingPatchErr] = await patchDocument(
            'Hook Test Alert',
            'Alerts',
            alice,
            [{ op: 'replace', path: '/body', value: '<p>Patched 2</p>' }]
        )
        expect(collidingPatchErr).toBeNull()

        const conflicts = await conflictsDb.getPendingNotificationConflicts()
        expect(conflicts).toHaveLength(1)
        expect(conflicts[0]).toMatchObject({
            trigger: 'active_editor',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })
    })

    test('changeDocumentState allows normal handoffs, flags opt-in expectedVersion mismatch, and detects racing_state_change', async () => {
        // Alice saves Draft
        const [v1Err, v1] = await createDocument(makeAlert(), 'Alerts', alice)
        expect(v1Err).toBeNull()
        const v1ModifiedOn = v1.insertedDocument['x-meditor'].modifiedOn

        // Bob transitions Draft -> Published right after Alice's save (normal handoff -> 0 conflicts)
        const [publishErr] = await changeDocumentState(
            'Hook Test Alert',
            'Alerts',
            'Published',
            bob,
            { disableEmailNotifications: true, disableQueuePublication: true }
        )
        expect(publishErr).toBeNull()

        const conflictsDb = await getConflictsDb()
        expect(await conflictsDb.getPendingNotificationConflicts()).toHaveLength(0)

        // Alice immediately transitions Published -> Hidden within 1m of Bob's transition -> racing_state_change
        const [raceErr] = await changeDocumentState(
            'Hook Test Alert',
            'Alerts',
            'Hidden',
            alice,
            { disableEmailNotifications: true, disableQueuePublication: true }
        )
        expect(raceErr).toBeNull()

        let conflicts = await conflictsDb.getPendingNotificationConflicts()
        expect(conflicts).toHaveLength(1)
        expect(conflicts[0]).toMatchObject({
            trigger: 'racing_state_change',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })

        // Alice saves a fresh v2 Draft; Bob publishes with stale expectedVersion (v1ModifiedOn) -> stale_base
        const [v2Err] = await createDocument(
            makeAlert({
                body: '<p>Fresh v2</p>',
                'x-meditor': { model: 'Alerts', modifiedOn: v1ModifiedOn },
            }),
            'Alerts',
            alice
        )
        expect(v2Err).toBeNull()

        const [staleTransitionErr] = await changeDocumentState(
            'Hook Test Alert',
            'Alerts',
            'Published',
            bob,
            {
                disableEmailNotifications: true,
                disableQueuePublication: true,
                expectedVersion: v1ModifiedOn,
            }
        )
        expect(staleTransitionErr).toBeNull()

        conflicts = await conflictsDb.getPendingNotificationConflicts()
        expect(conflicts).toHaveLength(2)
        expect(conflicts[1]).toMatchObject({
            trigger: 'stale_base',
            actorUid: 'bob',
            affectedUids: ['alice'],
            previousModifiedOn: v1ModifiedOn,
        })
    })

    test('skips conflicts and flags isNoOp when content and workflow state are unchanged, but flags conflicts when saving resets a Published document to Draft', async () => {
        const events: CollaborationEvent[] = []
        const unsubscribe = getCollaborationHub().subscribe({
            modelName: 'Alerts',
            documentTitle: 'Hook Test Alert',
            listener: event => events.push(event),
        })

        try {
            // Alice creates v1 (Draft)
            const [v1Err] = await createDocument(makeAlert(), 'Alerts', alice)
            expect(v1Err).toBeNull()

            // Bob re-posts identical body content (different key order, no modifiedOn) in Draft -> true no-op
            const makeReorderedAlert = () => ({
                body: '<p>Initial body</p>',
                severity: 'normal',
                expiration: '2026-12-31T00:00:00.000Z',
                start: '2026-12-16T00:00:00.000Z',
                title: 'Hook Test Alert',
                'x-meditor': { model: 'Alerts' },
            })
            const [noopErr] = await createDocument(
                makeReorderedAlert(),
                'Alerts',
                bob
            )
            expect(noopErr).toBeNull()

            const conflictsDb = await getConflictsDb()
            expect(await conflictsDb.getPendingNotificationConflicts()).toHaveLength(
                0
            )

            const noopEvent = events[events.length - 1]
            expect(noopEvent).toMatchObject({
                type: 'documentSaved',
                data: { actorUid: 'bob', isNoOp: true },
            })

            // Alice publishes the document (Draft -> Published)
            const [publishErr] = await changeDocumentState(
                'Hook Test Alert',
                'Alerts',
                'Published',
                alice,
                { disableEmailNotifications: true, disableQueuePublication: true }
            )
            expect(publishErr).toBeNull()

            // Bob re-posts identical body content on top of Published -> resets state to Draft, NOT a no-op!
            const [demoteErr] = await createDocument(
                makeReorderedAlert(),
                'Alerts',
                bob
            )
            expect(demoteErr).toBeNull()

            const conflicts = await conflictsDb.getPendingNotificationConflicts()
            expect(conflicts).toHaveLength(1)
            expect(conflicts[0]).toMatchObject({
                trigger: 'rapid_succession',
                actorUid: 'bob',
                affectedUids: ['alice'],
            })
        } finally {
            unsubscribe()
        }
    })
})
