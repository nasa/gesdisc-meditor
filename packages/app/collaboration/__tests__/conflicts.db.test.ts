import type { Db } from 'mongodb'
import { getDb } from '../../lib/connections'
import { getConflictsDb } from '../db'

const COLLECTION = 'collaboration-conflicts'

describe('collaboration-conflicts DB', () => {
    let db: Db

    beforeAll(async () => {
        db = await getDb()
    })

    afterEach(async () => {
        await db.collection(COLLECTION).deleteMany({})
    })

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
            .collection(COLLECTION)
            .findOne({ modelName: 'News', documentTitle: 'Doc A' })
        expect(stored.pendingRecipients).toEqual([])
        expect(stored.notifiedAt).toBeInstanceOf(Date)

        const indexes = await db.collection(COLLECTION).indexes()
        const ttlIndex = indexes.find(
            index => index.key?.notifiedAt === 1 && !index.key?.createdAt
        )
        expect(ttlIndex).toBeDefined()
        expect(ttlIndex.expireAfterSeconds).toBe(60 * 60 * 24 * 30)
    })
})
