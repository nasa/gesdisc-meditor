import type { NextApiRequest } from 'next'
import { safeDecodeURIComponent } from 'utils/api'
import type { DocumentKey, ModelKey } from './types'

/**
 * Extracts and URI-decodes the `modelName` route parameter from Next.js API requests.
 * Model names frequently contain spaces (e.g., `Collection%20Metadata`), so decoding once at
 * the HTTP boundary keeps downstream DB/hub keys consistent.
 */
export function decodeModelKey(query: NextApiRequest['query']): ModelKey {
    return {
        modelName: safeDecodeURIComponent(query.modelName.toString()),
    }
}

/**
 * Extracts and URI-decodes the `(modelName, documentTitle)` route parameters from Next.js API
 * requests. Titles frequently contain spaces, encoded slashes (`%2F`), or literal `%` characters,
 * so decoding once at the HTTP boundary keeps downstream DB/hub keys consistent without throwing
 * `URIError`.
 */
export function decodeDocumentKey(query: NextApiRequest['query']): DocumentKey {
    return {
        ...decodeModelKey(query),
        documentTitle: safeDecodeURIComponent(query.documentTitle.toString()),
    }
}
