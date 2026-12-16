import Button from 'react-bootstrap/Button'
import styles from './collaboration-conflict-actions.module.css'

export type CollaborationConflictActionsProps = {
    hasConflictOrUpdate: boolean
    isComparingLatest: boolean
    onToggleCompareLatest: () => void
    onLoadLatest: () => void
}

/**
 * Recovery action buttons rendered inline in the bottom action bar's start
 * cluster whenever a newer remote revision or unresolved conflict exists.
 */
export const CollaborationConflictActions = ({
    hasConflictOrUpdate,
    isComparingLatest,
    onToggleCompareLatest,
    onLoadLatest,
}: CollaborationConflictActionsProps) => {
    if (!hasConflictOrUpdate) {
        return null
    }

    return (
        <div className={styles.actions}>
            <Button
                type="button"
                variant="outline-dark"
                active={isComparingLatest}
                aria-pressed={isComparingLatest}
                onClick={onToggleCompareLatest}
            >
                {isComparingLatest ? 'Hide Comparison' : 'Compare with Latest'}
            </Button>
            <Button type="button" variant="primary" onClick={onLoadLatest}>
                Load Latest Version
            </Button>
        </div>
    )
}
