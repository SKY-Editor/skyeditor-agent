/**
 * Agent 权限模式（对齐 DeepSeekHarness）
 *   - read-only        仅可查看：需绑定并激活一个已打开的 Scratch 项目，只能读取该项目内容
 *   - workspace-write  工作区内修改：需绑定并激活一个已打开的 Scratch 项目，可读取并修改该项目内容
 *   - full             完全权限：无需绑定 Scratch 项目，可自由查看/修改/调用编辑器内所有内容
 *
 * 权限校验只依赖 session 绑定的 Agent 工作区项目（含绑定的 Scratch 项目）与编辑器当前激活项目，
 * 不信任模型输入的项目的 id；内核在每次能力调用与工具列表生成前统一判定。
 */

export const PERMISSION_MODES = Object.freeze([
    {
        id: 'read-only',
        label: '仅可查看',
        shortLabel: '仅可查看',
        description: '需要绑定一个已打开的 Scratch 项目；只读该项目内容，不能做任何修改。',
        requiresBinding: true
    },
    {
        id: 'workspace-write',
        label: '工作区内修改',
        shortLabel: '工作区内修改',
        description: '需要绑定一个已打开的 Scratch 项目；可查看并修改该项目内容，不能改其他项目或编辑器设置。',
        requiresBinding: true
    },
    {
        id: 'full',
        label: '完全权限',
        shortLabel: '完全权限',
        description: '无需绑定 Scratch 项目；可自由查看、修改并调用编辑器内所有内容与功能。',
        requiresBinding: false
    }
]);

export const DEFAULT_PERMISSION_MODE = 'workspace-write';

const MODE_MAP = new Map(PERMISSION_MODES.map(mode => [mode.id, mode]));

export const normalizePermissionMode = value => {
    const raw = String(value == null ? '' : value).trim();
    if (MODE_MAP.has(raw)) return raw;
    if (raw === 'readonly' || raw === 'read' || raw === 'view') return 'read-only';
    if (raw === 'workspace' || raw === 'workspace_write' || raw === 'write') return 'workspace-write';
    if (raw === 'all' || raw === 'unrestricted') return 'full';
    return DEFAULT_PERMISSION_MODE;
};

export const getPermissionMode = value => MODE_MAP.get(normalizePermissionMode(value));

export const describePermissionMode = value => getPermissionMode(value).label;

/** 受限模式允许读取的能力域；写入仅允许 source.writeTarget / source.undo */
const READ_DOMAINS = new Set(['project', 'source', 'file', 'runtime']);
const PROJECT_WRITE_CAPABILITIES = new Set(['source.writeTarget', 'source.undo']);

/**
 * 把 Agent 工作区项目绑定与编辑器当前激活项目整理成策略对象
 * @param {{mode?: string, workspaceProject?: object|null, boundScratchProject?: object|null, activeScratchProject?: object|null}} input
 */
export const createPermissionPolicy = ({
    mode = DEFAULT_PERMISSION_MODE,
    workspaceProject = null,
    boundScratchProject = null,
    activeScratchProject = null
} = {}) => {
    const normalizedMode = normalizePermissionMode(mode);
    const bound = boundScratchProject && boundScratchProject.id ? {
        id: String(boundScratchProject.id),
        title: String(boundScratchProject.title || '')
    } : null;
    const active = activeScratchProject && activeScratchProject.id ? {
        id: String(activeScratchProject.id),
        title: String(activeScratchProject.title || '')
    } : null;
    return {
        mode: normalizedMode,
        workspaceProjectId: workspaceProject && workspaceProject.id ? String(workspaceProject.id) : '',
        workspaceProjectName: workspaceProject && workspaceProject.name ? String(workspaceProject.name) : '',
        boundScratchProject: bound,
        activeScratchProject: active
    };
};

/**
 * 判断一次能力调用是否被权限模式允许
 * @param {object|null} policy createPermissionPolicy 的输出；null 表示不启用权限门禁（测试/兼容）
 * @param {{id?: string, capabilityId?: string, domain?: string, risk?: string}} capability
 * @returns {{allowed: boolean, code?: string, message?: string}}
 */
export const evaluatePermission = (policy, capability = {}) => {
    if (!policy) return {allowed: true};
    const mode = normalizePermissionMode(policy.mode);
    const meta = getPermissionMode(mode);
    if (mode === 'full') return {allowed: true};

    const capabilityId = String(capability.capabilityId || capability.id || '');
    const domain = String(capability.domain || '');
    const risk = String(capability.risk || 'read');

    // 向用户提问只是获取输入，不触碰编辑器或项目数据，任何权限模式下都允许
    if (capabilityId === 'ui.ask') return {allowed: true};

    // R34：基础工具（utility.*）只读写自身状态 / 公开数据，不触碰编辑器与 Scratch 项目，
    // 任何权限模式下都无需绑定项目即可使用（含只读模式）。
    // R46：第三方插件工具（plugin.*）由用户在插件页显式安装并启用，同样不绑定 Scratch 项目。
    if (domain === 'utility' || domain === 'plugin') return {allowed: true};

    if (!policy.boundScratchProject || !policy.boundScratchProject.id) {
        return {
            allowed: false,
            code: 'E_PERMISSION_DENIED',
            message: `当前权限为「${meta.label}」，需要先为该 Agent 项目绑定一个已打开的 Scratch 项目；也可以切换为「完全权限」。`
        };
    }
    const boundId = String(policy.boundScratchProject.id);
    const boundTitle = policy.boundScratchProject.title || boundId;
    const activeId = policy.activeScratchProject && policy.activeScratchProject.id
        ? String(policy.activeScratchProject.id)
        : '';
    if (!activeId || activeId !== boundId) {
        return {
            allowed: false,
            code: 'E_PERMISSION_DENIED',
            message: `当前权限为「${meta.label}」，但绑定的 Scratch 项目「${boundTitle}」当前未在编辑器中激活；请切换到该项目，或改用「完全权限」。`
        };
    }

    if (domain === 'editor' || domain === 'ui') {
        return {
            allowed: false,
            code: 'E_PERMISSION_DENIED',
            message: `当前权限为「${meta.label}」，不能调用编辑器设置或全局功能（${capabilityId || domain}）；需要时请切换为「完全权限」。`
        };
    }

    if (risk === 'read') {
        if (READ_DOMAINS.has(domain)) return {allowed: true};
        return {
            allowed: false,
            code: 'E_PERMISSION_DENIED',
            message: `当前权限为「${meta.label}」，不允许读取项目外内容（${capabilityId}）。`
        };
    }

    if (mode === 'read-only') {
        return {
            allowed: false,
            code: 'E_PERMISSION_DENIED',
            message: `当前权限为「仅可查看」，不能修改项目内容（${capabilityId}）；需要修改时请切换为「工作区内修改」或「完全权限」。`
        };
    }

    if (domain === 'source' && PROJECT_WRITE_CAPABILITIES.has(capabilityId)) {
        return {allowed: true};
    }

    return {
        allowed: false,
        code: 'E_PERMISSION_DENIED',
        message: `当前权限为「工作区内修改」，只能修改绑定 Scratch 项目的内容（${capabilityId} 不在允许范围内）；需要更多权限请切换为「完全权限」。`
    };
};