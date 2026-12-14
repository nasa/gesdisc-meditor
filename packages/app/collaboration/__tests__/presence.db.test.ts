import type { Db } from 'mongodb'
import { getDb } from '../../lib/connections'
import { getPresenceDb } from '../db'

const COLLECTION = 'collaboration-presence'

describe('collaboration-presence DB', () => {
    let db: Db

    beforeAll(async () => {
        db = await getDb()
    })

    afterEach(async () => {
        await db.collection(COLLECTION).deleteMany({})
    })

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
            .collection(COLLECTION)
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
            .collection(COLLECTION)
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
