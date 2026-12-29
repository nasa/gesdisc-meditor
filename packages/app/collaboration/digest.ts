import { getUsersDb } from '../auth/db'
import { formatUserForEmail } from '../email-notifications/format'
import type { EmailMessage } from '../email-notifications/types'
import log from '../lib/log'
import { publishMessageToQueueChannel } from '../lib/nats'
import { onlyTruthy, onlyUnique } from '../utils/array'
import { getActivityDb, getConflictsDb } from './db'
import type { ConflictTrigger, DocumentConflict, PendingDigestGroup } from './types'

const DOUBLE_ENCODED_SLASH = encodeURIComponent(encodeURIComponent('/'))

const TRIGGER_DESCRIPTIONS: Record<ConflictTrigger, string> = {
    stale_base: 'saved over an older version',
    rapid_succession: 'saved right after another update',
    active_editor: 'saved while another user had unsaved edits',
    racing_state_change: 'changed state right after another update',
}

type DigestWorkerState = {
    timer: ReturnType<typeof setInterval>
    isRunning: boolean
}

/**
 * Parses a positive duration in seconds from an environment variable string.
 *
 * Rejecting `<= 0` and non-finite values (including `""`, `"NaN"`, `"0"`, or
 * negative numbers) prevents misconfigured env vars from turning `setInterval`
 * into a tight MongoDB spin-loop or disabling digest debouncing.
 */
function parsePositiveSeconds(
    rawValue: string | undefined,
    fallbackSeconds: number
): number {
    const seconds = Number(rawValue)

    if (Number.isFinite(seconds) && seconds > 0) {
        return seconds
    }

    return fallbackSeconds
}

/**
 * Read at call time rather than module load so tests (and runtime config
 * overrides) can adjust debounce/interval/channel settings without reloading
 * the module.
 */
function getDigestDebounceMs(): number {
    return (
        parsePositiveSeconds(process.env.COLLABORATION_DIGEST_DEBOUNCE_SECONDS, 300) *
        1000
    )
}

function getDigestIntervalMs(): number {
    return (
        parsePositiveSeconds(process.env.COLLABORATION_DIGEST_INTERVAL_SECONDS, 60) *
        1000
    )
}

function getDigestMaxWaitMs(): number {
    return (
        parsePositiveSeconds(
            process.env.COLLABORATION_DIGEST_MAX_WAIT_SECONDS,
            24 * 60 * 60
        ) * 1000
    )
}

function getNotificationsChannel(): string {
    return process.env.MEDITOR_NATS_NOTIFICATIONS_CHANNEL || 'meditor-notifications'
}

/**
 * Explicitly matches `"true"` (case-insensitive) instead of truthiness so that
 * `DISABLE_EMAIL_NOTIFICATIONS="false"` does not silence digest emails.
 */
function isEmailNotificationsDisabled(): boolean {
    return process.env.DISABLE_EMAIL_NOTIFICATIONS?.toLowerCase() === 'true'
}

/**
 * Builds a mEditor URL suitable for email bodies and links.
 *
 * Matches `email-notifications/service.ts`: literal `/` inside a model name or
 * document title is pre-encoded to `DOUBLE_ENCODED_SLASH` before `encodeURIComponent`
 * so email clients and Next.js routing preserve the original title.
 */
function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

function formatUtcTimestamp(iso: string): string {
    const parsedMs = Date.parse(iso)
    if (Number.isNaN(parsedMs)) {
        return iso
    }

    return `${new Date(parsedMs).toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

function buildMeditorUrl(
    pathSegments: string[] = [],
    queryParams?: Record<string, string>
): string {
    const baseUrl = `${process.env.APP_URL || 'http://localhost'}/meditor`
    const encodedPath = pathSegments
        .map(segment => segment.replace(/\//g, DOUBLE_ENCODED_SLASH))
        .map(segment => encodeURIComponent(segment))
        .join('/')
    const url = encodedPath ? `${baseUrl}/${encodedPath}` : baseUrl

    if (!queryParams) {
        return url
    }

    const search = new URLSearchParams(queryParams).toString()
    return search ? `${url}?${search}` : url
}

/**
 * Groups pending conflicts by `(recipientUid, modelName)` so each recipient's
 * digest is scheduled independently.
 *
 * Separating recipients lets one user's digest send as soon as their activity
 * (and the conflict actors' activity) settles, without waiting on another
 * recipient who may still be editing.
 */
function groupPendingByRecipientAndModel(
    conflicts: DocumentConflict[]
): PendingDigestGroup[] {
    const groups = new Map<string, PendingDigestGroup>()

    for (const conflict of conflicts) {
        for (const pendingRecipient of conflict.pendingRecipients) {
            const key = JSON.stringify([pendingRecipient, conflict.modelName])

            if (!groups.has(key)) {
                groups.set(key, {
                    recipientUid: pendingRecipient,
                    modelName: conflict.modelName,
                    conflicts: [],
                })
            }
            groups.get(key)?.conflicts.push(conflict)
        }
    }

    return Array.from(groups.values())
}

/**
 * Decides whether a `(recipientUid, modelName)` digest group is ready to send.
 *
 * Invariants enforced here:
 * - An empty group or invalid `now` / `debounceMs` / `maxWaitMs` is never ready.
 * - Max-wait ceiling: once the oldest pending conflict in the group reaches
 *   `maxWaitMs`, send regardless of ongoing activity so day-long bulk scripts
 *   or continuous writers cannot starve notifications indefinitely.
 * - Minimum debounce floor: otherwise, every conflict's `createdAt` must be at
 *   least `debounceMs` old, guaranteeing a minimum batching window even if
 *   `collaboration-activity` is missing or failed to update transiently.
 * - Both `recipientUid` and every `actorUid` in the group must have no model
 *   write newer than `now - debounceMs`, so quiet affected curators are not
 *   emailed repeatedly while another user's bulk run is still writing.
 * - Users with no row in `collaboration-activity` (for example, a curator with
 *   an unsaved tab who never wrote, or a record aged out by the 30-day TTL)
 *   are treated as inactive.
 * - Unparseable timestamps (`NaN`) are ignored rather than permanently
 *   deadlocking delivery for that group.
 */
async function isGroupReadyToNotify({
    recipientUid,
    modelName,
    conflicts,
    now,
    debounceMs,
    maxWaitMs,
}: PendingDigestGroup & {
    now: Date
    debounceMs: number
    maxWaitMs: number
}): Promise<boolean> {
    const nowMs = now.getTime()

    if (
        !conflicts.length ||
        !Number.isFinite(nowMs) ||
        !Number.isFinite(debounceMs) ||
        debounceMs <= 0 ||
        !Number.isFinite(maxWaitMs) ||
        maxWaitMs <= 0
    ) {
        return false
    }

    const createdAtTimestamps = conflicts
        .map(conflict => Date.parse(conflict.createdAt))
        .filter(Number.isFinite)

    if (createdAtTimestamps.some(createdAtMs => nowMs - createdAtMs >= maxWaitMs)) {
        return true
    }

    const allConflictsSettled = createdAtTimestamps.every(
        createdAtMs => nowMs - createdAtMs >= debounceMs
    )

    if (!allConflictsSettled) {
        return false
    }

    const actorUids = conflicts.map(conflict => conflict.actorUid)
    const dedupedWaitList = [recipientUid, ...actorUids]
        .filter(onlyTruthy)
        .filter(onlyUnique)

    const activityDb = await getActivityDb()
    const activities = await activityDb.getActivityForUsers({
        modelName,
        uids: dedupedWaitList,
    })

    return activities.every(activity => {
        const lastWriteAtMs = Date.parse(activity.lastWriteAt)
        return !Number.isFinite(lastWriteAtMs) || nowMs - lastWriteAtMs >= debounceMs
    })
}

/**
 * Builds one consolidated `EmailMessage` for `packages/notifier`.
 *
 * `packages/notifier` sends `body` as the plain-text part and `htmlBody` (falling
 * back to `body` for legacy messages) as the HTML part before appending the
 * mandatory `link` footer. Providing both gives plain-text clients readable
 * lines and HTML/SES clients a semantic bulleted list with clickable links
 * directly to each affected document.
 */
function buildDigestEmail({
    formattedRecipient,
    modelName,
    conflicts,
    now,
}: {
    formattedRecipient: string
    modelName: string
    conflicts: DocumentConflict[]
    now: Date
}): EmailMessage {
    const uniqueTitles = conflicts
        .map(conflict => conflict.documentTitle)
        .filter(onlyUnique)

    const intro = `mEditor detected possible concurrent edits on ${uniqueTitles.length} ${modelName} document(s) you recently worked on:`
    const closing =
        'Please review the latest version(s) in mEditor to ensure your changes were preserved.'

    const items = conflicts.map(conflict => ({
        title: conflict.documentTitle,
        actorUid: conflict.actorUid,
        triggerReason: TRIGGER_DESCRIPTIONS[conflict.trigger],
        timestamp: formatUtcTimestamp(conflict.documentModifiedOn),
        url: buildMeditorUrl([conflict.modelName, conflict.documentTitle], {
            compare: conflict.documentModifiedOn,
        }),
    }))

    const body = [
        intro,
        '',
        ...items.map(
            item =>
                `- ${item.title} (${item.actorUid} ${item.triggerReason} at ${item.timestamp}): ${item.url}`
        ),
        '',
        closing,
    ].join('\n')

    const htmlItems = items
        .map(
            item =>
                `<li><a href="${escapeHtml(item.url)}">${escapeHtml(
                    item.title
                )}</a> (${escapeHtml(item.actorUid)} ${escapeHtml(
                    item.triggerReason
                )} at ${escapeHtml(item.timestamp)})</li>`
        )
        .join('')

    const htmlBody = `<p>${escapeHtml(intro)}</p><ul>${htmlItems}</ul><p>${escapeHtml(
        closing
    )}</p>`

    return {
        to: [formattedRecipient],
        cc: [],
        subject: `Possible concurrent edits on ${modelName} (${uniqueTitles.length})`,
        body,
        htmlBody,
        link: {
            label: 'mEditor',
            url: buildMeditorUrl(),
        },
        createdOn: now.toISOString(),
    }
}

/**
 * Checks un-notified conflicts, publishes one grouped digest email per ready
 * `(recipientUid, modelName)` group, and marks delivered recipients as notified.
 *
 * Delivery ordering & failure handling:
 * - We call `markRecipientNotified` only *after* `publishEmail` succeeds
 *   (at-least-once delivery). If NATS publishing fails transiently for one
 *   recipient, their `pendingRecipients` entry stays intact for retry on the
 *   next interval without blocking other ready recipients. The deliberate
 *   trade-off is that if the process or MongoDB fails right after publish, the
 *   next run may send a duplicate digest—which we prefer over silently losing
 *   a collision alert.
 * - Un-emailable recipients and `DISABLE_EMAIL_NOTIFICATIONS=true` runs still
 *   clear `pendingRecipients` so local dev and service accounts do not log
 *   warnings on every interval indefinitely.
 * - Contact info is fetched in a single batch query across all ready recipients.
 */
export async function processPendingConflictDigests(
    options: {
        now?: Date
        debounceMs?: number
        maxWaitMs?: number
        publishEmail?: (channel: string, message: EmailMessage) => Promise<void>
    } = {}
): Promise<number> {
    const now = options.now ?? new Date()
    const debounceMs = options.debounceMs ?? getDigestDebounceMs()
    const maxWaitMs = options.maxWaitMs ?? getDigestMaxWaitMs()
    const publishEmail =
        options.publishEmail ??
        (async (channel: string, message: EmailMessage) => {
            await publishMessageToQueueChannel(channel, message)
        })
    const notificationsChannel = getNotificationsChannel()

    const conflictsDb = await getConflictsDb()
    const pendingConflicts = await conflictsDb.getPendingNotificationConflicts()

    if (!pendingConflicts.length) {
        return 0
    }

    const groups = groupPendingByRecipientAndModel(pendingConflicts)
    const readyGroups: PendingDigestGroup[] = []

    for (const group of groups) {
        const isReady = await isGroupReadyToNotify({
            ...group,
            now,
            debounceMs,
            maxWaitMs,
        })

        if (isReady) {
            readyGroups.push(group)
        }
    }

    if (!readyGroups.length) {
        return 0
    }

    const readyRecipientUids = readyGroups
        .map(group => group.recipientUid)
        .filter(onlyUnique)
    const usersDb = await getUsersDb()
    const contacts = await usersDb.getContactInformationForUsers(readyRecipientUids)
    const contactByUid = new Map(contacts.map(contact => [contact.uid, contact]))
    const emailsDisabled = isEmailNotificationsDisabled()

    let processedCount = 0

    for (const group of readyGroups) {
        const conflictIds = group.conflicts.map(conflict => conflict._id)

        try {
            const contact = contactByUid.get(group.recipientUid)
            const formattedRecipient = contact ? formatUserForEmail(contact) : ''

            if (!formattedRecipient) {
                log.warn(
                    `No email address found for collaboration digest recipient "${group.recipientUid}"; clearing pending digest entries`
                )
                await conflictsDb.markRecipientNotified({
                    conflictIds,
                    uid: group.recipientUid,
                })
                processedCount += 1
                continue
            }

            const emailMessage = buildDigestEmail({
                formattedRecipient,
                modelName: group.modelName,
                conflicts: group.conflicts,
                now,
            })

            if (emailsDisabled) {
                log.info(
                    `DISABLE_EMAIL_NOTIFICATIONS is true; skipping collaboration digest email to ${formattedRecipient} (${emailMessage.subject})`
                )
                log.debug(emailMessage)
            } else {
                await publishEmail(notificationsChannel, emailMessage)
            }

            await conflictsDb.markRecipientNotified({
                conflictIds,
                uid: group.recipientUid,
            })
            processedCount += 1
        } catch (error) {
            log.error(
                `Failed to process collaboration conflict digest for recipient "${group.recipientUid}" on model "${group.modelName}"`,
                error
            )
        }
    }

    return processedCount
}

/**
 * Starts the process-wide background interval that checks for settled conflict
 * digests (invoked once on Node.js startup from `instrumentation.ts`).
 *
 * Anchored on `globalThis` so `next dev` HMR reloads do not accumulate duplicate
 * timers, guarded with `isRunning` so slow MongoDB/NATS calls never cause
 * overlapping runs, and `unref()`'d so the timer does not prevent graceful exit.
 */
export function startConflictDigestWorker(): void {
    const globalRef = globalThis as typeof globalThis & {
        _collaborationDigestWorker?: DigestWorkerState
    }

    if (globalRef._collaborationDigestWorker) {
        return
    }

    const intervalMs = getDigestIntervalMs()

    const state: DigestWorkerState = {
        isRunning: false,
        timer: setInterval(async () => {
            if (state.isRunning) {
                return
            }

            state.isRunning = true

            try {
                await processPendingConflictDigests()
            } catch (error) {
                log.error('Collaboration conflict digest check failed', error)
            } finally {
                state.isRunning = false
            }
        }, intervalMs),
    }

    state.timer.unref?.()
    globalRef._collaborationDigestWorker = state

    process.once('SIGTERM', () => {
        clearInterval(state.timer)
        delete globalRef._collaborationDigestWorker
    })
}
