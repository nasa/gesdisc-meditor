import PropTypes from 'prop-types'
import { useEffect, useState } from 'react'
import { Dropdown, DropdownButton, Row } from 'react-bootstrap'
import Button from 'react-bootstrap/Button'
import Col from 'react-bootstrap/Col'
import ReactDiffViewer from 'react-diff-viewer-continued'
import { hasSameDocumentContent } from '../collaboration/content'
import { adaptDocumentToLegacyDocument } from '../documents/adapters'
import { fetchDocument } from '../documents/http'
import type { LegacyDocumentWithMetadata } from '../documents/types'
import DocumentStateBadge from './document/document-state-badge'
import styles from './json-diff-viewer.module.css'

const JsonDiffViewer = ({
    currentVersion,
    oldVersion,
    documentTitle,
    modelName,
    history,
    onVersionSelected,
    unsavedDocument = null,
    compareWithUnsaved = false,
    latestServerDocument = null,
    hideHeader = false,
    leftTitleAction = null,
    rightTitleAction = null,
}) => {
    const [currentDocument, setCurrentDocument] =
        useState<LegacyDocumentWithMetadata>(null)
    const [oldDocument, setOldDocument] = useState<LegacyDocumentWithMetadata>(null)

    useEffect(() => {
        let cancelled = false

        if (compareWithUnsaved) {
            if (latestServerDocument) {
                setOldDocument(adaptDocumentToLegacyDocument(latestServerDocument))
                return
            }

            fetchDocument(documentTitle, modelName)
                .then(([latestError, latestDoc]) => {
                    if (cancelled || latestError || !latestDoc) {
                        return
                    }
                    setOldDocument(adaptDocumentToLegacyDocument(latestDoc))
                })
                .catch(error => console.error(error))

            return () => {
                cancelled = true
            }
        }

        Promise.all([
            fetchDocument(documentTitle, modelName, currentVersion),
            fetchDocument(documentTitle, modelName, oldVersion),
        ])
            .then(([currentDocumentResponse, oldDocumentResponse]) => {
                if (cancelled) {
                    return
                }
                const [_currentDocumentError, currentDocument] =
                    currentDocumentResponse
                const [_oldDocumentError, oldDocument] = oldDocumentResponse

                setCurrentDocument(adaptDocumentToLegacyDocument(currentDocument))
                setOldDocument(adaptDocumentToLegacyDocument(oldDocument))
            })
            .catch(error => console.error(error))

        return () => {
            cancelled = true
        }
    }, [
        documentTitle,
        oldVersion,
        currentVersion,
        modelName,
        compareWithUnsaved,
        latestServerDocument,
    ])

    function determineDisabled(versionOption, index) {
        const currentVersionIndex = history
            .map(item => item.modifiedOn)
            .indexOf(currentVersion)
        if (currentVersion === versionOption || index < currentVersionIndex) {
            return true
        }
        return false
    }

    function determinedDefaultSelected(index) {
        const currentVersionIndex = history
            .map(item => item.modifiedOn)
            .indexOf(currentVersion)
        if (currentVersionIndex + 1 === index) {
            return true
        }
        return false
    }

    const [splitView, setSplitView] = useState(compareWithUnsaved)

    useEffect(() => {
        if (compareWithUnsaved) {
            setSplitView(true)
        }
    }, [compareWithUnsaved])

    function changeSplitView() {
        setSplitView(!splitView)
    }

    function handleItemSelect(e) {
        const listOfOptions = document.querySelectorAll(
            'div[aria-labelledby="jsonDiffSelect"] .dropdown-item'
        )
        listOfOptions.forEach(item => {
            item.classList.remove('active')
        })

        e.target.closest('.dropdown-item').classList.add('active')
    }

    function cleanDocument(key, value) {
        if (key === '_id' || (compareWithUnsaved && key === 'x-meditor')) {
            return undefined
        }

        return value
    }

    // In unsaved-edit mode, compare only the editable document body (`doc`) so
    // server-managed metadata (`modifiedOn`, `state`, `targetStates`) doesn't
    // obscure actual field differences while the curator reconciles edits below.
    const leftValue = compareWithUnsaved
        ? JSON.stringify(oldDocument?.doc ?? {}, cleanDocument, 4)
        : JSON.stringify(oldDocument, cleanDocument, 4)
    const rightValue = compareWithUnsaved
        ? JSON.stringify(unsavedDocument?.doc ?? {}, cleanDocument, 4)
        : JSON.stringify(currentDocument, cleanDocument, 4)

    const serverState = oldDocument?.state
    const loadedState = unsavedDocument?.state
    const hasStateChanged = Boolean(
        compareWithUnsaved &&
            serverState &&
            loadedState &&
            serverState !== loadedState
    )
    const hasContentChanged =
        compareWithUnsaved &&
        Boolean(oldDocument?.doc && unsavedDocument?.doc) &&
        !hasSameDocumentContent(oldDocument.doc, unsavedDocument.doc)

    const theirsBadge = (
        <span className={styles.theirsBadge}>
            − Theirs — Latest Saved{hasStateChanged ? ` (${serverState})` : ''}
        </span>
    )
    const yoursBadge = (
        <span className={styles.yoursBadge}>
            + Yours — Current Edits{hasStateChanged ? ` (${loadedState})` : ''}
        </span>
    )

    // react-diff-viewer-continued only renders `leftTitle` in unified mode (ignoring `rightTitle`),
    // so combine both color-coded labels and their colocated actions when `splitView` is off.
    const leftTitle = compareWithUnsaved ? (
        splitView ? (
            <div className={styles.diffPaneHeader}>
                {theirsBadge}
                {leftTitleAction}
            </div>
        ) : (
            <div className={styles.unifiedPaneHeader}>
                <div className={styles.unifiedHeaderGroup}>
                    {theirsBadge}
                    {leftTitleAction}
                </div>
                <div className={styles.unifiedHeaderGroup}>
                    {yoursBadge}
                    {rightTitleAction}
                </div>
            </div>
        )
    ) : undefined

    const rightTitle =
        compareWithUnsaved && splitView ? (
            <div className={styles.diffPaneHeader}>
                {yoursBadge}
                {rightTitleAction}
            </div>
        ) : undefined

    const diffStyles = compareWithUnsaved
        ? {
              titleBlock: {
                  position: 'sticky' as const,
                  top: 0,
                  zIndex: 2,
                  background: '#f8f9fa',
                  boxShadow: 'inset 0 -1px 0 #dee2e6',
              },
          }
        : undefined

    return (
        <>
            {!hideHeader && (
                <h4 className={styles.jsonDiffHeader}>
                    {compareWithUnsaved
                        ? 'Compare Latest Saved Version with Your Current Edits'
                        : 'JSON Diff Viewer'}
                </h4>
            )}
            <div className={styles.jsonToolBar}>
                <Row>
                    <Col>
                        {compareWithUnsaved ? (
                            oldDocument && (
                                <span className={styles.jsonDropDown}>
                                    <span>
                                        Latest saved by{' '}
                                        <strong>{oldDocument.modifiedBy}</strong> on{' '}
                                        {oldDocument.modifiedOn} ({oldDocument.state})
                                    </span>
                                </span>
                            )
                        ) : (
                            <label className={styles.jsonDropDown}>
                                Compare:&nbsp;
                                <DropdownButton
                                    variant="outline-dark"
                                    id="jsonDiffSelect"
                                    title={oldVersion}
                                    onSelect={onVersionSelected}
                                >
                                    {history.map((item, index) => (
                                        <Dropdown.Item
                                            key={item.modifiedOn}
                                            eventKey={item.modifiedOn}
                                            active={determinedDefaultSelected(index)}
                                            disabled={determineDisabled(
                                                item.modifiedOn,
                                                index
                                            )}
                                            onClick={handleItemSelect}
                                        >
                                            <div className={styles.versionItem}>
                                                <div>
                                                    <span>{item.modifiedOn}</span>
                                                    <span>{item.modifiedBy}</span>
                                                </div>
                                                <div>
                                                    <DocumentStateBadge
                                                        document={item}
                                                    />
                                                </div>
                                            </div>
                                        </Dropdown.Item>
                                    ))}
                                </DropdownButton>
                                {currentVersion && (
                                    <span>
                                        &nbsp;→&nbsp;
                                        <strong>{currentVersion}</strong>
                                    </span>
                                )}
                            </label>
                        )}
                        <div className={styles.buttonContainer}>
                            <Button
                                variant="outline-dark"
                                aria-pressed={splitView}
                                onClick={changeSplitView}
                            >
                                {splitView
                                    ? 'Unified diff view'
                                    : 'Side-by-side diff view'}
                            </Button>
                        </div>
                    </Col>
                </Row>
            </div>
            {hasStateChanged && (
                <div role="status" className={styles.stateChangeNotice}>
                    <strong>
                        {hasContentChanged
                            ? 'Workflow state also changed on the server'
                            : 'Workflow state changed on the server'}
                    </strong>{' '}
                    ({loadedState} → {serverState}).{' '}
                    {!hasContentChanged &&
                        'There are no document field differences below—'}
                    Clicking <strong>Use Yours</strong> will save a new revision and
                    reset the workflow state.
                </div>
            )}
            <ReactDiffViewer
                oldValue={leftValue}
                newValue={rightValue}
                leftTitle={leftTitle}
                rightTitle={rightTitle}
                styles={diffStyles}
                splitView={splitView}
                showDiffOnly={false}
            />
        </>
    )
}

JsonDiffViewer.propTypes = {
    currentVersion: PropTypes.string,
    oldVersion: PropTypes.string,
    documentTitle: PropTypes.string,
    modelName: PropTypes.string,
    history: PropTypes.array,
    onVersionSelected: PropTypes.func,
    unsavedDocument: PropTypes.object,
    compareWithUnsaved: PropTypes.bool,
    latestServerDocument: PropTypes.object,
    hideHeader: PropTypes.bool,
    leftTitleAction: PropTypes.node,
    rightTitleAction: PropTypes.node,
}

export default JsonDiffViewer
