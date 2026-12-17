import { hasSameDocumentContent, normalizeDocumentContent } from '../content'

describe('Collaboration Document Content Comparison', () => {
    test('treats documents with identical content but different key order and system metadata as equal', () => {
        const serverDoc = {
            _id: '507f1f77bcf86cd799439011',
            title: 'MERRA',
            tags: ['mission', 'reanalysis'],
            nested: { a: 1, b: 'two' },
            'x-meditor': {
                model: 'Glossary',
                modifiedOn: '2026-12-17T10:00:00.000Z',
                modifiedBy: 'alice',
                state: 'Draft',
            },
        }

        const editorDoc = {
            banTransitions: false,
            nested: { b: 'two', a: 1 },
            tags: ['mission', 'reanalysis'],
            title: 'MERRA',
            'x-meditor': {
                model: 'Glossary',
                modifiedOn: '2026-12-17T10:05:00.000Z',
                modifiedBy: 'bob',
                state: 'Draft',
            },
        }

        expect(hasSameDocumentContent(serverDoc, editorDoc)).toBe(true)
    })

    test('treats omitted fields and undefined form fields as equal', () => {
        const serverDoc = {
            title: 'MERRA',
            nested: { a: 1 },
        }
        const editorDoc = {
            title: 'MERRA',
            notes: undefined,
            nested: { a: 1, extra: undefined },
        }

        expect(hasSameDocumentContent(serverDoc, editorDoc)).toBe(true)
        expect(normalizeDocumentContent(editorDoc)).toEqual({
            title: 'MERRA',
            nested: { a: 1 },
        })
    })

    test('detects value changes, added/removed fields, and array reordering', () => {
        const base = {
            title: 'MERRA',
            body: '<p>Original</p>',
            tags: ['a', 'b'],
        }

        expect(
            hasSameDocumentContent(base, { ...base, body: '<p>Updated</p>' })
        ).toBe(false)
        expect(hasSameDocumentContent(base, { ...base, tags: ['b', 'a'] })).toBe(
            false
        )
        expect(hasSameDocumentContent(base, { ...base, notes: 'new field' })).toBe(
            false
        )
    })

    test('returns false when either document is null or undefined', () => {
        expect(hasSameDocumentContent(null, { title: 'MERRA' })).toBe(false)
        expect(hasSameDocumentContent({ title: 'MERRA' }, undefined)).toBe(false)
        expect(hasSameDocumentContent(null, null)).toBe(false)
    })
})
