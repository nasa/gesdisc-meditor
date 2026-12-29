import { useEffect, useId, useRef } from 'react'
import Button from 'react-bootstrap/Button'
import type {
    Document,
    DocumentHistory as History,
    LegacyDocumentWithMetadata,
} from '../documents/types'
import JsonDiffViewer from './json-diff-viewer'
import styles from './json-diff-modal.module.css'

export type JsonDiffModalMode = 'versions' | 'conflict'

type JsonDiffModalProps = {
    open: boolean
    mode: JsonDiffModalMode
    modelName: string
    documentTitle: string
    history: History[]
    currentVersion: string | null
    oldVersion: string | null
    onVersionSelected: (modifiedOn: string) => void
    unsavedDocument?: LegacyDocumentWithMetadata | null
    latestServerDocument?: Document | null
    onClose: () => void
    onOverwriteNewerVersion?: () => void
    onDiscardAndLoadLatest?: () => void
}

function isOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
    const rect = dialog.getBoundingClientRect()
    return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
    )
}

/**
 * Shared native modal `<dialog>` wrapping `JsonDiffViewer` for both manual
 * "Compare Document Versions" inspection and save-time conflict resolution.
 */
const JsonDiffModal = ({
    open,
    mode,
    modelName,
    documentTitle,
    history,
    currentVersion,
    oldVersion,
    onVersionSelected,
    unsavedDocument = null,
    latestServerDocument = null,
    onClose,
    onOverwriteNewerVersion,
    onDiscardAndLoadLatest,
}: JsonDiffModalProps) => {
    const headingId = useId()
    const useTheirsHintId = useId()
    const useYoursHintId = useId()
    const dialogRef = useRef<HTMLDialogElement | null>(null)
    const isConflictMode = mode === 'conflict'

    // Synchronize the React `open` prop with the native modal top-layer API.
    useEffect(() => {
        const dialog = dialogRef.current
        if (!dialog) {
            return
        }

        if (open) {
            if (!dialog.open) {
                dialog.showModal()
            }
        } else if (dialog.open) {
            dialog.close()
        }
    }, [open])

    // Fallback light-dismiss for browsers without native `<dialog closedby="any">`.
    // Requires both pointerdown and pointerup outside the dialog rect so a text-selection
    // drag ending on the backdrop does not accidentally dismiss the diff.
    useEffect(() => {
        const dialog = dialogRef.current
        if (
            !dialog ||
            typeof HTMLDialogElement === 'undefined' ||
            'closedBy' in HTMLDialogElement.prototype
        ) {
            return
        }

        let pressedOutside = false

        const handlePointerDown = (event: PointerEvent) => {
            pressedOutside = isOutsideDialog(event, dialog)
        }

        const handlePointerUp = (event: PointerEvent) => {
            if (pressedOutside && isOutsideDialog(event, dialog)) {
                dialog.close()
            }
            pressedOutside = false
        }

        dialog.addEventListener('pointerdown', handlePointerDown)
        dialog.addEventListener('pointerup', handlePointerUp)

        return () => {
            dialog.removeEventListener('pointerdown', handlePointerDown)
            dialog.removeEventListener('pointerup', handlePointerUp)
        }
    }, [])

    function handleNativeClose() {
        const dialog = dialogRef.current
        if (dialog) {
            // Reset returnValue so a prior button choice never leaks across Esc/light-dismiss closes.
            dialog.returnValue = ''
        }
        onClose()
    }

    function handleDiscardClick() {
        if (
            !confirm(
                'Are you sure? Loading the latest version will permanently discard your unsaved edits.'
            )
        ) {
            return
        }

        dialogRef.current?.close()
        onDiscardAndLoadLatest?.()
    }

    function handleOverwriteClick() {
        dialogRef.current?.close()
        onOverwriteNewerVersion?.()
    }

    return (
        /* Native modal <dialog> provides dialog role, aria-modal, focus containment, and Esc close */
        <dialog
            ref={dialogRef}
            aria-labelledby={headingId}
            className={styles.dialog}
            onClose={handleNativeClose}
            {...({ closedby: 'any' } as Record<string, string>)}
        >
            <header className={styles.header}>
                <h1 id={headingId} className={styles.title}>
                    {isConflictMode
                        ? 'Newer Version Saved on Server'
                        : 'Compare Document Versions'}
                </h1>

                <button
                    type="button"
                    className={styles.closeButton}
                    aria-label="Close diff dialog"
                    onClick={() => dialogRef.current?.close()}
                >
                    ×
                </button>
            </header>

            <div className={styles.body}>
                <div className={styles.bodyInner}>
                    {open && (isConflictMode || (currentVersion && oldVersion)) && (
                        <JsonDiffViewer
                            onVersionSelected={onVersionSelected}
                            history={history}
                            currentVersion={currentVersion}
                            oldVersion={oldVersion}
                            documentTitle={documentTitle}
                            modelName={modelName}
                            unsavedDocument={unsavedDocument}
                            compareWithUnsaved={isConflictMode}
                            latestServerDocument={latestServerDocument}
                            hideHeader={true}
                            leftTitleAction={
                                isConflictMode ? (
                                    <div className={styles.actionColumn}>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline-danger"
                                            aria-describedby={useTheirsHintId}
                                            onClick={handleDiscardClick}
                                        >
                                            Use Theirs
                                        </Button>
                                        <span
                                            id={useTheirsHintId}
                                            className={styles.actionHint}
                                        >
                                            Discards your unsaved edits and loads
                                            their version
                                        </span>
                                    </div>
                                ) : null
                            }
                            rightTitleAction={
                                isConflictMode ? (
                                    <div className={styles.actionColumn}>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="warning"
                                            aria-describedby={useYoursHintId}
                                            onClick={handleOverwriteClick}
                                        >
                                            Use Yours
                                        </Button>
                                        <span
                                            id={useYoursHintId}
                                            className={styles.actionHint}
                                        >
                                            Saves your edits as the newest revision
                                            (their version stays in History)
                                        </span>
                                    </div>
                                ) : null
                            }
                        />
                    )}
                </div>
            </div>

            <footer className={styles.footer}>
                {isConflictMode ? (
                    <div className={styles.conflictFooterButtons}>
                        <Button
                            type="button"
                            variant="secondary"
                            autoFocus
                            onClick={() => dialogRef.current?.close()}
                        >
                            Keep Editing
                        </Button>
                    </div>
                ) : (
                    <div className={styles.footerButtons}>
                        <Button
                            type="button"
                            variant="secondary"
                            autoFocus
                            onClick={() => dialogRef.current?.close()}
                        >
                            Close
                        </Button>
                    </div>
                )}
            </footer>
        </dialog>
    )
}

export default JsonDiffModal
