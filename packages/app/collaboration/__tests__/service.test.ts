import type { Db } from 'mongodb'
import type { User } from '../../declarations'
import { getDb } from '../../lib/connections'
import alertsModel from '../../models/__tests__/__fixtures__/models/alerts.json'
import editPublishWorkflow from '../../workflows/__tests__/__fixtures__/edit-publish.json'
import { getConflictsDb } from '../db'
import {
    getUnresolvedDocumentConflicts,
    removeDocumentPresence,
    resolveDocumentConflict,
    updateDocumentPresence,
} from '../service'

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

const viewerUser: User = {
    id: 'bob',
    uid: 'bob',
    name: 'Bob Viewer',
    roles: [{ model: 'Alerts', role: 'Post-Publish Reviewer' }],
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

    test('derives identity and canEdit on the server, persists view-only users, and clamps isEditing when user cannot edit', async () => {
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

        // View-only user sends isEditing: true; server must persist them as a viewer with isEditing clamped to false
        const [viewerError, afterViewer] = await updateDocumentPresence({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
            user: viewerUser,
            isEditing: true,
        })

        expect(viewerError).toBeNull()
        expect(afterViewer).toHaveLength(2)

        const bob = afterViewer.find(c => c.uid === 'bob')
        expect(bob).toMatchObject({
            uid: 'bob',
            name: 'Bob Viewer',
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
            user: viewerUser,
            isEditing: false,
        })

        const [removeError, remaining] = await removeDocumentPresence({
            uid: 'alice',
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
        })

        expect(removeError).toBeNull()
        expect(remaining.map(c => c.uid)).toEqual(['bob'])
    })

    test('reads unresolved conflicts and requires authentication to resolve them', async () => {
        const conflictsDb = await getConflictsDb()
        const conflict = await conflictsDb.recordConflict({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
            documentModifiedOn: '2026-12-14T12:01:00.000Z',
            trigger: 'stale_base',
            actorUid: 'alice',
            affectedUids: ['bob'],
        })

        const [unauthError] = await resolveDocumentConflict({
            conflictId: conflict._id,
            user: undefined,
        })
        expect(unauthError).toBeTruthy()
        expect((unauthError as any).status).toBe(401)

        // Read-only / revoked users (no write or workflow roles on the model) receive 403
        const [forbiddenError] = await resolveDocumentConflict({
            conflictId: conflict._id,
            user: viewerUser,
        })
        expect(forbiddenError).toBeTruthy()
        expect((forbiddenError as any).status).toBe(403)

        const [beforeError, beforeResolve] = await getUnresolvedDocumentConflicts({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
        })
        expect(beforeError).toBeNull()
        expect(beforeResolve).toHaveLength(1)

        const [resolveError, resolvedConflict] = await resolveDocumentConflict({
            conflictId: conflict._id,
            user: authorUser,
        })
        expect(resolveError).toBeNull()
        expect(resolvedConflict).toMatchObject({
            _id: conflict._id,
            resolvedBy: 'alice',
        })
        expect(resolvedConflict.resolvedAt).toBeTruthy()

        const [missingError, missingConflict] = await resolveDocumentConflict({
            conflictId: 'not-a-valid-id',
            user: authorUser,
        })
        expect(missingError).toBeTruthy()
        expect((missingError as any).status).toBe(404)
        expect(missingConflict).toBeNull()

        const [afterError, afterResolve] = await getUnresolvedDocumentConflicts({
            modelName: 'Alerts',
            documentTitle: 'Test Alert',
        })
        expect(afterError).toBeNull()
        expect(afterResolve).toHaveLength(0)
    })
})
