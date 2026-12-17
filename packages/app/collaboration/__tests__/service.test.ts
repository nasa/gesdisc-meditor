import type { Db } from 'mongodb'
import type { User } from '../../declarations'
import { getDb } from '../../lib/connections'
import alertsModel from '../../models/__tests__/__fixtures__/models/alerts.json'
import editPublishWorkflow from '../../workflows/__tests__/__fixtures__/edit-publish.json'
import editReviewPublishWorkflow from '../../workflows/__tests__/__fixtures__/edit-review-publish.json'
import { removeDocumentPresence, updateDocumentPresence } from '../service'

const mockAlertDocument = {
    title: 'Test Alert',
    'x-meditor': {
        model: 'Alerts',
        modifiedOn: '2026-12-14T12:00:00.000Z',
        modifiedBy: 'alice',
        states: [
            {
                source: 'Init',
                target: 'Draft',
                modifiedOn: '2026-12-14T12:00:00.000Z',
            },
        ],
    },
}

const authorUser: User = {
    id: 'alice',
    uid: 'alice',
    name: 'Alice Author',
    roles: [{ model: 'Alerts', role: 'Author' }],
}

const secondAuthorUser: User = {
    id: 'charlie',
    uid: 'charlie',
    name: 'Charlie Author',
    roles: [{ model: 'Alerts', role: 'Author' }],
}

const viewerUser: User = {
    id: 'bob',
    uid: 'bob',
    name: 'Bob Viewer',
    roles: [{ model: 'Alerts', role: 'Post-Publish Reviewer' }],
}

const publisherUser: User = {
    id: 'pat',
    uid: 'pat',
    name: 'Pat Publisher',
    roles: [{ model: 'Alerts', role: 'Publisher' }],
}

describe('Collaboration Service', () => {
    let db: Db

    beforeAll(async () => {
        db = await getDb()
    })

    beforeEach(async () => {
        await db.collection('Models').insertOne({ ...alertsModel })
        await db.collection('Workflows').insertOne({ ...editPublishWorkflow })
        await db.collection('Alerts').insertOne({ ...mockAlertDocument })
    })

    afterEach(async () => {
        await Promise.all([
            db.collection('Models').deleteMany({}),
            db.collection('Workflows').deleteMany({}),
            db.collection('Alerts').deleteMany({}),
            db.collection('collaboration-presence').deleteMany({}),
            db.collection('collaboration-conflicts').deleteMany({}),
        ])
    })

    test('persists editors and excludes view-only users from presence', async () => {
        const [authorError, afterAuthor] = await updateDocumentPresence({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
            user: authorUser,
            isEditing: true,
        })

        expect(authorError).toBeNull()
        expect(afterAuthor).toHaveLength(1)
        expect(afterAuthor[0]).toMatchObject({
            uid: 'alice',
            name: 'Alice Author',
            canEdit: true,
            isEditing: true,
        })

        // View-only user has neither edit nor workflow transition privileges on Draft -> omitted from presence
        const [viewerError, afterViewer] = await updateDocumentPresence({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
            user: viewerUser,
            isEditing: true,
        })

        expect(viewerError).toBeNull()
        expect(afterViewer).toHaveLength(1)
        expect(afterViewer.find(c => c.uid === 'bob')).toBeUndefined()
    })

    test('persists Publishers only on states where they have workflow transitions, with isEditing clamped to false', async () => {
        await db
            .collection('Models')
            .updateOne(
                { name: 'Alerts' },
                { $set: { workflow: editReviewPublishWorkflow.name } }
            )
        await db.collection('Workflows').insertOne({ ...editReviewPublishWorkflow })

        // On Draft, Publisher has no edit or outgoing transition privileges -> omitted
        const [draftError, onDraft] = await updateDocumentPresence({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
            user: publisherUser,
            isEditing: true,
        })
        expect(draftError).toBeNull()
        expect(onDraft).toHaveLength(0)

        // Move document to Approved where Publisher can Publish / Reject -> persisted as viewing
        await db.collection('Alerts').updateOne(
            { title: 'Test Alert' },
            {
                $push: {
                    'x-meditor.states': {
                        source: 'Under Review',
                        target: 'Approved',
                        modifiedOn: '2026-12-14T12:05:00.000Z',
                        modifiedBy: 'reviewer',
                    },
                },
            }
        )

        const [approvedError, onApproved] = await updateDocumentPresence({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
            user: publisherUser,
            isEditing: true,
        })
        expect(approvedError).toBeNull()
        expect(onApproved).toHaveLength(1)
        expect(onApproved[0]).toMatchObject({
            uid: 'pat',
            name: 'Pat Publisher',
            canEdit: false,
            isEditing: false,
        })
    })

    test('rejects unauthenticated presence updates and returns remaining collaborators on removeDocumentPresence', async () => {
        const [unauthError, unauthData] = await updateDocumentPresence({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
            user: undefined,
            isEditing: false,
        })

        expect(unauthError).toBeTruthy()
        expect((unauthError as any).status).toBe(401)
        expect(unauthData).toBeNull()

        await updateDocumentPresence({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
            user: authorUser,
            isEditing: true,
        })
        await updateDocumentPresence({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
            user: secondAuthorUser,
            isEditing: false,
        })

        const [removeError, remaining] = await removeDocumentPresence({
            uid: 'alice',
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
        })

        expect(removeError).toBeNull()
        expect(remaining.map(c => c.uid)).toEqual(['charlie'])
    })
})
