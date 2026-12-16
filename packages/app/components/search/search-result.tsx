import { format } from 'date-fns'
import Link from 'next/link'
import { useContext, useId, useState } from 'react'
import OverlayTrigger from 'react-bootstrap/OverlayTrigger'
import Tooltip from 'react-bootstrap/Tooltip'
import { FaRegClone } from 'react-icons/fa'
import { IoMdTrash } from 'react-icons/io'
import type {
    CollaboratorPresence,
    ConflictTrigger,
    DocumentConflict,
} from '../../collaboration/types'
import {
    removeUnsavedDocumentFromLS,
    UnsavedDocument,
} from '../../lib/unsaved-changes'
import type { Document } from '../../documents/types'
import { AppContext } from '../app-store'
import CloneDocumentModal from '../document/clone-document-modal'
import CollaboratorAvatars from '../document/collaborator-avatars'
import DocumentStateBadge from '../document/document-state-badge'
import { privilegesForModelAndWorkflowNode, rolesForModel } from 'auth/utilities'
import { useSession } from 'next-auth/react'
import IconButton from '../icon-button'
import StateBadge from '../state-badge'
import styles from './search-result.module.css'

const TRIGGER_LABELS: Record<ConflictTrigger, string> = {
    stale_base: 'saved over an older version',
    rapid_succession: 'saved right after another update',
    active_editor: 'saved while another user was actively editing',
    racing_state_change: 'changed state right after another update',
}

interface SearchResultProps {
    model: any // what is the type of model here?
    document: Document | UnsavedDocument
    modelName: string
    onCloned?: Function
    onDelete?: Function
    isLocalDocument?: boolean
    selectedDocuments?: any
    toggleDocumentSelection?: Function
    collaborators?: CollaboratorPresence[]
    conflicts?: DocumentConflict[]
    currentUid?: string
}

const SearchResult = ({
    model,
    document,
    modelName,
    onCloned,
    onDelete,
    isLocalDocument,
    selectedDocuments,
    toggleDocumentSelection,
    collaborators = [],
    conflicts = [],
    currentUid = '',
}: SearchResultProps) => {
    const collisionTooltipId = useId()
    const { setSuccessNotification } = useContext(AppContext)
    const [showCloneDocumentModal, setShowCloneDocumentModal] = useState(false)
    const { data: session, status } = useSession()

    const currentPrivileges = privilegesForModelAndWorkflowNode(
        session?.user,
        modelName.toString(),
        model.workflow.currentNode
    )

    function removeUnsavedDocument() {
        if (
            !confirm(
                "Are you sure you want to delete this document?\n\nThis document will be deleted immediately. You can't undo this action."
            )
        ) {
            return
        }

        removeUnsavedDocumentFromLS(document as UnsavedDocument)
        setSuccessNotification(`Successfully deleted document: '${document.title}'`)
        onDelete?.(document)
    }

    return (
        <div className={styles.result}>
            <div>
                {isLocalDocument && (
                    <div>
                        <input
                            id={document.localId}
                            type="checkbox"
                            checked={selectedDocuments.includes(document.localId)}
                            onChange={() => toggleDocumentSelection(document.localId)}
                        />
                        <label
                            className="visually-hidden"
                            htmlFor={document.localId}
                        ></label>
                        <label htmlFor={document.localId}></label>
                    </div>
                )}
                {!isLocalDocument && (
                    <div>
                        <input
                            id={document.title}
                            type="checkbox"
                            checked={selectedDocuments.includes(document.title)}
                            onChange={() => toggleDocumentSelection(document.title)}
                        />
                        <label
                            className="visually-hidden"
                            htmlFor={document.title}
                        ></label>
                        <label htmlFor={document.title}></label>
                    </div>
                )}
                <Link
                    href={
                        isLocalDocument
                            ? `/${encodeURIComponent(document.model)}/new?localId=${
                                  document.localId
                              }`
                            : `/${encodeURIComponent(
                                  document.model
                              )}/${encodeURIComponent(document.title)}`
                    }
                    legacyBehavior
                >
                    <a
                        data-test="search-result-link"
                        dangerouslySetInnerHTML={{ __html: document.title }}
                    />
                </Link>
                {!isLocalDocument && collaborators.length > 0 && (
                    <div className={styles.collaborationIndicators}>
                        <CollaboratorAvatars
                            collaborators={collaborators}
                            currentUid={currentUid}
                            size="sm"
                            tooltipPlacement="top"
                        />
                    </div>
                )}
            </div>

            <div>
                {isLocalDocument && (
                    <StateBadge variant="warning">Unsaved</StateBadge>
                )}
                {!isLocalDocument && (
                    <div className={styles.stateCell}>
                        {conflicts.length > 0 && (
                            <OverlayTrigger
                                placement="top"
                                overlay={
                                    <Tooltip id={collisionTooltipId}>
                                        Review collision diff:{' '}
                                        {conflicts
                                            .map(
                                                conflict =>
                                                    `${conflict.actorUid} ${
                                                        TRIGGER_LABELS[
                                                            conflict.trigger
                                                        ]
                                                    }`
                                            )
                                            .join('; ')}
                                    </Tooltip>
                                }
                            >
                                <Link
                                    href={`/${encodeURIComponent(
                                        document.model
                                    )}/${encodeURIComponent(
                                        document.title
                                    )}?reviewConflict=${encodeURIComponent(
                                        conflicts[0]._id
                                    )}`}
                                    legacyBehavior
                                >
                                    <a
                                        className={styles.collisionIconLink}
                                        aria-label={`Review collision diff for ${
                                            document.title
                                        }: ${conflicts
                                            .map(
                                                conflict =>
                                                    `${conflict.actorUid} ${
                                                        TRIGGER_LABELS[
                                                            conflict.trigger
                                                        ]
                                                    }`
                                            )
                                            .join('; ')}`}
                                    >
                                        <span aria-hidden="true">
                                            {'\u26A0\uFE0F'}
                                        </span>
                                    </a>
                                </Link>
                            </OverlayTrigger>
                        )}
                        <DocumentStateBadge
                            document={document}
                            modelName={modelName}
                        />
                    </div>
                )}
            </div>

            <div>
                <time dateTime={document.modifiedOn} suppressHydrationWarning>
                    {format(new Date(document.modifiedOn), 'M/d/yy, h:mm aaa')}
                </time>
            </div>

            <div>{document.modifiedBy}</div>

            <div>
                {isLocalDocument && (
                    <IconButton alt="Delete Document" onClick={removeUnsavedDocument}>
                        <IoMdTrash />
                    </IconButton>
                )}

                {!isLocalDocument && currentPrivileges.includes('create') && (
                    <IconButton
                        alt="Clone Document"
                        onClick={() => setShowCloneDocumentModal(true)}
                    >
                        <FaRegClone />
                    </IconButton>
                )}
            </div>

            <CloneDocumentModal
                modelName={modelName}
                documentTitle={document.title}
                show={showCloneDocumentModal}
                onCancel={() => setShowCloneDocumentModal(false)}
                onSuccess={newDocument => {
                    setShowCloneDocumentModal(false)
                    onCloned()
                }}
            />
        </div>
    )
}

export default SearchResult
