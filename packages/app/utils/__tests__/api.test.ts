import { parseResponse, safeDecodeURIComponent } from '../api'

describe('parseResponse', () => {
    const responseMock = {
        headers: null,
        async json() {
            return { foo: 'bar' }
        },
        async text() {
            return 'foo is bar'
        },
    } as unknown as Response

    beforeAll(() => {
        // @ts-ignore
        responseMock.headers = new Map()
    })

    test('reads Content-Type header to determine parse type', async () => {
        responseMock.headers.set('content-type', 'text/plain; charset=utf-8')
        const resultText = await parseResponse(responseMock)
        expect(resultText).toEqual(await responseMock.text())

        responseMock.headers.set('content-type', 'application/json; charset=utf-8')
        const resultJSON = await parseResponse(responseMock)
        expect(resultJSON).toEqual(await responseMock.json())
    })

    test('defaults to text()', async () => {
        responseMock.headers.set(
            'content-type',
            'multipart/form-data; boundary=ExampleBoundaryString'
        )
        const resultText = await parseResponse(responseMock)
        expect(resultText).toEqual(await responseMock.text())
    })
})

describe('safeDecodeURIComponent', () => {
    test('decodes valid percent-encoded segments once (including already-decoded slashes)', () => {
        expect(safeDecodeURIComponent('Collection%20Metadata')).toBe(
            'Collection Metadata'
        )
        expect(safeDecodeURIComponent('Foo%2FBar')).toBe('Foo/Bar')
        expect(safeDecodeURIComponent('Already Decoded')).toBe('Already Decoded')
    })

    test('preserves strings containing literal percent signs instead of throwing URIError', () => {
        expect(safeDecodeURIComponent('100% Cloud Cover')).toBe('100% Cloud Cover')
        expect(safeDecodeURIComponent('50%')).toBe('50%')
    })

    test('decodes at most once without looping on double-encoded values', () => {
        expect(safeDecodeURIComponent('Foo%252FBar')).toBe('Foo%2FBar')
    })
})
