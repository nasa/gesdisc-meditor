import { useId } from 'react'
import OverlayTrigger from 'react-bootstrap/OverlayTrigger'
import Tooltip from 'react-bootstrap/Tooltip'
import type { CollaboratorPresence } from '../../collaboration/types'
import styles from './collaborator-avatars.module.css'

const MAX_VISIBLE_AVATARS = 4

type CollaboratorAvatarsProps = {
    collaborators: CollaboratorPresence[]
    currentUid: string
    size?: 'sm' | 'md'
    tooltipPlacement?: 'top' | 'bottom'
}

function getInitials(name: string, uid: string): string {
    const trimmed = (name || uid || '?').trim()
    const parts = trimmed.split(/\s+/).filter(Boolean)

    if (parts.length >= 2) {
        return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
    }

    return trimmed.slice(0, 2).toUpperCase()
}

function isActivelyEditing(collaborator: CollaboratorPresence): boolean {
    return collaborator.canEdit && collaborator.isEditing
}

const CollaboratorAvatars = ({
    collaborators,
    currentUid,
    size = 'md',
    tooltipPlacement = 'top',
}: CollaboratorAvatarsProps) => {
    const idPrefix = useId()
    const otherCollaborators = collaborators
        .filter(collaborator => collaborator.uid !== currentUid)
        .sort((a, b) => Number(isActivelyEditing(b)) - Number(isActivelyEditing(a)))

    if (!otherCollaborators.length) {
        return null
    }

    const visibleCollaborators = otherCollaborators.slice(0, MAX_VISIBLE_AVATARS)
    const overflowCollaborators = otherCollaborators.slice(MAX_VISIBLE_AVATARS)

    const overflowBadgeText =
        overflowCollaborators.length < 10 ? `+${overflowCollaborators.length}` : '++'

    const overflowSummary = overflowCollaborators
        .map(collaborator => {
            const displayName = collaborator.name || collaborator.uid
            const statusLabel = isActivelyEditing(collaborator)
                ? 'Actively editing'
                : 'Viewing'
            return `${displayName} (${statusLabel})`
        })
        .join(', ')

    const sizeClass = size === 'sm' ? styles.compact : ''

    return (
        <div className={styles.cluster}>
            {/* role="list" restores Safari VoiceOver list semantics stripped by list-style: none */}
            <ul
                role="list"
                aria-label="Other users on this document"
                className={styles.avatarList}
            >
                {visibleCollaborators.map(collaborator => {
                    const editing = isActivelyEditing(collaborator)
                    const displayName = collaborator.name || collaborator.uid
                    const statusLabel = editing ? 'Actively editing' : 'Viewing'
                    const label = `${displayName} — ${statusLabel}`

                    return (
                        <li key={collaborator.uid} className={styles.avatarItem}>
                            <OverlayTrigger
                                placement={tooltipPlacement}
                                overlay={
                                    <Tooltip
                                        id={`${idPrefix}-collaborator-${collaborator.uid}`}
                                    >
                                        {label}
                                    </Tooltip>
                                }
                            >
                                <button
                                    type="button"
                                    aria-label={label}
                                    className={`${styles.avatarButton} ${sizeClass} ${
                                        editing ? styles.editing : styles.viewing
                                    }`}
                                >
                                    <span aria-hidden="true">
                                        {getInitials(
                                            collaborator.name,
                                            collaborator.uid
                                        )}
                                    </span>
                                    {editing && (
                                        <span
                                            aria-hidden="true"
                                            className={styles.editingDot}
                                        />
                                    )}
                                </button>
                            </OverlayTrigger>
                        </li>
                    )
                })}

                {overflowCollaborators.length > 0 && (
                    <li className={styles.avatarItem}>
                        <OverlayTrigger
                            placement={tooltipPlacement}
                            overlay={
                                <Tooltip id={`${idPrefix}-collaborator-overflow`}>
                                    {overflowSummary}
                                </Tooltip>
                            }
                        >
                            <button
                                type="button"
                                aria-label={`${overflowCollaborators.length} more collaborators: ${overflowSummary}`}
                                className={`${styles.avatarButton} ${sizeClass} ${styles.overflow}`}
                            >
                                <span aria-hidden="true">{overflowBadgeText}</span>
                            </button>
                        </OverlayTrigger>
                    </li>
                )}
            </ul>
        </div>
    )
}

export default CollaboratorAvatars
