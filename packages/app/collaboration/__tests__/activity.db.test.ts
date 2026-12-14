import type { Db } from 'mongodb'
import { getDb } from '../../lib/connections'
import { getActivityDb } from '../db'

const COLLECTION = 'collaboration-activity'

describe('collaboration-activity DB', () => {
    let db: Db

    beforeAll(async () => {
        db = await getDb()
    })

    afterEach(async () => {
        await db.collection(COLLECTION).deleteMany({})
    })

    test('upserts a write watermark per (uid, modelName) and advances lastWriteAt on subsequent writes', async () => {
        const activityDb = await getActivityDb()

        await activityDb.recordWrite({ uid: 'alice', modelName: 'News' })
        await activityDb.recordWrite({ uid: 'alice', modelName: 'Alerts' })

        // Backdate News watermark, then record another write to verify in-place advancement
        const tenMinutesAgo = new Date(Date.now() - 10 * 60_000)
        await db
            .collection(COLLECTION)
            .updateOne(
                { uid: 'alice', modelName: 'News' },
                { $set: { lastWriteAt: tenMinutesAgo } }
            )

        await activityDb.recordWrite({ uid: 'alice', modelName: 'News' })

        const count = await db.collection(COLLECTION).countDocuments({ uid: 'alice' })
        expect(count).toBe(2)

        const stored = await db
            .collection(COLLECTION)
            .findOne({ uid: 'alice', modelName: 'News' })
        expect(stored.lastWriteAt).toBeInstanceOf(Date)
        expect(stored.lastWriteAt.getTime()).toBeGreaterThan(tenMinutesAgo.getTime())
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
