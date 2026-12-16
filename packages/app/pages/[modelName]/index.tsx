import PageTitle from '../../components/page-title'
import SearchBar from '../../components/search/search-bar'
import SearchList from '../../components/search/search-list'
import { getServerSession } from '../../auth/user'
import { canAcknowledgeModelConflicts } from '../../auth/utilities'
import {
    fetchModelCollaborationSummary,
    POSSIBLE_COLLISION_FILTER,
} from '../../collaboration/http'
import {
    getModelPresence,
    getUnresolvedModelConflicts,
} from '../../collaboration/service'
import type {
    CollaboratorPresence,
    DocumentConflict,
} from '../../collaboration/types'
import { getDocumentsForModel } from '../../documents/service'
import { getModels, getModelWithWorkflow } from '../../models/service'
import { NotFound } from 'http-errors'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/router'
import type { NextPageContext } from 'next'
import type { ParsedUrlQuery } from 'querystring'
import type { Document } from '../../documents/types'
import type {
    DocumentsSearchOptions,
    Model,
    ModelWithWorkflow,
} from '../../models/types'

function getSearchOptionsFromParams(query: ParsedUrlQuery): DocumentsSearchOptions {
    return {
        filter: query.filter?.toString() || '',
        sort: query.sort?.toString() || '',
        searchTerm: query.searchTerm?.toString() || '',
    }
}

function getParamsFromSearchOptions(
    searchOptions: DocumentsSearchOptions
): URLSearchParams {
    // remove empty items so we don't pollute the URL with empty params
    const usedSearchOptions = Object.fromEntries(
        Object.entries(searchOptions).filter(([_, v]) => v != null && v != '')
    )

    return new URLSearchParams({ ...usedSearchOptions })
}

const COLLABORATION_REFRESH_MS = 30_000

interface ModelPageProps {
    model: ModelWithWorkflow
    allModels: Model[]
    documents: Document[]
    initialPresence: CollaboratorPresence[]
    initialConflicts: DocumentConflict[]
    currentUid: string
    canAcknowledgeConflicts: boolean
}

function groupByDocumentTitle<T extends { documentTitle: string }>(
    items: T[]
): Record<string, T[]> {
    const grouped: Record<string, T[]> = {}

    for (const item of items) {
        if (!grouped[item.documentTitle]) {
            grouped[item.documentTitle] = []
        }
        grouped[item.documentTitle].push(item)
    }

    return grouped
}

/**
 * renders the model page with the model's documents in a searchable/filterable list
 */
const ModelPage = ({
    model,
    allModels,
    documents,
    initialPresence = [],
    initialConflicts = [],
    currentUid = '',
    canAcknowledgeConflicts = false,
}: ModelPageProps) => {
    const router = useRouter()
    const modelName = router.query.modelName as string
    const [searchOptions, setSearchOptions] = useState<DocumentsSearchOptions>(
        getSearchOptionsFromParams(router.query)
    )
    const [presence, setPresence] = useState<CollaboratorPresence[]>(initialPresence)
    const [conflicts, setConflicts] = useState<DocumentConflict[]>(initialConflicts)

    useEffect(() => {
        setPresence(initialPresence)
        setConflicts(initialConflicts)
    }, [modelName, initialPresence, initialConflicts])

    const refreshCollaborationSummary = useCallback(() => {
        if (!currentUid || !model?.name) {
            return
        }

        void fetchModelCollaborationSummary(model.name).then(([error, summary]) => {
            if (!error && summary) {
                setPresence(summary.presence)
                setConflicts(summary.conflicts)
            }
        })
    }, [currentUid, model?.name])

    // Keep list-view avatars and collision badges fresh when returning to the tab
    // or while keeping the model list open, without opening an SSE stream per model.
    useEffect(() => {
        if (!currentUid || !model?.name || typeof window === 'undefined') {
            return
        }

        const handleFocus = () => refreshCollaborationSummary()
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                refreshCollaborationSummary()
            }
        }

        window.addEventListener('focus', handleFocus)
        document.addEventListener('visibilitychange', handleVisibilityChange)

        const intervalId = window.setInterval(() => {
            if (document.visibilityState === 'visible') {
                refreshCollaborationSummary()
            }
        }, COLLABORATION_REFRESH_MS)

        return () => {
            window.removeEventListener('focus', handleFocus)
            document.removeEventListener('visibilitychange', handleVisibilityChange)
            window.clearInterval(intervalId)
        }
    }, [currentUid, model?.name, refreshCollaborationSummary])

    const presenceByTitle = useMemo(() => groupByDocumentTitle(presence), [presence])
    const conflictsByTitle = useMemo(
        () => groupByDocumentTitle(conflicts),
        [conflicts]
    )

    const isFirstRun = useRef(true)
    useEffect(() => {
        if (isFirstRun.current) {
            isFirstRun.current = false
            return
        }

        refetchDocuments(searchOptions)
    }, [searchOptions])

    async function refetchDocuments(searchOptions: DocumentsSearchOptions) {
        const queryParams = getParamsFromSearchOptions(searchOptions).toString()

        router.push(`/${modelName}${queryParams && '?' + queryParams}`)
    }

    function addNewDocument() {
        router.push('/[modelName]/new', `/${modelName}/new`)
    }

    function handleSortChange(newSort) {
        if (newSort == searchOptions.sort) return // don't update state if sort hasn't changed

        setSearchOptions({
            ...searchOptions,
            sort: newSort,
        })
    }

    function handleFilterChange(newFilter) {
        if (newFilter == searchOptions.filter) return // don't update filter if it hasn't changed

        setSearchOptions({
            ...searchOptions,
            filter: newFilter,
        })
    }

    function handleSearchChange(newSearchTerm: string) {
        if (newSearchTerm == searchOptions.searchTerm) return // don't update state if search term hasn't changed

        setSearchOptions({
            ...searchOptions,
            searchTerm: newSearchTerm,
        })
    }

    return (
        <div>
            <PageTitle title={modelName} />

            <SearchBar
                allModels={allModels}
                model={model}
                modelName={modelName}
                initialInput={searchOptions.searchTerm}
                onInput={handleSearchChange}
            />

            <div className="my-4">
                {documents === null ? (
                    <p className="text-center py-4 text-danger">
                        mEditor had an error getting documents for{' '}
                        {model?.name || 'this model'}. Please verify that your{' '}
                        <a
                            target="_blank"
                            rel="noopener noreferrer"
                            href="https://en.wikipedia.org/wiki/Query_string"
                        >
                            query parameters
                        </a>{' '}
                        are correct and try refreshing the page. mEditor has recorded
                        the error, but you can still leave feedback using the link at
                        the top of the page.
                    </p>
                ) : (
                    <SearchList
                        documents={documents.map(document => ({
                            ...document,
                            ...document['x-meditor'], // bring x-meditor properties up a level
                        }))}
                        model={model}
                        onAddNew={addNewDocument}
                        onRefreshList={() => {
                            refetchDocuments(searchOptions) // refetch using current search options
                        }}
                        searchOptions={searchOptions}
                        onSortChange={handleSortChange}
                        onFilterChange={handleFilterChange}
                        presenceByTitle={presenceByTitle}
                        conflictsByTitle={conflictsByTitle}
                        currentUid={currentUid}
                        canFilterCollisions={canAcknowledgeConflicts}
                    />
                )}
            </div>
        </div>
    )
}

export async function getServerSideProps(ctx: NextPageContext) {
    const modelName = ctx.query.modelName.toString()

    const [_modelsError, allModels] = await getModels() // TODO: handle getModels error?
    const [modelError, model] = await getModelWithWorkflow(modelName)

    if (modelError instanceof NotFound) {
        return {
            notFound: true,
        }
    }

    const searchOptions = getSearchOptionsFromParams(ctx.query)
    const session = await getServerSession(ctx.req, ctx.res)
    const currentUid = session?.user?.uid ?? ''
    const canAcknowledgeConflicts = canAcknowledgeModelConflicts(session?.user, model)

    // Only expose active collaborator presence and unresolved conflicts to signed-in users.
    const [[presenceError, initialPresence], [conflictsError, initialConflicts]] =
        currentUid
            ? await Promise.all([
                  getModelPresence({ modelName: model.name }),
                  getUnresolvedModelConflicts({ modelName: model.name }),
              ])
            : [
                  [null, []],
                  [null, []],
              ]

    const safeInitialConflicts =
        !conflictsError && initialConflicts ? initialConflicts : []
    const isCollisionFilter = searchOptions.filter === POSSIBLE_COLLISION_FILTER

    // `collaboration:possible-collision` is a pseudo-state resolved against
    // `collaboration-conflicts`, not an `x-meditor.state` field in MongoDB.
    const dbSearchOptions = isCollisionFilter
        ? { ...searchOptions, filter: '' }
        : searchOptions

    // fetch documents, applying search, filter, or sort
    const [documentsError, fetchedDocuments] = await getDocumentsForModel(
        modelName,
        dbSearchOptions
    )

    let filteredDocuments = fetchedDocuments
    if (!documentsError && fetchedDocuments && isCollisionFilter) {
        if (canAcknowledgeConflicts) {
            const conflictingTitles = new Set(
                safeInitialConflicts.map(conflict => conflict.documentTitle)
            )
            filteredDocuments = fetchedDocuments.filter(doc =>
                conflictingTitles.has(doc.title)
            )
        }
    }

    const props = {
        allModels,
        model,
        documents: !!documentsError ? null : filteredDocuments,
        initialPresence: !presenceError && initialPresence ? initialPresence : [],
        initialConflicts: safeInitialConflicts,
        currentUid,
        canAcknowledgeConflicts,
    }

    return { props }
}

export default ModelPage
