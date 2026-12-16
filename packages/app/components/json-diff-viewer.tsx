import PropTypes from 'prop-types'
import { useEffect, useState } from 'react'
import { Dropdown, DropdownButton, Row } from 'react-bootstrap'
import Button from 'react-bootstrap/Button'
import Col from 'react-bootstrap/Col'
import ReactDiffViewer from 'react-diff-viewer-continued'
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
    onClose = null,
}) => {
    const [currentDocument, setCurrentDocument] =
        useState<LegacyDocumentWithMetadata>(null)
    const [oldDocument, setOldDocument] = useState<LegacyDocumentWithMetadata>(null)

    useEffect(() => {
        let cancelled = false

        if (compareWithUnsaved) {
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
    }, [documentTitle, oldVersion, currentVersion, modelName, compareWithUnsaved])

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

    return (
        <>
            <h4 className={styles.jsonDiffHeader}>
                {compareWithUnsaved
                    ? 'Compare Latest Saved Version with Your Current Edits'
                    : 'JSON Diff Viewer'}
            </h4>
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
                                Select Version:&nbsp;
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
                            {onClose && (
                                <Button
                                    variant="outline-secondary"
                                    className="ml-2"
                                    onClick={onClose}
                                >
                                    Close Diff
                                </Button>
                            )}
                        </div>
                    </Col>
                </Row>
            </div>
            <ReactDiffViewer
                oldValue={leftValue}
                newValue={rightValue}
                leftTitle={
                    compareWithUnsaved ? 'Latest Saved Version (Server)' : undefined
                }
                rightTitle={
                    compareWithUnsaved ? 'Your Current Editor State' : undefined
                }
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
    onClose: PropTypes.func,
}

export default JsonDiffViewer
