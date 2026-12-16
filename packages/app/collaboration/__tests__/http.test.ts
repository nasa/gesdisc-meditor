import {
    fetchModelCollaborationSummary,
    getCollaborationPresenceUrl,
    getCollaborationStreamUrl,
    getModelCollaborationUrl,
    getResolveConflictUrl,
    postDocumentPresence,
    resolveConflictById,
    schedulePresenceLeaveBeacon,
} from '../http'

describe('collaboration/http', () => {
    const originalFetch = globalThis.fetch
    const originalFetchLater = (globalThis as any).fetchLater

    afterEach(() => {
        globalThis.fetch = originalFetch
        if (originalFetchLater === undefined) {
            delete (globalThis as any).fetchLater
        } else {
            ;(globalThis as any).fetchLater = originalFetchLater
        }
        jest.restoreAllMocks()
    })

    test('builds basePath-aware encoded collaboration endpoint URLs', () => {
        expect(
            getCollaborationStreamUrl({
                modelName: 'News',
                documentTitle: 'Hello World/2026',
            })
        ).toBe(
            '/meditor/api/collaboration/models/News/documents/Hello%20World%2F2026/stream'
        )

        expect(
            getCollaborationPresenceUrl({
                modelName: 'News',
                documentTitle: 'Hello World',
            })
        ).toBe(
            '/meditor/api/collaboration/models/News/documents/Hello%20World/presence'
        )

        expect(getResolveConflictUrl('abc123')).toBe(
            '/meditor/api/collaboration/conflicts/abc123/resolve'
        )

        expect(getModelCollaborationUrl('Collection Metadata')).toBe(
            '/meditor/api/collaboration/models/Collection%20Metadata'
        )
    })

    test('postDocumentPresence sends JSON body and returns parsed collaborator array', async () => {
        const mockCollaborators = [
            {
                uid: 'alice',
                name: 'Alice Author',
                modelName: 'News',
                documentTitle: 'Doc A',
                canEdit: true,
                isEditing: true,
                updatedAt: '2026-12-16T12:00:00.000Z',
            },
        ]

        globalThis.fetch = jest.fn().mockResolvedValue({
            ok: true,
            json: async () => mockCollaborators,
        }) as any

        const [error, collaborators] = await postDocumentPresence({
            modelName: 'News',
            documentTitle: 'Doc A',
            isEditing: true,
        })

        expect(error).toBeNull()
        expect(collaborators).toEqual(mockCollaborators)
        expect(globalThis.fetch).toHaveBeenCalledWith(
            '/meditor/api/collaboration/models/News/documents/Doc%20A/presence',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isEditing: true }),
            }
        )
    })

    test('resolveConflictById returns error tuple when server responds with non-2xx', async () => {
        globalThis.fetch = jest.fn().mockResolvedValue({
            ok: false,
            json: async () => ({ status: 404, error: 'Conflict not found' }),
        }) as any

        const [error, resolved] = await resolveConflictById('missing-id')

        expect(resolved).toBeNull()
        expect(error && 'status' in error ? error.status : undefined).toBe(404)
        expect(error?.message).toBe('Conflict not found')
    })

    test('schedulePresenceLeaveBeacon uses fetchLater with AbortSignal and absorbs quota errors', () => {
        const fetchLaterSpy = jest.fn().mockImplementation(() => {
            throw new DOMException('Quota exceeded', 'QuotaExceededError')
        })
        ;(globalThis as any).fetchLater = fetchLaterSpy

        const controller = new AbortController()

        expect(() =>
            schedulePresenceLeaveBeacon({
                modelName: 'News',
                documentTitle: 'Doc A',
                signal: controller.signal,
            })
        ).not.toThrow()

        expect(fetchLaterSpy).toHaveBeenCalledWith(
            '/meditor/api/collaboration/models/News/documents/Doc%20A/presence',
            {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ isEditing: false }),
                signal: controller.signal,
            }
        )
    })

    test('fetchModelCollaborationSummary returns presence and conflicts for a model', async () => {
        const mockSummary = {
            presence: [
                {
                    uid: 'alice',
                    name: 'Alice Author',
                    modelName: 'News',
                    documentTitle: 'Doc A',
                    canEdit: true,
                    isEditing: true,
                    updatedAt: '2026-12-16T12:00:00.000Z',
                },
            ],
            conflicts: [],
        }

        globalThis.fetch = jest.fn().mockResolvedValue({
            ok: true,
            json: async () => mockSummary,
        }) as any

        const [error, summary] = await fetchModelCollaborationSummary('News')

        expect(error).toBeNull()
        expect(summary).toEqual(mockSummary)
        expect(globalThis.fetch).toHaveBeenCalledWith(
            '/meditor/api/collaboration/models/News'
        )
    })
})
