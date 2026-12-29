import isEqual from 'lodash.isequal'

const SYSTEM_METADATA_KEYS = new Set(['_id', 'x-meditor', 'banTransitions'])

/**
 * Strips mEditor system metadata and normalizes JSON-serializable values so two
 * document payloads can be compared for real content changes regardless of key
 * insertion order, MongoDB ObjectIds, or transient `undefined` form fields.
 */
export function normalizeDocumentContent(
    document: Record<string, unknown> | null | undefined
): Record<string, unknown> {
    if (!document || typeof document !== 'object') {
        return {}
    }

    const stripped: Record<string, unknown> = {}

    for (const [key, value] of Object.entries(document)) {
        if (!SYSTEM_METADATA_KEYS.has(key)) {
            stripped[key] = value
        }
    }

    // Round-trip through JSON to drop nested `undefined` keys (common in React
    // form state) and normalize non-plain values before structural comparison.
    return JSON.parse(JSON.stringify(stripped))
}

/**
 * Returns true when two document payloads have identical editable content,
 * ignoring system metadata (`_id`, `x-meditor`, `banTransitions`), object key
 * ordering, and omitted vs. `undefined` fields.
 *
 * Returns false if either side is missing so a failed or absent lookup can
 * never falsely suppress a real conflict check.
 */
export function hasSameDocumentContent(
    left: Record<string, unknown> | null | undefined,
    right: Record<string, unknown> | null | undefined
): boolean {
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') {
        return false
    }

    return isEqual(normalizeDocumentContent(left), normalizeDocumentContent(right))
}
