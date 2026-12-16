import { onlyUnique } from 'utils/array'
import { User } from 'declarations'
import type { ModelWithWorkflow } from 'models/types'
import { WorkflowNode } from 'workflows/types'

export function rolesForModel(
    user: User | undefined,
    modelName: string
): Array<string> {
    return (user?.roles ?? [])
        .filter(role => role.model === modelName) // only get roles for the requested model name
        .map(role => role.role) // retrieve the role name
        .filter(onlyUnique)
}

/**
 * Returns true when the user currently holds a write (`edit`/`create`) or
 * workflow-transition role on `model`, excluding read-only and comment-only users
 * as well as users whose roles on the model have been revoked.
 */
export function canAcknowledgeModelConflicts(
    user: User | undefined,
    model: Pick<ModelWithWorkflow, 'name' | 'workflow'> | undefined
): boolean {
    if (!user || !model?.workflow) {
        return false
    }

    const userRoles = new Set(rolesForModel(user, model.name))
    if (!userRoles.size) {
        return false
    }

    const hasWritePrivilege = (model.workflow.nodes ?? []).some(node =>
        (node.privileges ?? []).some(
            entry =>
                userRoles.has(entry.role) &&
                (entry.privilege ?? []).some(
                    privilege => privilege === 'edit' || privilege === 'create'
                )
        )
    )

    if (hasWritePrivilege) {
        return true
    }

    return (model.workflow.edges ?? []).some(edge => userRoles.has(edge.role))
}

export function privilegesForModelAndWorkflowNode(
    user: User | undefined,
    modelName: string,
    node: WorkflowNode
) {
    if (!user || !node?.privileges) {
        return []
    }

    let privileges = []
    let roles = rolesForModel(user, modelName)

    roles.forEach(role => {
        privileges = privileges.concat(
            node.privileges
                // only retrieve privilege matching the current role (ex. Author)
                .filter(nodePrivilege => nodePrivilege.role == role)
                // return a list of privileges for the current role (ex. ["edit", "comment"])
                .reduce(
                    (nodePrivileges, nodePrivilege) =>
                        nodePrivileges.concat(nodePrivilege.privilege),
                    []
                )
        )
    })

    return privileges
}
