/**
 * Project Provider（L1）
 * 读取项目概览与工作区顶层结构；只保留摘要字段，避免把整棵树塞进上下文。
 */
const pruneNode = (node, depth) => {
    if (!node || typeof node !== 'object') return null;
    const output = {
        name: node.name || '',
        kind: node.kind || 'file'
    };
    const children = Array.isArray(node.children) ? node.children : [];
    if (children.length > 0) output.childCount = children.length;
    if (depth > 0 && children.length > 0) {
        output.children = children.map(child => pruneNode(child, depth - 1));
    }
    return output;
};

export const createProjectProvider = ({kernel, workspaceDepth = 1} = {}) => ({
    id: 'project',
    priority: 10,
    supports: () => true,
    collect: async () => {
        if (!kernel || typeof kernel.invoke !== 'function') {
            return [{
                id: 'project:snapshot',
                layer: 'L1',
                source: 'project-provider',
                revision: '0',
                content: {available: false, error: {code: 'E_HOST_UNAVAILABLE', message: '没有可用的 Kernel'}}
            }];
        }
        const [overview, workspace] = await Promise.all([
            kernel.invoke('project.getOverview', {}),
            kernel.invoke('file.getWorkspace', {depth: workspaceDepth})
        ]);
        const revision = kernel.getRevision();
        const project = overview && overview.ok
            ? overview.data
            : {available: false, error: (overview && overview.error) || {code: 'E_INVOKE_FAILED', message: '读取项目失败'}};
        const tree = workspace && workspace.ok
            ? pruneNode(workspace.data, workspaceDepth)
            : {available: false, error: (workspace && workspace.error) || {code: 'E_INVOKE_FAILED', message: '读取工作区失败'}};

        return [{
            id: 'project:snapshot',
            layer: 'L1',
            source: 'project-provider',
            revision: String(revision),
            content: {
                project,
                workspace: tree
            }
        }];
    }
});
