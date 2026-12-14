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

    test('records conflicts with deduplicated pendingRecipients and queries unresolved by document or model', async () => {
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
        expect(docAConflict.resolvedAt).toBeNull()
        expect(docAConflict.resolvedBy).toBeNull()

        const docAConflicts = await conflictsDb.getUnresolvedDocumentConflicts({
            modelName: 'News',
            documentTitle: 'Doc A',
        })
        const newsConflicts = await conflictsDb.getUnresolvedModelConflicts({
            modelName: 'News',
        })

        expect(docAConflicts).toHaveLength(1)
        expect(docAConflicts[0]._id).toBe(docAConflict._id)
        expect(newsConflicts).toHaveLength(2)
    })

    test('resolves a conflict once and excludes it from unresolved queries', async () => {
        const conflictsDb = await getConflictsDb()

        const conflict = await conflictsDb.recordConflict({
            modelName: 'News',
            documentTitle: 'Doc A',
            documentModifiedOn: '2026-12-14T12:01:00.000Z',
            trigger: 'rapid_succession',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })

        await conflictsDb.resolveConflict({
            conflictId: conflict._id,
            resolvedBy: 'bob',
        })

        // Second resolve call should be a no-op so the original resolver is preserved
        await conflictsDb.resolveConflict({
            conflictId: conflict._id,
            resolvedBy: 'alice',
        })

        const unresolved = await conflictsDb.getUnresolvedDocumentConflicts({
            modelName: 'News',
            documentTitle: 'Doc A',
        })
        expect(unresolved).toHaveLength(0)

        const stored = await db
            .collection(COLLECTION)
            .findOne({ modelName: 'News', documentTitle: 'Doc A' })
        expect(stored.resolvedBy).toBe('bob')
        expect(stored.resolvedAt).toBeInstanceOf(Date)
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
    })
})
