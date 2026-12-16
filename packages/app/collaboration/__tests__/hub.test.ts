import { createCollaborationHub, formatSseEvent, getCollaborationHub } from '../hub'
import type { CollaborationEvent } from '../types'

describe('Collaboration SSE Hub', () => {
    test('routes events only to subscribers of the matching (modelName, documentTitle) and stops after unsubscribe', () => {
        const hub = createCollaborationHub()
        const docAEvents: CollaborationEvent[] = []
        const docBEvents: CollaborationEvent[] = []
        // Delimiter-collision guard: ("A_B", "C") must never collide with ("A", "B_C")
        const collisionEvents: CollaborationEvent[] = []

        const unsubscribeA = hub.subscribe({
            modelName: 'A_B',
            documentTitle: 'C',
            listener: event => docAEvents.push(event),
        })
        hub.subscribe({
            modelName: 'A',
            documentTitle: 'B_C',
            listener: event => collisionEvents.push(event),
        })
        hub.subscribe({
            modelName: 'News',
            documentTitle: 'Other Doc',
            listener: event => docBEvents.push(event),
        })

        const saveEvent: CollaborationEvent = {
            type: 'documentSaved',
            data: {
                actorUid: 'alice',
                modifiedOn: '2026-12-14T15:00:00.000Z',
                modelName: 'A_B',
                documentTitle: 'C',
            },
        }

        hub.publish({
            modelName: 'A_B',
            documentTitle: 'C',
            event: saveEvent,
        })

        expect(docAEvents).toEqual([saveEvent])
        expect(collisionEvents).toEqual([])
        expect(docBEvents).toEqual([])

        // After unsubscribing, further publishes should not be delivered
        unsubscribeA()

        hub.publish({
            modelName: 'A_B',
            documentTitle: 'C',
            event: saveEvent,
        })

        expect(docAEvents).toHaveLength(1)
    })

    test('tracks multi-tab connections per (uid, modelName, documentTitle) and reports 0 only when the last tab closes', () => {
        const hub = createCollaborationHub()

        expect(
            hub.registerConnection({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
                connectionId: 'tab-1',
            })
        ).toBe(1)

        expect(
            hub.registerConnection({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
                connectionId: 'tab-2',
            })
        ).toBe(2)

        // Same user on another document is tracked independently
        expect(
            hub.registerConnection({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc B',
                connectionId: 'tab-3',
            })
        ).toBe(1)

        // Closing first tab on Doc A still leaves tab-2 open
        expect(
            hub.unregisterConnection({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
                connectionId: 'tab-1',
            })
        ).toEqual({ remainingConnections: 1 })

        // Closing second tab on Doc A drops remaining connections to 0
        expect(
            hub.unregisterConnection({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
                connectionId: 'tab-2',
            })
        ).toEqual({ remainingConnections: 0 })

        // Unregistering an unknown/already-closed connection stays safely at 0
        expect(
            hub.unregisterConnection({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc A',
                connectionId: 'tab-2',
            })
        ).toEqual({ remainingConnections: 0 })

        // Doc B tab is still tracked independently
        expect(
            hub.unregisterConnection({
                uid: 'alice',
                modelName: 'News',
                documentTitle: 'Doc B',
                connectionId: 'tab-3',
            })
        ).toEqual({ remainingConnections: 0 })
    })

    test('formats valid SSE frames and anchors the singleton hub on globalThis', () => {
        const frame = formatSseEvent({
            type: 'stateChanged',
            data: {
                actorUid: 'bob',
                state: 'Published',
                modifiedOn: '2026-12-14T15:05:00.000Z',
                modelName: 'News',
                documentTitle: 'Doc A',
            },
        })

        expect(frame).toBe(
            'event: stateChanged\n' +
                'data: {"actorUid":"bob","state":"Published","modifiedOn":"2026-12-14T15:05:00.000Z","modelName":"News","documentTitle":"Doc A"}\n\n'
        )

        const first = getCollaborationHub()
        const second = getCollaborationHub()
        expect(first).toBe(second)

        const resolvedFrame = formatSseEvent({
            type: 'conflictResolved',
            data: { conflictId: 'conflict-1', resolvedBy: 'alice' },
        })
        expect(resolvedFrame).toBe(
            'event: conflictResolved\n' +
                'data: {"conflictId":"conflict-1","resolvedBy":"alice"}\n\n'
        )
    })
})
