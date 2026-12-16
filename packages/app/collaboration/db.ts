import { getDb } from '../lib/connections'
import { makeSafeObjectIDs } from '../lib/mongodb'
import { ObjectId, type Db } from 'mongodb'
import type {
    ActivityKey,
    ActivityLookupInput,
    CollaboratorPresence,
    CollaboratorPresenceInput,
    CollaboratorPresenceRecord,
    DocumentConflict,
    DocumentConflictInput,
    DocumentConflictRecord,
    DocumentKey,
    MarkRecipientNotifiedInput,
    ModelKey,
    PresenceKey,
    ResolveConflictInput,
    UserModelActivity,
    UserModelActivityRecord,
} from './types'

/**
 * Persistence layer for per-user write watermarks in `collaboration-activity`.
 *
 * External context & invariants:
 * - Updated on every document save, patch, or state transition—including clean writes with no
 *   collisions—so the digest worker's 5-minute trailing-edge inactivity debounce holds emails until
 *   an entire bulk script run finishes (and survives container restarts).
 * - Kept separate from `collaboration-presence` because API scripts write here (never to presence),
 *   records are scoped per model rather than per document, and the 30-day TTL outlives presence's 90s TTL.
 */
class ActivityDb {
    #COLLECTION = 'collaboration-activity'
    // Long enough to outlive any bulk migration while automatically pruning inactive watermarks.
    // Note: Changing this value after the TTL index exists in an environment will trigger
    // MongoDB's `IndexOptionsConflict` (code 85); use `collMod` or drop/recreate the index first.
    #TTL_SECONDS = 60 * 60 * 24 * 30 // 30 days
    #db: Db
    #initPromise?: Promise<void>

    /**
     * Connects to MongoDB and ensures indexes once per process.
     *
     * Caching the in-flight promise (rather than checking `#db` alone) ensures concurrent requests
     * during startup wait for index creation before querying. Clearing the cached promise on error
     * allows the next request to retry instead of replaying a rejected promise until restart.
     */
    async connect(connectDb: () => Promise<Db>) {
        if (!this.#initPromise) {
            this.#initPromise = (async () => {
                this.#db = await connectDb()

                await this.#ensureIndexes()
            })().catch(error => {
                this.#initPromise = undefined

                throw error
            })
        }

        await this.#initPromise
    }

    /**
     * Advances the user's write watermark for a model so pending digest notifications wait until
     * activity settles for 5 minutes across both the recipient and any conflict actors.
     */
    async recordWrite({ uid, modelName }: ActivityKey) {
        await this.#collection().updateOne(
            { modelName, uid },
            // Stored as a BSON Date (not ISO string) because the TTL index requires a BSON Date.
            { $set: { modelName, uid, lastWriteAt: new Date() } },
            { upsert: true }
        )
    }

    async getActivityForUsers({
        modelName,
        uids,
    }: ActivityLookupInput): Promise<UserModelActivity[]> {
        if (!uids.length) {
            return []
        }

        const result = await this.#collection()
            .find({ modelName, uid: { $in: uids } })
            .toArray()

        return makeSafeObjectIDs(result)
    }

    #collection() {
        return this.#db.collection<UserModelActivityRecord>(this.#COLLECTION)
    }

    async #ensureIndexes() {
        // Single `createIndexes` command is idempotent, auto-creates the collection if missing,
        // and avoids concurrent implicit-collection creation races on MongoDB 4.1.4.
        await this.#collection().createIndexes([
            // one watermark per user+model; `modelName` leads so `getActivityForUsers` hits an
            // exact-equality prefix before the `$in` lookup on `uid` (ESR rule)
            { key: { modelName: 1, uid: 1 }, unique: true },
            // background cleanup of stale watermarks after 30 days (TTL requires a single field)
            { key: { lastWriteAt: 1 }, expireAfterSeconds: this.#TTL_SECONDS },
        ])
    }
}

const activityDb = new ActivityDb()

export async function getActivityDb() {
    await activityDb.connect(getDb)

    return activityDb
}

/**
 * Persistence layer for detected concurrent-edit collisions in `collaboration-conflicts`.
 *
 * External context & invariants:
 * - Stored independently of mEditor's immutable document collections (never under `x-meditor`) so
 *   recording or resolving a conflict does not create extra document versions, clutter diffs,
 *   carry over on GET -> POST round-trips, or trigger downstream subscribers (CMR, Cumulus, UUI).
 * - Unlike `collaboration-presence`, conflict records do not expire via TTL; they remain persisted
 *   for editor warning banners, model-list indicators, digest delivery, and post-incident auditing.
 */
class ConflictsDb {
    #COLLECTION = 'collaboration-conflicts'
    #db: Db
    #initPromise?: Promise<void>

    async connect(connectDb: () => Promise<Db>) {
        if (!this.#initPromise) {
            this.#initPromise = (async () => {
                this.#db = await connectDb()

                await this.#ensureIndexes()
            })().catch(error => {
                this.#initPromise = undefined

                throw error
            })
        }

        await this.#initPromise
    }

    /**
     * Records a newly detected collision and seeds its notification recipients.
     *
     * Digest emails are scoped strictly to the actor and directly affected users (never broadcast
     * to all roles on a model). Deduplicating here keeps callers from accidentally double-notifying
     * when `affectedUids` overlaps with `actorUid` or repeats a user.
     */
    async recordConflict(conflict: DocumentConflictInput): Promise<DocumentConflict> {
        const uniqueRecipients = new Set<DocumentConflictInput['actorUid']>([
            conflict.actorUid,
            ...conflict.affectedUids,
        ])
        const record: DocumentConflictRecord = {
            ...conflict,
            createdAt: new Date(),
            notifiedAt: null,
            pendingRecipients: Array.from(uniqueRecipients),
            resolvedAt: null,
            resolvedBy: null,
        }
        const { insertedId } = await this.#collection().insertOne(record)

        return makeSafeObjectIDs({ ...record, _id: insertedId })
    }

    async getUnresolvedDocumentConflicts({
        modelName,
        documentTitle,
    }: DocumentKey): Promise<DocumentConflict[]> {
        const unresolvedConflicts = await this.#collection()
            .find({ modelName, documentTitle, resolvedAt: null })
            .sort({ createdAt: -1 })
            .toArray()

        return makeSafeObjectIDs(unresolvedConflicts)
    }

    async getUnresolvedModelConflicts({
        modelName,
    }: ModelKey): Promise<DocumentConflict[]> {
        const unresolvedConflicts = await this.#collection()
            .find({ modelName, resolvedAt: null })
            .sort({ createdAt: -1 })
            .toArray()

        return makeSafeObjectIDs(unresolvedConflicts)
    }

    async getConflictById(conflictId: string): Promise<DocumentConflict | null> {
        if (!ObjectId.isValid(conflictId)) {
            return null
        }

        const record = await this.#collection().findOne({
            _id: new ObjectId(conflictId),
        })

        return record ? makeSafeObjectIDs(record) : null
    }

    /**
     * Marks a conflict as reviewed so it no longer surfaces in editor banners or list badges,
     * returning the resolved record (or `null` if the ID is invalid or does not exist).
     *
     * Filtering on `resolvedAt: null` makes resolution idempotent: if two curators dismiss the
     * same banner concurrently, the fallback `findOne` returns the existing record with the
     * original resolver and timestamp intact.
     */
    async resolveConflict({
        conflictId,
        resolvedBy,
    }: ResolveConflictInput): Promise<DocumentConflict | null> {
        if (!ObjectId.isValid(conflictId)) {
            return null
        }

        const _id = new ObjectId(conflictId)
        const { value } = await this.#collection().findOneAndUpdate(
            { _id, resolvedAt: null },
            { $set: { resolvedAt: new Date(), resolvedBy } },
            { returnDocument: 'after' }
        )

        const resolved = value ?? (await this.#collection().findOne({ _id }))

        return resolved ? makeSafeObjectIDs(resolved) : null
    }

    /**
     * Returns all conflicts that still have at least one unnotified recipient.
     *
     * Sorted oldest-first so batched digest emails present a bulk run's collisions chronologically.
     */
    async getPendingNotificationConflicts(): Promise<DocumentConflict[]> {
        const results = await this.#collection()
            .find({ notifiedAt: null })
            .sort({ createdAt: 1 })
            .toArray()

        return makeSafeObjectIDs(results)
    }

    /**
     * Records that a digest email has been handled for one recipient across a batch of conflicts.
     *
     * Notification state is tracked per recipient (`pendingRecipients`) because the digest worker
     * debounces on write inactivity: one party may become idle and receive their digest while
     * another party is still actively editing. `notifiedAt` is stamped only once every recipient
     * has been pulled, removing the conflict from future sweep queries.
     */
    async markRecipientNotified({ conflictIds, uid }: MarkRecipientNotifiedInput) {
        if (!conflictIds.length) {
            return
        }

        const withObjectIds = conflictIds.map(id => {
            return new ObjectId(id)
        })

        await this.#collection().updateMany(
            { _id: { $in: withObjectIds } },
            { $pull: { pendingRecipients: uid } }
        )

        await this.#collection().updateMany(
            {
                _id: { $in: withObjectIds },
                pendingRecipients: { $size: 0 },
                notifiedAt: null,
            },
            { $set: { notifiedAt: new Date() } }
        )
    }

    #collection() {
        return this.#db.collection<DocumentConflictRecord>(this.#COLLECTION)
    }

    async #ensureIndexes() {
        // Single `createIndexes` command is idempotent, auto-creates the collection if missing,
        // and avoids concurrent implicit-collection creation races on MongoDB 4.1.4.
        await this.#collection().createIndexes([
            // unresolved reads for model list & document editor, newest-first
            { key: { modelName: 1, resolvedAt: 1, createdAt: -1 } },
            // digest sweep for `notifiedAt: null`, oldest-first
            { key: { notifiedAt: 1, createdAt: 1 } },
        ])
    }
}

const conflictsDb = new ConflictsDb()

export async function getConflictsDb() {
    await conflictsDb.connect(getDb)

    return conflictsDb
}
/**
 * Persistence layer for live browser editing/viewing sessions in `collaboration-presence`.
 *
 * External context & invariants:
 * - Only authenticated browser sessions belong here. Automated API clients never write to this
 *   collection so transient script runs do not appear as live UI avatars.
 * - Freshness is enforced in two layers: every read applies a query-time cutoff so stale sessions
 *   disappear immediately (MongoDB's background TTL monitor only sweeps roughly every 60s), while
 *   the TTL index cleans up orphaned records left behind by an abrupt container restart.
 */
class PresenceDb {
    #COLLECTION = 'collaboration-presence'
    // SSE streams emit keep-alives every ~25s to stay under conventional 60s idle timeout and refresh
    // `updatedAt` on each tick. A 90s window tolerates missed ticks while still expiring orphaned
    // sessions promptly if the process restarts.
    // Note: Changing this value after the TTL index exists in an environment will trigger
    // MongoDB's `IndexOptionsConflict` (code 85); use `collMod` or drop/recreate the index first.
    #TTL_SECONDS = 90
    #db: Db
    #initPromise?: Promise<void>

    /**
     * Connects to MongoDB and ensures indexes once per process.
     *
     * Caching the in-flight promise (rather than checking `#db` alone) ensures concurrent requests
     * during startup wait for index creation before querying. Clearing the cached promise on error
     * allows the next request to retry instead of replaying a rejected promise until restart.
     */
    async connect(connectDb: () => Promise<Db>) {
        if (!this.#initPromise) {
            this.#initPromise = (async () => {
                this.#db = await connectDb()

                await this.#ensureIndexes()
            })().catch(error => {
                this.#initPromise = undefined

                throw error
            })
        }

        await this.#initPromise
    }

    async upsertPresence(presence: CollaboratorPresenceInput) {
        await this.#collection().updateOne(
            {
                uid: presence.uid,
                modelName: presence.modelName,
                documentTitle: presence.documentTitle,
            },
            {
                // Stored as a BSON Date (not ISO string) because both the TTL index and
                // `$gte` freshness queries require BSON Date comparisons.
                $set: { ...presence, updatedAt: new Date() },
            },
            {
                upsert: true,
            }
        )
    }

    async getDocumentPresence({
        modelName,
        documentTitle,
    }: DocumentKey): Promise<CollaboratorPresence[]> {
        const records = await this.#collection()
            .find({
                modelName,
                documentTitle,
                updatedAt: { $gte: this.#freshCutoff() },
            })
            .toArray()

        return makeSafeObjectIDs(records)
    }

    async getModelPresence({ modelName }: ModelKey): Promise<CollaboratorPresence[]> {
        const records = await this.#collection()
            .find({
                modelName,
                updatedAt: { $gte: this.#freshCutoff() },
            })
            .toArray()

        return makeSafeObjectIDs(records)
    }

    /**
     * Refreshes `updatedAt` for an active session on each SSE keep-alive tick.
     *
     * Intentionally omits `{ upsert: true }`: if a keep-alive tick races with disconnect cleanup
     * after a user closes their last tab, this must no-op rather than insert a partial record
     * missing identity and permission fields.
     */
    async touchPresence({ uid, modelName, documentTitle }: PresenceKey) {
        await this.#collection().updateOne(
            { uid, modelName, documentTitle },
            { $set: { updatedAt: new Date() } }
        )
    }

    async removePresence({ uid, modelName, documentTitle }: PresenceKey) {
        await this.#collection().deleteOne({ uid, modelName, documentTitle })
    }

    #collection() {
        return this.#db.collection<CollaboratorPresenceRecord>(this.#COLLECTION)
    }

    #freshCutoff() {
        return new Date(Date.now() - this.#TTL_SECONDS * 1_000)
    }

    async #ensureIndexes() {
        // Single `createIndexes` command is idempotent, auto-creates the collection if missing,
        // and avoids concurrent implicit-collection creation races on MongoDB 4.1.4.
        await this.#collection().createIndexes([
            // one session per user+document; backs upsert, touch, and remove writes
            {
                key: { uid: 1, modelName: 1, documentTitle: 1 },
                unique: true,
            },
            // fresh-session reads by model and document (separate from above due to left-prefix rule)
            {
                key: { modelName: 1, updatedAt: 1 },
            },
            // background cleanup based on TTL and updatedAt (MongoDB requires TTL on a single field)
            {
                key: { updatedAt: 1 },
                expireAfterSeconds: this.#TTL_SECONDS,
            },
        ])
    }
}

const presenceDb = new PresenceDb()

export async function getPresenceDb() {
    await presenceDb.connect(getDb)

    return presenceDb
}
