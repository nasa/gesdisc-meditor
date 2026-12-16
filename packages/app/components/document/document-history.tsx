import { useState } from 'react'
import Button from 'react-bootstrap/Button'
import Card from 'react-bootstrap/Card'
import OverlayTrigger from 'react-bootstrap/OverlayTrigger'
import Tooltip from 'react-bootstrap/Tooltip'
import { FaRegDotCircle, FaArrowRight } from 'react-icons/fa'
import { IoMdEye, IoMdEyeOff } from 'react-icons/io'
import type { ConflictTrigger, DocumentConflict } from '../../collaboration/types'
import type { LiveDocumentUpdate } from '../../collaboration/use-document-collaboration'
import { useLocalStorage } from '../../lib/use-localstorage.hook'
import styles from './document-history.module.css'
import DocumentStateBadge from './document-state-badge'

const TRIGGER_LABELS: Record<ConflictTrigger, string> = {
    stale_base: 'saved over an older version',
    rapid_succession: 'saved right after another update',
    active_editor: 'saved while another user was actively editing',
    racing_state_change: 'changed state right after another update',
}

const formatDate = date => {
    date = new Date(date)

    // Format the date to a more readable format
    const formattedDate = date.toLocaleString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    })
    return formattedDate
}

const PastState = ({ state, highlight = false }) => (
    <div className={`${styles.pastState} ${highlight ? styles.latestPastState : ''}`}>
        <div>
            <FaRegDotCircle className={styles.dotCircleIcon} />
            <div>
                <div className={styles.stateTransition}>
                    {state.source} <FaArrowRight className={styles.arrowRightIcon} />{' '}
                    {state.target}
                </div>
                <div className={styles.stateModifier}>
                    <em>
                        {state.modifiedBy} on{' '}
                        <time dateTime={state.modifiedOn} suppressHydrationWarning>
                            {formatDate(state.modifiedOn)}
                        </time>
                    </em>
                </div>
            </div>
        </div>
    </div>
)

type DocumentHistoryProps = {
    history?: any[] | null
    loadedVersion?: string
    liveUpdate?: LiveDocumentUpdate | null
    unresolvedConflicts?: DocumentConflict[]
    onVersionChange: (modifiedOn: string) => void
    onJSONDiffChange: () => void
    onResolveConflict?: (conflictId: string) => Promise<void>
    showJSONView: boolean
}

const DocumentHistory = ({
    history = [],
    loadedVersion,
    liveUpdate = null,
    unresolvedConflicts = [],
    onVersionChange,
    onJSONDiffChange,
    onResolveConflict,
    showJSONView,
}: DocumentHistoryProps) => {
    const [historyPreferences, setHistoryPreferences] = useLocalStorage(
        'historyPreferences',
        {
            showDetails: true, // Initial value if historyPreferences.showDetails not set on local storage.
        }
    )
    const [resolvingId, setResolvingId] = useState<string | null>(null)

    const toggleShowDetails = () => {
        setHistoryPreferences({
            ...historyPreferences,
            showDetails: !historyPreferences.showDetails,
        })
    }

    async function handleResolve(conflictId: string) {
        if (!onResolveConflict) {
            return
        }

        setResolvingId(conflictId)
        try {
            await onResolveConflict(conflictId)
        } finally {
            setResolvingId(null)
        }
    }

    const activeVersion = loadedVersion ?? history?.[0]?.modifiedOn
    const hasNewerRevision = Boolean(
        activeVersion && history?.some(item => item.modifiedOn > activeVersion)
    )
    const isViewingOlderVersion = Boolean(
        activeVersion &&
            history?.[0]?.modifiedOn &&
            activeVersion !== history[0].modifiedOn
    )
    const historyVersions = new Set((history ?? []).map(item => item.modifiedOn))
    const conflictsByVersion = new Map<string, DocumentConflict[]>()
    const unmatchedConflicts: DocumentConflict[] = []

    for (const conflict of unresolvedConflicts) {
        if (historyVersions.has(conflict.documentModifiedOn)) {
            const existing = conflictsByVersion.get(conflict.documentModifiedOn) ?? []
            existing.push(conflict)
            conflictsByVersion.set(conflict.documentModifiedOn, existing)
        } else {
            unmatchedConflicts.push(conflict)
        }
    }

    return (
        <div>
            <div className={styles.buttons}>
                <Button
                    className={styles.button}
                    variant="outline-dark"
                    onClick={toggleShowDetails}
                >
                    {historyPreferences.showDetails ? (
                        <>
                            <IoMdEyeOff />
                            Hide Details
                        </>
                    ) : (
                        <>
                            <IoMdEye />
                            Show Details
                        </>
                    )}
                </Button>
                <Button
                    className={styles.button}
                    variant="outline-dark"
                    active={showJSONView}
                    onClick={onJSONDiffChange}
                >
                    Show JSON Diff
                </Button>
            </div>

            {unmatchedConflicts.length > 0 && (
                <div role="status" aria-live="polite" className={styles.unmatchedBox}>
                    <p className={styles.unmatchedTitle}>
                        <strong>
                            {unmatchedConflicts.length === 1
                                ? '1 unresolved concurrent-edit conflict'
                                : `${unmatchedConflicts.length} unresolved concurrent-edit conflicts`}
                        </strong>
                    </p>
                    <ul className={styles.conflictList}>
                        {unmatchedConflicts.map(conflict => (
                            <li key={conflict._id} className={styles.conflictRow}>
                                <span>
                                    <strong>{conflict.actorUid}</strong>{' '}
                                    {TRIGGER_LABELS[conflict.trigger]}
                                </span>
                                {onResolveConflict && (
                                    <OverlayTrigger
                                        placement="left"
                                        overlay={
                                            <Tooltip
                                                id={`acknowledge-unmatched-${conflict._id}`}
                                            >
                                                Clears this collision warning for
                                                everyone without modifying the
                                                document
                                            </Tooltip>
                                        }
                                    >
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline-dark"
                                            disabled={resolvingId === conflict._id}
                                            aria-label={`Acknowledge collision warning from ${conflict.actorUid} on ${conflict.documentModifiedOn}`}
                                            onClick={() =>
                                                void handleResolve(conflict._id)
                                            }
                                        >
                                            {resolvingId === conflict._id
                                                ? 'Acknowledging…'
                                                : 'Acknowledge'}
                                        </Button>
                                    </OverlayTrigger>
                                )}
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {history === null ? (
                <p className="text-center py-4 text-danger">
                    mEditor had an error getting the history for this document. Please
                    try refreshing the page once your work is saved. mEditor has
                    recorded the error, but you can still leave feedback using the
                    link at the top of the page.
                </p>
            ) : (
                history.map((item, itemIndex) => {
                    const isLoaded = item.modifiedOn === activeVersion
                    const isNewer = Boolean(
                        activeVersion && item.modifiedOn > activeVersion
                    )
                    const hasLiveStateChange = Boolean(
                        liveUpdate?.kind === 'stateChanged' && itemIndex === 0
                    )
                    const cardConflicts =
                        conflictsByVersion.get(item.modifiedOn) ?? []
                    const hasConflict = cardConflicts.length > 0
                    const badgeSuffix = isNewer
                        ? 'Newer'
                        : hasLiveStateChange
                        ? 'Updated'
                        : isLoaded && (hasNewerRevision || isViewingOlderVersion)
                        ? 'Loaded'
                        : ''
                    const badgeVariant =
                        isNewer || hasLiveStateChange ? 'warning' : ''

                    return (
                        <Card
                            key={item.modifiedOn}
                            className={`${styles.card} ${
                                isLoaded ? styles.activeHistory : ''
                            } ${
                                isNewer || hasLiveStateChange
                                    ? styles.newerHistory
                                    : ''
                            } ${hasConflict ? styles.conflictHistory : ''}`}
                            onClick={() => {
                                onVersionChange(item.modifiedOn)
                            }}
                        >
                            <Card.Body>
                                <div className={styles.body}>
                                    <div className={styles.meta}>
                                        <a suppressHydrationWarning>
                                            {formatDate(item.modifiedOn)}
                                        </a>
                                        <span>{item.modifiedBy}</span>
                                    </div>

                                    <div>
                                        <DocumentStateBadge
                                            document={item}
                                            labelSuffix={badgeSuffix}
                                            variant={badgeVariant}
                                        />
                                    </div>
                                </div>

                                {hasConflict && (
                                    <div
                                        className={styles.cardConflicts}
                                        onClick={event => event.stopPropagation()}
                                    >
                                        {cardConflicts.map(conflict => (
                                            <div
                                                key={conflict._id}
                                                className={styles.conflictRow}
                                            >
                                                <span>
                                                    <strong>
                                                        Possible collision:
                                                    </strong>{' '}
                                                    {conflict.actorUid}{' '}
                                                    {TRIGGER_LABELS[conflict.trigger]}
                                                </span>
                                                {onResolveConflict && (
                                                    <OverlayTrigger
                                                        placement="left"
                                                        overlay={
                                                            <Tooltip
                                                                id={`acknowledge-conflict-${conflict._id}`}
                                                            >
                                                                Clears this collision
                                                                warning for everyone
                                                                without modifying the
                                                                document
                                                            </Tooltip>
                                                        }
                                                    >
                                                        <Button
                                                            type="button"
                                                            size="sm"
                                                            variant="outline-dark"
                                                            disabled={
                                                                resolvingId ===
                                                                conflict._id
                                                            }
                                                            aria-label={`Acknowledge collision warning from ${conflict.actorUid} on ${conflict.documentModifiedOn}`}
                                                            onClick={() =>
                                                                void handleResolve(
                                                                    conflict._id
                                                                )
                                                            }
                                                        >
                                                            {resolvingId ===
                                                            conflict._id
                                                                ? 'Acknowledging…'
                                                                : 'Acknowledge'}
                                                        </Button>
                                                    </OverlayTrigger>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {item.states?.length > 0 && (
                                    <div
                                        className={`${styles.pastStates} ${
                                            historyPreferences.showDetails ||
                                            hasLiveStateChange
                                                ? styles.visible
                                                : ''
                                        }`}
                                    >
                                        {item.states.map((state, stateIndex) => (
                                            <PastState
                                                state={state}
                                                highlight={
                                                    hasLiveStateChange &&
                                                    stateIndex ===
                                                        item.states.length - 1
                                                }
                                                key={state.source + state.modifiedOn}
                                            />
                                        ))}
                                    </div>
                                )}
                            </Card.Body>
                        </Card>
                    )
                })
            )}
        </div>
    )
}

export default DocumentHistory
