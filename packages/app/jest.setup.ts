process.env.LOG_LEVEL = 'off' // turn off log messages
// Isolate each parallel Jest worker in its own database inside the shared in-memory MongoDB
// instance so concurrent suites' `afterEach` collection wipes cannot collide.
process.env.DB_NAME = `mock-meditor-${process.env.JEST_WORKER_ID || '1'}`
process.env.MEDITOR_NATS_NOTIFICATIONS_CHANNEL = 'meditor-notifications-test'
process.env.APP_SECRET = 'test'

// Work around Jest's VM realm boundary on Node 22: Node's built-in `assert` checks
// `message instanceof Error` against the outer realm's `Error`, so `http-errors` instances
// constructed inside Jest get wrapped in `AssertionError` instead of being rethrown directly.
function mockRealmSafeAssert() {
    const actual = jest.requireActual('node:assert')
    const wrapped = Object.assign(function realmSafeAssert(
        value: unknown,
        message?: string | Error
    ) {
        if (!value && message instanceof Error) {
            throw message
        }
        return actual(value, message)
    },
    actual)

    return { __esModule: true, default: wrapped, ...wrapped }
}

jest.mock('assert', () => mockRealmSafeAssert())
jest.mock('node:assert', () => mockRealmSafeAssert())

export {}
