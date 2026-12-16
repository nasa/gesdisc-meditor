/**
 * Formats a user's contact record as an RFC 5322 address string
 * (for example, `'"John Snow" <johnsnow@mock.nasa.gov>'`), or `""` when no
 * email address is present.
 *
 * Lives in a dependency-free module so `instrumentation.ts` / `collaboration/digest.ts`
 * can reuse it without pulling `workflows/service` -> `models/service` -> `jsonpath`
 * into Next.js's webpack instrumentation bundle.
 */
export function formatUserForEmail(user: {
    emailAddress?: string
    firstName?: string
    lastName?: string
}): string {
    return user.emailAddress
        ? `"${user.firstName || ''} ${user.lastName || ''}" <${user.emailAddress}>`
        : ''
}
