import cloneDeep from 'lodash.clonedeep'
import CollaboratorAvatars from '../../../components/document/collaborator-avatars'
import DocumentComments from '../../../components/document/document-comments'
import DocumentForm from '../../../components/document/form'
import DocumentHeader from '../../../components/document/document-header'
import DocumentHistory from '../../../components/document/document-history'
import DocumentPanel from '../../../components/document/document-panel'
import DocumentWorkflow from '../../../components/document/document-workflow'
import FormActions from '../../../components/document/form-actions'
import JsonDiffModal, {
    type JsonDiffModalMode,
} from '../../../components/json-diff-modal'
import PageTitle from '../../../components/page-title'
import SourceDialog from '../../../components/document/source-dialog'
import styles from './document-edit.module.css'
import { adaptDocumentToLegacyDocument } from '../../../documents/adapters'
import { AppContext } from '../../../components/app-store'
import { Breadcrumb, Breadcrumbs } from '../../../components/breadcrumbs'
import { getCommentsForDocument } from '../../../comments/service'
import { getDocument, getDocumentHistory } from '../../../documents/service'
import { getModelWithWorkflow } from '../../../models/service'
import { getServerSession } from '../../../auth/user'
import { hasSameDocumentContent } from '../../../collaboration/content'
import { fetchDocumentHistory } from '../../../collaboration/http'
import {
    type LiveDocumentUpdate,
    useDocumentCollaboration,
} from '../../../collaboration/use-document-collaboration'
import { privilegesForModelAndWorkflowNode } from 'auth/utilities'
import { refreshDataInPlace } from '../../../lib/next'
import { treeify } from '../../../lib/treeify'
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { useLocalStorage } from '../../../lib/use-localstorage.hook'
import { useRouter } from 'next/router'
import type { NextPageContext } from 'next'
import type { DocumentComment } from '../../../comments/types'
import {
    createDocument as httpCreateDocument,
    fetchDocument,
} from '../../../documents/http'
import type {
    Document,
    DocumentHistory as History,
    LegacyDocumentWithMetadata,
} from '../../../documents/types'
import type { ModelWithWorkflow } from '../../../models/types'

export type DocumentPanels = 'comments' | 'history' | 'source' | 'workflow'

type PropsType = {
    comments: DocumentComment[]
    documentHistory: History[]
    pageDocument: LegacyDocumentWithMetadata
    model: ModelWithWorkflow
    theme: any
    version: string
    currentPrivileges: any[]
    currentUid: string
}

const EditDocumentPage = ({
    model,
    version = null,
    theme,
    comments,
    documentHistory,
    pageDocument,
    currentPrivileges,
    currentUid = '',
}: PropsType) => {
    const router = useRouter()
    const params = router.query
    const documentTitle = decodeURIComponent(params.documentTitle as string)
    const modelName = params.modelName as string
    const largeModel = model?.largeModel || false

    const [currentVersion, setCurrentVersion] = useState<string | null>(null)
    const [form, setForm] = useState(null)
    const [formData, setFormData] = useState(pageDocument)
    const [loadedDoc, setLoadedDoc] = useState<any>(() =>
        cloneDeep(pageDocument?.doc ?? null)
    )
    const [history, setHistory] = useState<History[]>(documentHistory)
    const [oldVersion, setOldVersion] = useState<string | null>(null)
    const [diffModalOpen, setDiffModalOpen] = useState(false)
    const [diffModalMode, setDiffModalMode] = useState<JsonDiffModalMode>('versions')
    const [pendingSaveDocument, setPendingSaveDocument] = useState<any>(null)
    const [latestServerDocument, setLatestServerDocument] = useState<Document | null>(
        null
    )
    // todo: remove this hack when this page is refactored
    const [sourceChangeBlock, setSourceChangeBlock] = useState(false)
    const [isFormDirty, setIsFormDirty] = useState(false)
    const handledCompareVersionRef = useRef<string | null>(null)

    const [activePanel, setActivePanel] = useLocalStorage<DocumentPanels>(
        'documentEditActivePanel',
        null
    )
    const { setSuccessNotification, setWarningNotification, setErrorNotification } =
        useContext(AppContext)

    const { status: sessionStatus } = useSession()
    const isAuthenticated = sessionStatus === 'authenticated'
    const canEdit = currentPrivileges.includes('edit')
    const canTransition = Boolean(formData?.targetStates?.length)
    const isActivelyEditing = canEdit && isFormDirty

    useEffect(() => {
        setHistory(documentHistory)
    }, [documentHistory])

    // Support deep-links from concurrent-edit digest emails (`?compare=<modifiedOn>`)
    // by opening the comparison modal on that specific revision while keeping the
    // editor safely loaded on the latest version.
    useEffect(() => {
        if (!router.isReady || !history?.length) {
            return
        }

        const rawCompare = router.query.compare
        const compareVersion = Array.isArray(rawCompare) ? rawCompare[0] : rawCompare

        if (!compareVersion || handledCompareVersionRef.current === compareVersion) {
            return
        }

        const hasMatchingVersion = history.some(
            item => item.modifiedOn === compareVersion
        )

        handledCompareVersionRef.current = compareVersion

        // Strip `compare` from the URL once consumed so subsequent reloads (Save,
        // state transitions, or manual refresh) do not keep re-opening the modal.
        if (typeof window !== 'undefined') {
            const cleanUrl = new URL(window.location.href)
            cleanUrl.searchParams.delete('compare')
            window.history.replaceState(window.history.state, '', cleanUrl.toString())
        }

        if (!hasMatchingVersion) {
            return
        }

        getOldAndNewVersion(compareVersion)
        setLatestServerDocument(null)
        setDiffModalMode('versions')
        setDiffModalOpen(true)
    }, [router.isReady, router.query.compare, history])

    const handleRemoteUpdate = useCallback(
        (update: LiveDocumentUpdate) => {
            // Keep revision history current in the background without touching `formData`.
            void fetchDocumentHistory({ modelName, documentTitle }).then(
                ([error, freshHistory]) => {
                    if (!error && freshHistory) {
                        setHistory(freshHistory)
                    }
                }
            )

            // Only notify users who can edit or advance the workflow; read-only viewers do not need warnings.
            if (!canEdit && !canTransition) {
                return
            }

            const resolutionHint = canEdit
                ? 'Compare and choose which version to keep when you save, or refresh this page to load the latest (discards unsaved edits).'
                : "Refresh this page to load the latest version before changing this document's state."

            if (update.kind === 'stateChanged') {
                setWarningNotification(
                    `${update.actorUid} changed this document's state to ${update.state}. ${resolutionHint}`
                )
            } else {
                setWarningNotification(
                    `${update.actorUid} saved a newer version of this document. ${resolutionHint}`
                )
            }
        },
        [canEdit, canTransition, modelName, documentTitle, setWarningNotification]
    )

    const { collaborators, liveUpdate } = useDocumentCollaboration({
        modelName,
        documentTitle,
        currentUid,
        isEditing: isActivelyEditing,
        enabled: isAuthenticated,
        onRemoteUpdate: handleRemoteUpdate,
    })

    const hasOtherCollaborators = collaborators.some(
        collaborator => collaborator.uid !== currentUid
    )

    useEffect(() => {
        refreshDataInPlace(router)
    }, [formData.state, refreshDataInPlace])

    function reloadDocument() {
        const parser = new URL(window.location.href)
        parser.searchParams.delete('compare')
        parser.searchParams.set('reload', 'true')
        window.location.href = parser.href
    }

    async function loadDocumentVersion(version: string) {
        if (formData.modifiedOn === version) {
            return
        }

        // todo: decide on appropriate action for versioned document error
        const [_versionedDocumentError, versionedDocument] = await fetchDocument(
            documentTitle,
            modelName,
            version
        )

        setSourceChangeBlock(true)

        setFormData(adaptDocumentToLegacyDocument(versionedDocument))
        setLoadedDoc(cloneDeep(versionedDocument))

        setTimeout(() => {
            setSourceChangeBlock(false)
        }, 1000)

        getOldAndNewVersion(version)
    }

    async function persistDocument(
        documentToSave: any,
        baseModifiedOn: string | undefined = formData?.modifiedOn
    ) {
        const payload = cloneDeep(documentToSave)
        delete payload._id
        delete payload.banTransitions
        payload['x-meditor'] = {
            model: modelName,
            // Carry the base version timestamp so the server can distinguish
            // normal sequential saves from stale-base concurrent overwrites.
            ...(baseModifiedOn && { modifiedOn: baseModifiedOn }),
        }

        const [error, _createdDocument] = await httpCreateDocument(payload, modelName)

        if (error) {
            setErrorNotification(error.message ?? 'Failed to update the document')
            return false
        }

        setSuccessNotification('Successfully updated the document')

        reloadDocument()
        return true
    }

    async function saveDocument(document: any) {
        // Authoritative server-side check right at save time so a newer revision
        // is caught even if the SSE connection briefly dropped.
        const [latestError, latestDoc] = await fetchDocument(documentTitle, modelName)
        const serverModifiedOn = latestDoc?.['x-meditor']?.modifiedOn
        const serverState = latestDoc?.['x-meditor']?.state
        const hasNewerServerVersion =
            !latestError &&
            Boolean(latestDoc) &&
            Boolean(
                (serverModifiedOn &&
                    formData?.modifiedOn &&
                    serverModifiedOn !== formData.modifiedOn) ||
                    (serverState &&
                        formData?.state &&
                        serverState !== formData.state) ||
                    liveUpdate
            )

        if (hasNewerServerVersion) {
            const initialState = model?.workflow?.edges?.find(
                edge => edge.source === 'Init'
            )?.target
            const noWorkflowStateRegression =
                !serverState ||
                !formData?.state ||
                serverState === formData.state ||
                (Boolean(initialState) && serverState === initialState)
            const matchesCurrentEdits = hasSameDocumentContent(latestDoc, document)
            const matchesLoadedBase = hasSameDocumentContent(latestDoc, loadedDoc)

            // Only interrupt with the conflict diff when there is an actual data
            // or workflow-state divergence. If the newer server revision matches
            // either our current edits or the version we started from—and is either
            // in the same state we loaded or already in the workflow's initial state
            // that Save produces—advance the base timestamp for a clean save.
            if (
                noWorkflowStateRegression &&
                (matchesCurrentEdits || matchesLoadedBase)
            ) {
                return persistDocument(document, serverModifiedOn)
            }

            setPendingSaveDocument(document)
            setLatestServerDocument(latestDoc)
            setDiffModalMode('conflict')
            setDiffModalOpen(true)
            return false
        }

        return persistDocument(document)
    }

    async function updateDocumentState(state) {
        const { _id, ...document } = formData.doc
        delete document['x-meditor'] // x-meditor metadata, shouldn't be there but ensure it isn't

        // only allow updating the document during a state change if the user has edit privileges
        // this leaves it up to the workflow to determine whether updating via state change is allowed
        const canUpdateDocument = currentPrivileges.includes('edit') && document
        const expectedVersionParam = formData?.modifiedOn
            ? `&expectedVersion=${encodeURIComponent(formData.modifiedOn)}`
            : ''

        await fetch(
            `/meditor/api/models/${encodeURIComponent(
                modelName
            )}/documents/${encodeURIComponent(
                documentTitle
            )}/change-document-state?state=${state}&version=${
                formData.version
            }${expectedVersionParam}`,
            {
                method: 'POST',

                // optionally update the document by switching to a PUT
                ...(canUpdateDocument && {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify(document),
                }),
            }
        )

        state == 'Deleted'
            ? router.push('/[modelName]', `/${modelName}`)
            : reloadDocument()
    }

    async function handleSaveComment(comment) {
        if (!('_id' in comment)) {
            await createComment(comment)
        } else {
            await updateComment(comment)
        }

        refreshDataInPlace(router)
    }

    async function createComment(comment) {
        const commentsApiUrl = `/meditor/api/models/${encodeURIComponent(
            modelName
        )}/documents/${encodeURIComponent(documentTitle)}/comments`

        return fetch(commentsApiUrl, {
            method: 'POST',
            body: JSON.stringify(comment),
            headers: {
                'Content-Type': 'application/json',
            },
        })
    }

    async function updateComment(comment) {
        const commentsApiUrl = `/meditor/api/models/${encodeURIComponent(
            modelName
        )}/documents/${encodeURIComponent(documentTitle)}/comments/${comment._id}`

        return fetch(commentsApiUrl, {
            method: 'PUT',
            body: JSON.stringify(comment),
            headers: {
                'Content-Type': 'application/json',
            },
        })
    }

    async function resolveComment(comment) {
        await updateComment({ _id: comment._id, resolved: true })

        refreshDataInPlace(router)
    }

    function togglePanel(panel) {
        setActivePanel(panel === activePanel ? null : panel)
    }

    function closePanel() {
        setActivePanel(null)
    }

    //* For updating formData when the user updates the document. Also triggers on document load and version change (hence sourceChangeBlock).
    function handleSourceChange(newSource: any) {
        if (sourceChangeBlock) {
            return
        }

        //* Get current document for its metadata.
        const formDataLocal: LegacyDocumentWithMetadata = cloneDeep(formData)

        formDataLocal.doc = newSource
        //* Updating the existing document, so reuse the DB's id.
        formDataLocal.doc._id = formData.doc._id

        setFormData(formDataLocal)
    }

    function getOldAndNewVersion(version: string) {
        const currentIndex = history?.findIndex(item => item.modifiedOn === version)
        const siblingIndex =
            currentIndex + 1 === history?.length ? currentIndex : currentIndex + 1
        const previousVersion = history?.[siblingIndex]?.modifiedOn

        setOldVersion(previousVersion)
        setCurrentVersion(version)
    }

    function versionSelected(modifiedOn) {
        setOldVersion(modifiedOn)
    }

    function toggleJsonDiffer() {
        if (diffModalOpen) {
            setDiffModalOpen(false)
            return
        }

        getOldAndNewVersion(history?.[0]?.modifiedOn)
        setLatestServerDocument(null)
        setDiffModalMode('versions')
        setDiffModalOpen(true)
    }

    function handleCloseDiffModal() {
        setDiffModalOpen(false)
        setPendingSaveDocument(null)
        setLatestServerDocument(null)
    }

    async function handleOverwriteNewerVersion() {
        const docToSave = pendingSaveDocument ?? formData?.doc
        setPendingSaveDocument(null)
        setLatestServerDocument(null)

        if (!docToSave) {
            return
        }

        await persistDocument(docToSave)
    }

    return (
        <div>
            <PageTitle title={[documentTitle, modelName]} />

            {theme !== 'edpub' && (
                <Breadcrumbs>
                    <Breadcrumb
                        title={modelName}
                        href="/[modelName]"
                        as={`/${modelName}`}
                    />
                    <Breadcrumb title={documentTitle} />
                </Breadcrumbs>
            )}

            <DocumentHeader
                activePanel={activePanel}
                isJsonPanelOpen={diffModalOpen}
                document={formData}
                model={model}
                version={version}
                togglePanelOpen={togglePanel}
                toggleJsonDiffer={toggleJsonDiffer}
                privileges={currentPrivileges}
                comments={comments}
                history={history}
            />

            <JsonDiffModal
                open={diffModalOpen}
                mode={diffModalMode}
                modelName={modelName}
                documentTitle={documentTitle}
                history={history}
                currentVersion={currentVersion}
                oldVersion={oldVersion}
                onVersionSelected={versionSelected}
                unsavedDocument={
                    pendingSaveDocument
                        ? { ...formData, doc: pendingSaveDocument }
                        : formData
                }
                latestServerDocument={latestServerDocument}
                onClose={handleCloseDiffModal}
                onOverwriteNewerVersion={handleOverwriteNewerVersion}
                onDiscardAndLoadLatest={reloadDocument}
            />

            <div
                className={styles.stage}
                style={{ paddingRight: activePanel ? 450 : 0 }}
            >
                {model && formData && (
                    <DocumentForm
                        model={model}
                        document={formData}
                        onUpdateForm={setForm}
                        onChange={handleSourceChange}
                        readOnly={!currentPrivileges.includes('edit')}
                        allowValidationErrors={
                            model.workflow.currentNode.allowValidationErrors
                        }
                    />
                )}

                <DocumentPanel
                    title="Comments"
                    open={activePanel == 'comments'}
                    onClose={closePanel}
                >
                    <DocumentComments
                        comments={comments}
                        saveComment={handleSaveComment}
                        resolveComment={resolveComment}
                    />
                </DocumentPanel>

                <DocumentPanel
                    title="History"
                    open={activePanel == 'history'}
                    onClose={closePanel}
                >
                    <DocumentHistory
                        history={history}
                        onVersionChange={loadDocumentVersion}
                        onJSONDiffChange={toggleJsonDiffer}
                        showJSONView={diffModalOpen}
                    />
                </DocumentPanel>

                <DocumentPanel
                    title="JSONEditor"
                    open={activePanel == 'source'}
                    onClose={closePanel}
                >
                    <SourceDialog
                        source={formData}
                        title={documentTitle}
                        onChange={handleSourceChange}
                    />
                </DocumentPanel>

                <DocumentPanel
                    onClose={closePanel}
                    open={
                        activePanel == 'workflow' &&
                        model.name?.toLowerCase() === 'workflows'
                    }
                    title="Workflow"
                >
                    <DocumentWorkflow workflow={formData?.doc} />
                </DocumentPanel>
            </div>

            <FormActions
                privileges={currentPrivileges}
                form={form}
                formData={formData}
                onSave={saveDocument}
                onUpdateState={updateDocumentState}
                actions={model.workflow.currentEdges}
                showActions={formData.targetStates?.length > 0}
                confirmUnsavedChanges={true}
                allowValidationErrors={
                    model.workflow.currentNode.allowValidationErrors
                }
                largeModel={largeModel}
                onDirtyChange={setIsFormDirty}
                TrailingContent={
                    hasOtherCollaborators ? (
                        <CollaboratorAvatars
                            collaborators={collaborators}
                            currentUid={currentUid}
                        />
                    ) : null
                }
            />
        </div>
    )
}

export async function getServerSideProps(ctx: NextPageContext) {
    const { documentTitle, modelName } = ctx.query
    const { req, res } = ctx
    const session = await getServerSession(req, res)

    const [pageDocumentError, pageDocument] = await getDocument(
        decodeURIComponent(documentTitle.toString()),
        decodeURIComponent(modelName.toString()),
        session.user
    )

    // No point in displaying the page if our core resource has errored or is missing.
    if (pageDocumentError) {
        return { notFound: true }
    }

    // TODO: handle an error retrieving the model
    const [_modelError, modelWithWorkflow] = await getModelWithWorkflow(
        modelName.toString(),
        pageDocument['x-meditor'].state,
        { populateMacroTemplates: true }
    )

    const [commentsError, comments] = await getCommentsForDocument(
        decodeURIComponent(documentTitle.toString()),
        decodeURIComponent(modelName.toString())
    )

    const [documentHistoryError, documentHistory] = await getDocumentHistory(
        decodeURIComponent(documentTitle.toString()),
        decodeURIComponent(modelName.toString())
    )

    const currentPrivileges = privilegesForModelAndWorkflowNode(
        session.user,
        modelName.toString(),
        modelWithWorkflow.workflow.currentNode
    )

    const props = {
        comments: !!commentsError ? null : treeify(comments),
        pageDocument: adaptDocumentToLegacyDocument(pageDocument),
        documentHistory: !!documentHistoryError ? null : documentHistory,
        model: modelWithWorkflow,
        currentPrivileges,
        currentUid: session?.user?.uid ?? '',
    }

    return { props }
}

export default EditDocumentPage
