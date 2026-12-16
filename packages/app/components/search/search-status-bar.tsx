import Alert from 'react-bootstrap/Alert'
import Button from 'react-bootstrap/Button'
import pickby from 'lodash.pickby'
import SearchFilter from './search-filter'
import styles from './search-status-bar.module.css'
import { MdAdd } from 'react-icons/md'
import { privilegesForModelAndWorkflowNode, rolesForModel } from 'auth/utilities'
import { POSSIBLE_COLLISION_FILTER } from '../../collaboration/http'
import { useRouter } from 'next/router'
import { useSession } from 'next-auth/react'

const SearchStatusBar = ({
    model,
    currentPage,
    itemsPerPage,
    totalDocumentCount = 0,
    onAddNew,
    searchOptions,
    onFilterChange,
    canFilterCollisions = false,
    collisionDocumentCount = 0,
}) => {
    const { data: session, status } = useSession()
    const offset = currentPage * itemsPerPage
    const router = useRouter()
    const { modelName } = router.query

    const schema = JSON.parse(model?.schema || '{}')
    const layout = JSON.parse(model?.uiSchema || model?.layout || '{}')

    const states =
        model.workflow.nodes
            ?.filter(node => node.id !== 'Init' && node.id !== 'Deleted')
            .map(node => node.id)
            .sort() || []

    // find fields in the layout that are marked as filters
    let filterFields = {}

    try {
        filterFields = pickby(layout, field => 'ui:filter' in field)
    } catch (err) {}

    // retrieve the schema information for the field
    Object.keys(filterFields).forEach(field => {
        filterFields[field].schema = schema?.properties?.[field]
    })

    const currentPrivileges = privilegesForModelAndWorkflowNode(
        session?.user,
        modelName.toString(),
        model.workflow.currentNode
    )

    const currentEdges =
        model.workflow.currentEdges?.filter(async edge => {
            return rolesForModel(session?.user, modelName.toString()).includes(
                edge.role
            )
        }) || []

    const hasActiveFilter = Boolean(searchOptions?.filter)

    return (
        <>
            <div className={styles.container}>
                <div className={styles.count}>
                    {totalDocumentCount > 0 ? (
                        <>
                            Showing {offset + 1} -{' '}
                            {offset + itemsPerPage > totalDocumentCount
                                ? totalDocumentCount
                                : offset + itemsPerPage}{' '}
                            of {totalDocumentCount} {modelName} documents
                        </>
                    ) : (
                        <>0 {modelName} documents</>
                    )}
                </div>

                <div className={styles.actions}>
                    {Object.keys(filterFields).map(field => (
                        <SearchFilter
                            key={field}
                            label={field}
                            field={filterFields[field]}
                            value={searchOptions?.filters?.[field] || ''}
                            onChange={(field, value) => onFilterChange(field, value)}
                        />
                    ))}

                    <div className={styles.action}>
                        <label>
                            Filter by:
                            <select
                                className={`form-control ${styles.filterSelect}`}
                                value={searchOptions.filter}
                                onChange={e => onFilterChange(e.target.value)}
                            >
                                <option value="">Show All States</option>

                                {states.map(state => (
                                    <option key={state} value={`state:"${state}"`}>
                                        {state}
                                    </option>
                                ))}

                                {canFilterCollisions && (
                                    <option value={POSSIBLE_COLLISION_FILTER}>
                                        {'\u26A0\uFE0F'} Possible Collision
                                        {collisionDocumentCount > 0
                                            ? ` (${collisionDocumentCount})`
                                            : ''}
                                    </option>
                                )}
                            </select>
                        </label>
                    </div>

                    {currentPrivileges.includes('create') &&
                        currentEdges.length > 0 && (
                            <div className={styles.action}>
                                <Button variant="secondary" onClick={onAddNew}>
                                    <MdAdd />
                                    {currentEdges[0].label}
                                </Button>
                            </div>
                        )}
                </div>
            </div>

            {totalDocumentCount === 0 && (
                <Alert variant="info" className="mt-3">
                    {hasActiveFilter
                        ? 'No documents match the current filter.'
                        : 'No documents found.'}
                </Alert>
            )}
        </>
    )
}

export default SearchStatusBar
