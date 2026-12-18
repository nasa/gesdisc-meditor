import { getDb } from '../../lib/mongodb'
import type { EmailMessage } from '../../email-notifications/types'
import { getActivityDb, getConflictsDb } from '../db'
import { processPendingConflictDigests } from '../digest'

describe('collaboration/digest', () => {
    let db: Awaited<ReturnType<typeof getDb>>
    const originalDisableEmails = process.env.DISABLE_EMAIL_NOTIFICATIONS
    const originalDebounceSeconds = process.env.COLLABORATION_DIGEST_DEBOUNCE_SECONDS
    const originalMaxWaitSeconds = process.env.COLLABORATION_DIGEST_MAX_WAIT_SECONDS

    beforeAll(async () => {
        db = await getDb()
    })

    beforeEach(async () => {
        delete process.env.DISABLE_EMAIL_NOTIFICATIONS
        delete process.env.COLLABORATION_DIGEST_DEBOUNCE_SECONDS
        delete process.env.COLLABORATION_DIGEST_MAX_WAIT_SECONDS

        await db.collection('users-urs').insertMany([
            {
                uid: 'alice',
                firstName: 'Alice',
                lastName: 'Author',
                emailAddress: 'alice@example.com',
            },
            {
                uid: 'bob',
                firstName: 'Bob',
                lastName: 'Reviewer',
                emailAddress: 'bob@example.com',
            },
        ])
    })

    afterEach(async () => {
        if (originalDisableEmails === undefined) {
            delete process.env.DISABLE_EMAIL_NOTIFICATIONS
        } else {
            process.env.DISABLE_EMAIL_NOTIFICATIONS = originalDisableEmails
        }

        if (originalDebounceSeconds === undefined) {
            delete process.env.COLLABORATION_DIGEST_DEBOUNCE_SECONDS
        } else {
            process.env.COLLABORATION_DIGEST_DEBOUNCE_SECONDS =
                originalDebounceSeconds
        }

        if (originalMaxWaitSeconds === undefined) {
            delete process.env.COLLABORATION_DIGEST_MAX_WAIT_SECONDS
        } else {
            process.env.COLLABORATION_DIGEST_MAX_WAIT_SECONDS = originalMaxWaitSeconds
        }

        await Promise.all([
            db.collection('users-urs').deleteMany({}),
            db.collection('collaboration-conflicts').deleteMany({}),
            db.collection('collaboration-activity').deleteMany({}),
        ])
    })

    test('debounces per (recipient, model) waiting for both recipient and actor inactivity before sending one grouped digest', async () => {
        const conflictsDb = await getConflictsDb()
        const activityDb = await getActivityDb()

        await conflictsDb.recordConflict({
            modelName: 'News',
            documentTitle: 'Doc A',
            documentModifiedOn: '2026-12-16T12:00:00.000Z',
            trigger: 'rapid_succession',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })
        await conflictsDb.recordConflict({
            modelName: 'News',
            documentTitle: 'Doc B',
            documentModifiedOn: '2026-12-16T12:01:00.000Z',
            trigger: 'stale_base',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })

        // Simulate 10 minutes after the conflicts were recorded.
        // Alice wrote 2 minutes ago (still within default 5-minute debounce); Bob has no recent writes.
        // Neither Alice nor Bob should be emailed yet while Alice's bulk run is active.
        const now = new Date(Date.now() + 10 * 60_000)
        await activityDb.recordWrite({ uid: 'alice', modelName: 'News' })
        await db
            .collection('collaboration-activity')
            .updateOne(
                { uid: 'alice', modelName: 'News' },
                { $set: { lastWriteAt: new Date(now.getTime() - 2 * 60_000) } }
            )

        const sent: Array<{ channel: string; message: EmailMessage }> = []
        const publishEmail = async (channel: string, message: EmailMessage) => {
            sent.push({ channel, message })
        }

        await processPendingConflictDigests({ now, publishEmail })
        expect(sent).toHaveLength(0)

        // Alice settles past 5 minutes, while Bob starts writing 1 minute ago:
        // Alice gets one consolidated digest for both docs; Bob stays pending.
        await db
            .collection('collaboration-activity')
            .updateOne(
                { uid: 'alice', modelName: 'News' },
                { $set: { lastWriteAt: new Date(now.getTime() - 6 * 60_000) } }
            )
        await activityDb.recordWrite({ uid: 'bob', modelName: 'News' })
        await db
            .collection('collaboration-activity')
            .updateOne(
                { uid: 'bob', modelName: 'News' },
                { $set: { lastWriteAt: new Date(now.getTime() - 1 * 60_000) } }
            )

        await processPendingConflictDigests({ now, publishEmail })
        expect(sent).toHaveLength(1)
        expect(sent[0].message.to).toEqual(['"Alice Author" <alice@example.com>'])
        expect(sent[0].message.body).toContain('/meditor/News/Doc%20A')
        expect(sent[0].message.body).toContain('/meditor/News/Doc%20B')
        expect(sent[0].message.link.url).toMatch(/\/meditor$/)

        const stillPending = await conflictsDb.getPendingNotificationConflicts()
        expect(stillPending).toHaveLength(2)
        expect(stillPending.every(c => c.pendingRecipients.join() === 'bob')).toBe(
            true
        )

        // Once Bob also settles past 5 minutes, Bob gets his single digest and conflicts close out.
        await db
            .collection('collaboration-activity')
            .updateOne(
                { uid: 'bob', modelName: 'News' },
                { $set: { lastWriteAt: new Date(now.getTime() - 6 * 60_000) } }
            )

        await processPendingConflictDigests({ now, publishEmail })
        expect(sent).toHaveLength(2)
        expect(sent[1].message.to).toEqual(['"Bob Reviewer" <bob@example.com>'])
        expect(await conflictsDb.getPendingNotificationConflicts()).toHaveLength(0)
    })

    test('honors COLLABORATION_DIGEST_DEBOUNCE_SECONDS and includes direct document links in body with base mEditor footer link', async () => {
        process.env.COLLABORATION_DIGEST_DEBOUNCE_SECONDS = '10'

        const conflictsDb = await getConflictsDb()
        const activityDb = await getActivityDb()

        await conflictsDb.recordConflict({
            modelName: 'Alerts',
            documentTitle: 'Single Alert',
            documentModifiedOn: '2026-12-16T12:00:00.000Z',
            trigger: 'active_editor',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })

        const now = new Date(Date.now() + 20_000)
        await activityDb.recordWrite({ uid: 'alice', modelName: 'Alerts' })
        await db
            .collection('collaboration-activity')
            .updateOne(
                { uid: 'alice', modelName: 'Alerts' },
                { $set: { lastWriteAt: new Date(now.getTime() - 15_000) } }
            )

        const sent: EmailMessage[] = []
        await processPendingConflictDigests({
            now,
            publishEmail: async (_channel, message) => {
                sent.push(message)
            },
        })

        expect(sent).toHaveLength(2)
        expect(sent[0].body).toContain(
            '/meditor/Alerts/Single%20Alert?compare=2026-12-16T12%3A00%3A00.000Z'
        )
        expect(sent[0].body).toContain('at 2026-12-16 12:00:00 UTC')
        expect(sent[0].body).not.toContain('reviewConflict=')
        expect(sent[0].body).not.toContain('acknowledge')
        expect(sent[0].htmlBody).toContain('<ul><li><a href="')
        expect(sent[0].htmlBody).toContain('compare=2026-12-16T12%3A00%3A00.000Z')
        expect(sent[0].htmlBody).toContain('>Single Alert</a>')
        expect(sent[0].link.url).toMatch(/\/meditor$/)
    })

    test('enforces the createdAt debounce floor even when no collaboration-activity record exists', async () => {
        const conflictsDb = await getConflictsDb()

        await conflictsDb.recordConflict({
            modelName: 'Alerts',
            documentTitle: 'Fresh Conflict',
            documentModifiedOn: '2026-12-16T12:00:00.000Z',
            trigger: 'stale_base',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })

        const sent: EmailMessage[] = []
        const publishEmail = async (_channel: string, message: EmailMessage) => {
            sent.push(message)
        }

        // Only 1 minute after creation (below default 5-minute debounce): must wait
        await processPendingConflictDigests({
            now: new Date(Date.now() + 60_000),
            publishEmail,
        })
        expect(sent).toHaveLength(0)

        // 6 minutes after creation: ready to send
        await processPendingConflictDigests({
            now: new Date(Date.now() + 6 * 60_000),
            publishEmail,
        })
        expect(sent).toHaveLength(2)
    })

    test('respects DISABLE_EMAIL_NOTIFICATIONS=true without blocking when explicitly set to false', async () => {
        const conflictsDb = await getConflictsDb()
        const activityDb = await getActivityDb()
        const now = new Date(Date.now() + 10 * 60_000)

        await conflictsDb.recordConflict({
            modelName: 'Alerts',
            documentTitle: 'Suppressed Alert',
            documentModifiedOn: '2026-12-16T12:00:00.000Z',
            trigger: 'stale_base',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })
        await activityDb.recordWrite({ uid: 'alice', modelName: 'Alerts' })
        await db
            .collection('collaboration-activity')
            .updateOne(
                { uid: 'alice', modelName: 'Alerts' },
                { $set: { lastWriteAt: new Date(now.getTime() - 10 * 60_000) } }
            )

        // When disabled, do not publish to NATS, but still mark notified so local dev stops re-logging
        process.env.DISABLE_EMAIL_NOTIFICATIONS = 'true'
        const sentWhenDisabled: EmailMessage[] = []
        await processPendingConflictDigests({
            now,
            publishEmail: async (_channel, message) => {
                sentWhenDisabled.push(message)
            },
        })
        expect(sentWhenDisabled).toHaveLength(0)
        expect(await conflictsDb.getPendingNotificationConflicts()).toHaveLength(0)

        // When explicitly "false" (truthy string trap!), emails MUST still be published
        process.env.DISABLE_EMAIL_NOTIFICATIONS = 'false'
        await conflictsDb.recordConflict({
            modelName: 'Alerts',
            documentTitle: 'Allowed Alert',
            documentModifiedOn: '2026-12-16T12:00:00.000Z',
            trigger: 'stale_base',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })

        const sentWhenFalse: EmailMessage[] = []
        await processPendingConflictDigests({
            now,
            publishEmail: async (_channel, message) => {
                sentWhenFalse.push(message)
            },
        })
        expect(sentWhenFalse).toHaveLength(2)
    })

    test('clears un-emailable recipients and isolates publish failures per recipient for retry', async () => {
        const conflictsDb = await getConflictsDb()
        const now = new Date(Date.now() + 10 * 60_000)

        await conflictsDb.recordConflict({
            modelName: 'News',
            documentTitle: 'Doc C',
            documentModifiedOn: '2026-12-16T12:00:00.000Z',
            trigger: 'stale_base',
            actorUid: 'alice',
            affectedUids: ['bob', 'ghost-user'],
        })

        // Fail delivery for Alice, succeed for Bob; ghost-user has no email record in users-urs
        const sent: EmailMessage[] = []
        await processPendingConflictDigests({
            now,
            publishEmail: async (_channel, message) => {
                if (message.to[0]?.includes('alice@example.com')) {
                    throw new Error('transient NATS publish failure')
                }
                sent.push(message)
            },
        })

        // Bob received his digest; ghost-user was cleared without sending; Alice stays pending for retry
        expect(sent).toHaveLength(1)
        expect(sent[0].to).toEqual(['"Bob Reviewer" <bob@example.com>'])

        const remaining = await conflictsDb.getPendingNotificationConflicts()
        expect(remaining).toHaveLength(1)
        expect(remaining[0].pendingRecipients).toEqual(['alice'])
    })

    test('forces digest delivery once oldest conflict reaches COLLABORATION_DIGEST_MAX_WAIT_SECONDS even during continuous writes', async () => {
        process.env.COLLABORATION_DIGEST_MAX_WAIT_SECONDS = '1800' // 30 minutes

        const conflictsDb = await getConflictsDb()
        const activityDb = await getActivityDb()

        await conflictsDb.recordConflict({
            modelName: 'News',
            documentTitle: 'Long Bulk Doc',
            documentModifiedOn: '2026-12-16T12:00:00.000Z',
            trigger: 'rapid_succession',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })

        // Simulate 35 minutes later while Alice is STILL writing 30 seconds ago
        const now = new Date(Date.now() + 35 * 60_000)
        await activityDb.recordWrite({ uid: 'alice', modelName: 'News' })
        await db
            .collection('collaboration-activity')
            .updateOne(
                { uid: 'alice', modelName: 'News' },
                { $set: { lastWriteAt: new Date(now.getTime() - 30_000) } }
            )

        const sent: EmailMessage[] = []
        await processPendingConflictDigests({
            now,
            publishEmail: async (_channel, message) => {
                sent.push(message)
            },
        })

        expect(sent).toHaveLength(2)
        expect(await conflictsDb.getPendingNotificationConflicts()).toHaveLength(0)
    })
})
