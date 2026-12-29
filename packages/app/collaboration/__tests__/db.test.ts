import type { Db } from 'mongodb'
import { getDb } from '../../lib/connections'
import { getActivityDb, getConflictsDb, getPresenceDb } from '../db'

const ACTIVITY_COLLECTION = 'collaboration-activity'
const CONFLICTS_COLLECTION = 'collaboration-conflicts'
const PRESENCE_COLLECTION = 'collaboration-presence'

describe('Collaboration DB', () => {
    let db: Db

    beforeAll(async () => {
        db = await getDb()
    })

    afterEach(async () => {
        await Promise.all([
            db.collection(ACTIVITY_COLLECTION).deleteMany({}),
            db.collection(CONFLICTS_COLLECTION).deleteMany({}),
            db.collection(PRESENCE_COLLECTION).deleteMany({}),
        ])
    })

    describe('collaboration-activity', () => {
        test('upserts a write watermark per (uid, modelName) and advances lastWriteAt on subsequent writes', async () => {
            const activityDb = await getActivityDb()

            await activityDb.recordWrite({ uid: 'alice', modelName: 'News' })
            await activityDb.recordWrite({ uid: 'alice', modelName: 'Alerts' })

            // Backdate News watermark, then record another write to verify in-place advancement
            const tenMinutesAgo = new Date(Date.now() - 10 * 60_000)
            await db
                .collection(ACTIVITY_COLLECTION)
                .updateOne(
                    { uid: 'alice', modelName: 'News' },
                    { $set: { lastWriteAt: tenMinutesAgo } }
                )

            await activityDb.recordWrite({ uid: 'alice', modelName: 'News' })

            const count = await db
                .collection(ACTIVITY_COLLECTION)
                .countDocuments({ uid: 'alice' })
            expect(count).toBe(2)

            const stored = await db
                .collection(ACTIVITY_COLLECTION)
                .findOne({ uid: 'alice', modelName: 'News' })
            expect(stored.lastWriteAt).toBeInstanceOf(Date)
            expect(stored.lastWriteAt.getTime()).toBeGreaterThan(
                tenMinutesAgo.getTime()
            )
        })

        test('fetches activity watermarks scoped to the requested model and uids', async () => {
            const activityDb = await getActivityDb()

            await activityDb.recordWrite({ uid: 'alice', modelName: 'News' })
            await activityDb.recordWrite({ uid: 'bob', modelName: 'News' })
            await activityDb.recordWrite({ uid: 'alice', modelName: 'Alerts' })

            const newsSubset = await activityDb.getActivityForUsers({
                modelName: 'News',
                uids: ['alice', 'charlie'],
            })

            expect(newsSubset).toHaveLength(1)
            expect(newsSubset[0]).toMatchObject({
                uid: 'alice',
                modelName: 'News',
            })
            expect(typeof newsSubset[0].lastWriteAt).toBe('string')

            const emptyResult = await activityDb.getActivityForUsers({
                modelName: 'News',
                uids: [],
            })
            expect(emptyResult).toEqual([])
        })
    })

    describe('collaboration-conflicts', () => {
        test('records conflicts with deduplicated pendingRecipients for digest delivery', async () => {
            const conflictsDb = await getConflictsDb()

            const docAConflict = await conflictsDb.recordConflict({
                modelName: 'News',
                documentTitle: 'Doc A',
                documentModifiedOn: '2026-12-14T12:01:00.000Z',
                previousModifiedOn: '2026-12-14T12:00:00.000Z',
                trigger: 'stale_base',
                actorUid: 'alice',
                // Include duplicate and actorUid to confirm deduplication
                affectedUids: ['bob', 'alice', 'bob'],
            })

            await conflictsDb.recordConflict({
                modelName: 'News',
                documentTitle: 'Doc B',
                documentModifiedOn: '2026-12-14T12:02:00.000Z',
                trigger: 'active_editor',
                actorUid: 'charlie',
                affectedUids: ['bob'],
            })

            expect(docAConflict._id).toBeTruthy()
            expect(docAConflict.pendingRecipients.sort()).toEqual(['alice', 'bob'])
            expect(docAConflict.notifiedAt).toBeNull()

            const pending = await conflictsDb.getPendingNotificationConflicts()
            expect(pending).toHaveLength(2)
            expect(pending[0]._id).toBe(docAConflict._id)
        })

        test('tracks per-recipient notification and stamps notifiedAt once all recipients are notified', async () => {
            const conflictsDb = await getConflictsDb()

            const conflict = await conflictsDb.recordConflict({
                modelName: 'News',
                documentTitle: 'Doc A',
                documentModifiedOn: '2026-12-14T12:01:00.000Z',
                trigger: 'racing_state_change',
                actorUid: 'alice',
                affectedUids: ['bob'],
            })

            // Notify Alice first; Bob is still pending so notifiedAt must stay null
            await conflictsDb.markRecipientNotified({
                conflictIds: [conflict._id],
                uid: 'alice',
            })

            const stillPending = await conflictsDb.getPendingNotificationConflicts()
            expect(stillPending).toHaveLength(1)
            expect(stillPending[0].pendingRecipients).toEqual(['bob'])
            expect(stillPending[0].notifiedAt).toBeNull()

            // Notify Bob; all recipients are now notified so notifiedAt is stamped
            await conflictsDb.markRecipientNotified({
                conflictIds: [conflict._id],
                uid: 'bob',
            })

            const nonePending = await conflictsDb.getPendingNotificationConflicts()
            expect(nonePending).toHaveLength(0)

            const stored = await db
                .collection(CONFLICTS_COLLECTION)
                .findOne({ modelName: 'News', documentTitle: 'Doc A' })
            expect(stored.pendingRecipients).toEqual([])
            expect(stored.notifiedAt).toBeInstanceOf(Date)

            const indexes = await db.collection(CONFLICTS_COLLECTION).indexes()
            const ttlIndex = indexes.find(
                index => index.key?.notifiedAt === 1 && !index.key?.createdAt
            )
            expect(ttlIndex).toBeDefined()
            expect(ttlIndex.expireAfterSeconds).toBe(60 * 60 * 24 * 30)
        })
    })

    describe('collaboration-presence', () => {
        test('upserts per (uid, modelName, documentTitle) without colliding across documents', async () => {
            const presenceDb = await getPresenceDb()

            await presenceDb.upsertPresence({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
                name: 'Alice Author',
                canEdit: true,
                isEditing: false,
            })

            // Same user opens a second document: should create a distinct record, not overwrite Doc A
            await presenceDb.upsertPresence({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc B',
                name: 'Alice Author',
                canEdit: true,
                isEditing: true,
            })

            // Re-upserting the same compound key updates in place
            await presenceDb.upsertPresence({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
                name: 'Alice Author',
                canEdit: true,
                isEditing: true,
            })

            const docAPresence = await presenceDb.getDocumentPresence({
                modelName: 'News',
                documentTitle: 'Doc A',
            })
            const docBPresence = await presenceDb.getDocumentPresence({
                modelName: 'News',
                documentTitle: 'Doc B',
            })
            const modelPresence = await presenceDb.getModelPresence({
                modelName: 'News',
            })

            expect(docAPresence).toHaveLength(1)
            expect(docAPresence[0]).toMatchObject({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
                canEdit: true,
                isEditing: true,
            })
            expect(docBPresence).toHaveLength(1)
            expect(modelPresence).toHaveLength(2)
        })

        test('excludes stale records older than the freshness window on read', async () => {
            const presenceDb = await getPresenceDb()

            await presenceDb.upsertPresence({
                uid: 'fresh-user',
                modelName: 'News',
                documentTitle: 'Doc A',
                name: 'Fresh User',
                canEdit: true,
                isEditing: true,
            })

            await presenceDb.upsertPresence({
                uid: 'stale-user',
                modelName: 'News',
                documentTitle: 'Doc A',
                name: 'Stale User',
                canEdit: false,
                isEditing: false,
            })

            // Backdate stale-user well past the 90s TTL so we verify query-time filtering
            // without waiting for MongoDB's background TTL monitor
            const twoMinutesAgo = new Date(Date.now() - 120_000)
            await db
                .collection(PRESENCE_COLLECTION)
                .updateOne(
                    { uid: 'stale-user', modelName: 'News', documentTitle: 'Doc A' },
                    { $set: { updatedAt: twoMinutesAgo } }
                )

            const docPresence = await presenceDb.getDocumentPresence({
                modelName: 'News',
                documentTitle: 'Doc A',
            })
            const modelPresence = await presenceDb.getModelPresence({
                modelName: 'News',
            })

            expect(docPresence.map(p => p.uid)).toEqual(['fresh-user'])
            expect(modelPresence.map(p => p.uid)).toEqual(['fresh-user'])
        })

        test('refreshes updatedAt with touchPresence and deletes only the targeted session with removePresence', async () => {
            const presenceDb = await getPresenceDb()

            await presenceDb.upsertPresence({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
                name: 'Alice Author',
                canEdit: true,
                isEditing: true,
            })

            await presenceDb.upsertPresence({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc B',
                name: 'Alice Author',
                canEdit: true,
                isEditing: false,
            })

            await presenceDb.upsertPresence({
                uid: 'bob',
                modelName: 'News',
                documentTitle: 'Doc A',
                name: 'Bob Viewer',
                canEdit: false,
                isEditing: false,
            })

            // Backdate Alice on Doc A, then verify touchPresence brings her back into the fresh window
            const twoMinutesAgo = new Date(Date.now() - 120_000)
            await db
                .collection(PRESENCE_COLLECTION)
                .updateOne(
                    { uid: 'alice', modelName: 'News', documentTitle: 'Doc A' },
                    { $set: { updatedAt: twoMinutesAgo } }
                )

            await presenceDb.touchPresence({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
            })

            const afterTouch = await presenceDb.getDocumentPresence({
                modelName: 'News',
                documentTitle: 'Doc A',
            })
            const touchedAlice = afterTouch.find(p => p.uid === 'alice')
            expect(touchedAlice).toBeDefined()
            expect(new Date(touchedAlice.updatedAt).getTime()).toBeGreaterThan(
                twoMinutesAgo.getTime()
            )

            // Removing Alice from Doc A must leave Bob on Doc A and Alice on Doc B intact
            await presenceDb.removePresence({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
            })

            const docAAfterRemove = await presenceDb.getDocumentPresence({
                modelName: 'News',
                documentTitle: 'Doc A',
            })
            const docBAfterRemove = await presenceDb.getDocumentPresence({
                modelName: 'News',
                documentTitle: 'Doc B',
            })

            expect(docAAfterRemove.map(p => p.uid)).toEqual(['bob'])
            expect(docBAfterRemove.map(p => p.uid)).toEqual(['alice'])
        })
    })
})
