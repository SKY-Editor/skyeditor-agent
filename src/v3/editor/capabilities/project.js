/**
 * project.* —— 项目信息读取（只读，全部通过编辑器 Host API 获取真实数据）
 *
 * 覆盖：项目总览 / 角色与舞台列表 / 单个目标详情（造型、声音、变量、列表）/
 *       全局与局部变量值 / 舞台状态 / 已加载扩展。
 * Host 未接入时返回 E_HOST_UNAVAILABLE，而不是伪造数据。
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';

const readProjectApi = (ctx, method) => {
    const host = ctx && ctx.host;
    if (!host || !host.project || typeof host.project[method] !== 'function') {
        throw new AgentError(
            ERROR_CODES.HOST_UNAVAILABLE,
            `当前宿主没有接入项目数据，无法调用 project.${method}`,
            {capability: `project.${method}`}
        );
    }
    return host.project[method];
};

const makeReadCapability = ({id, title, description, inputSchema, handler}) => ({
    id,
    domain: 'project',
    title,
    description,
    inputSchema,
    outputSchema: {type: 'object'},
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler
});

export const projectGetOverview = makeReadCapability({
    id: 'project.getOverview',
    title: '项目总览',
    description: '读取当前作品的名称、舞台/角色数量、积木数量、素材数量。只读，不修改项目。',
    inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
    },
    handler: async (input, ctx) => {
        const getOverview = readProjectApi(ctx, 'getOverview');
        const overview = await getOverview();
        return {
            ok: true,
            data: overview || {
                available: false,
                name: '',
                targetCount: 0,
                blockCount: 0
            }
        };
    }
});

export const projectListTargets = makeReadCapability({
    id: 'project.listTargets',
    title: '列出角色与舞台',
    description: '通过编辑器 API 获取项目中所有舞台与角色的信息（id、名称、可见性、坐标、大小、方向、造型/声音/积木/脚本/变量数量与当前编辑目标）。只读。',
    inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
    },
    handler: async (input, ctx) => {
        const listTargets = readProjectApi(ctx, 'listTargets');
        const data = await listTargets();
        return {ok: true, data: data || {available: false, targets: []}};
    }
});

export const projectGetTarget = makeReadCapability({
    id: 'project.getTarget',
    title: '读取单个角色/舞台详情',
    description: '通过编辑器 API 读取指定角色（不传 targetId 时默认当前编辑目标，舞台用舞台 targetId）的详细信息：属性、造型列表、声音列表、全局与局部变量/列表的值。积木源码请用 source.readTarget。只读。',
    inputSchema: {
        type: 'object',
        properties: {
            targetId: {type: 'string', description: '角色/舞台的 targetId；不传则读取当前编辑目标'}
        },
        additionalProperties: false
    },
    handler: async (input, ctx) => {
        const getTarget = readProjectApi(ctx, 'getTarget');
        const data = await getTarget({targetId: input && input.targetId});
        return {ok: true, data: data ? {found: true, ...data} : {found: false}};
    }
});

export const projectGetVariables = makeReadCapability({
    id: 'project.getVariables',
    title: '读取变量与列表',
    description: '通过编辑器 API 读取变量与列表的当前真实值。默认读取舞台全局变量/列表；传 targetId 时同时包含该角色的局部变量/列表，scope 标明 global 或 local。只读。',
    inputSchema: {
        type: 'object',
        properties: {
            targetId: {type: 'string', description: '可选：要附加读取局部变量的角色 targetId'},
            includeGlobals: {type: 'boolean', description: '是否包含舞台全局变量，默认 true'}
        },
        additionalProperties: false
    },
    handler: async (input, ctx) => {
        const getVariables = readProjectApi(ctx, 'getVariables');
        const data = await getVariables({
            targetId: input && input.targetId,
            includeGlobals: input && input.includeGlobals !== false
        });
        return {ok: true, data: data || {available: false, variables: [], lists: []}};
    }
});

export const projectGetStage = makeReadCapability({
    id: 'project.getStage',
    title: '读取舞台状态',
    description: '通过编辑器 API 读取舞台尺寸、背景列表与当前背景、角色数量、运行状态、节奏与音量等舞台信息。只读。',
    inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
    },
    handler: async (input, ctx) => {
        const getStage = readProjectApi(ctx, 'getStage');
        const data = await getStage();
        return {ok: true, data: data || {available: false}};
    }
});

export const projectGetExtensions = makeReadCapability({
    id: 'project.getExtensions',
    title: '读取已加载扩展',
    description: '通过编辑器 API 列出当前项目已加载的 Scratch 扩展 ID。只读。',
    inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
    },
    handler: async (input, ctx) => {
        const getExtensions = readProjectApi(ctx, 'getExtensions');
        const data = await getExtensions();
        return {ok: true, data: data || {available: false, extensions: []}};
    }
});

const PROJECT_KIND_LABELS = {
    '2d': 'Scratch 2D 项目',
    '3d': '3D 项目',
    'sky3d': 'SKY 3D 混合项目'
};

const normalizeProjectKind = value => {
    const raw = String(value === undefined || value === null ? '' : value).trim().toLowerCase();
    if (!raw || raw === '2d' || raw === 'scratch' || raw === 'scratch2d' || raw === 'scratch-2d' || raw === '2d项目' || raw === '2d 项目') {
        return '2d';
    }
    if (raw === '3d' || raw === 'three' || raw === 'three3d' || raw === '3d项目' || raw === '3d 项目') return '3d';
    if (raw === 'sky3d' || raw === 'sky-3d' || raw === 'sky 3d' || raw === 'hybrid' || raw === 'mixed' ||
        raw.includes('混合')) {
        return 'sky3d';
    }
    return null;
};

const requireEditorMethod = (ctx, method) => {
    const host = ctx && ctx.host;
    if (!host || !host.editor || typeof host.editor[method] !== 'function') {
        throw new AgentError(
            ERROR_CODES.HOST_UNAVAILABLE,
            `当前宿主没有接入编辑器项目接口，无法调用 ${method}`,
            {capability: `project.${method}`}
        );
    }
    return host.editor[method];
};

export const projectCreate = {
    id: 'project.create',
    domain: 'project',
    title: '新建项目',
    description: '直接让 SKYEditor 新建并打开一个项目（新标签页）。type 可选：2d = Scratch 2D 项目（默认）、3d = 3D 项目、sky3d = SKY 3D 混合项目（3D 引擎管内容 + 原版 Scratch 管界面）。用户指定了项目名称或类型时必须严格按用户指定值传入。成功后返回项目信息和一张项目卡片（含「打开项目」「在文件管理器中打开」按钮）。',
    inputSchema: {
        type: 'object',
        properties: {
            name: {type: 'string', maxLength: 200},
            type: {
                type: 'string',
                description: '项目类型：2d（Scratch 项目）/ 3d（3D 项目）/ sky3d（SKY 3D 混合项目）'
            }
        },
        additionalProperties: false
    },
    outputSchema: {type: 'object'},
    // 新建独立项目不影响当前项目数据修订号，也无需读取当前源码；按只读动作走权限，
    // 宿主编辑器内部会做 busy / 项目模板校验。
    risk: 'read',
    requiresConfirm: false,
    events: ['ui.rendered'],
    handler: async (input, ctx) => {
        const type = normalizeProjectKind(input && input.type);
        if (!type) {
            throw new AgentError(
                ERROR_CODES.INPUT_INVALID,
                `不支持的项目类型：${input && input.type}（可用：2d / 3d / sky3d）`,
                {capability: 'project.create'}
            );
        }
        const createProject = requireEditorMethod(ctx, 'createProject');
        const created = await createProject({
            name: input && typeof input.name === 'string' ? input.name : '',
            type
        });
        // 编辑器 API 统一返回 {ok, value, message}；兼容直接返回扁平结果 {ok, id, title, kind} 的宿主
        const payload = created && created.value && typeof created.value === 'object'
            ? created.value
            : (created && created.data && typeof created.data === 'object' ? created.data : created);
        if (!payload || payload.ok === false) {
            throw new AgentError(
                ERROR_CODES.EDITOR_ACTION_FAILED,
                (payload && payload.error) || (created && created.error) || '新建项目失败',
                {capability: 'project.create', type}
            );
        }
        const id = payload.id || '';
        const title = payload.title || '未命名项目';
        const kind = payload.kind || type;
        const typeLabel = payload.typeLabel || PROJECT_KIND_LABELS[kind] || PROJECT_KIND_LABELS['2d'];
        const card = {
            type: 'project-card',
            id: `project-card-${id || Date.now().toString(36)}`,
            title: `已新建项目「${title}」`,
            props: {
                projectId: id,
                projectName: title,
                projectType: kind,
                typeLabel,
                description: `${typeLabel} · 已在新标签页打开`
            },
            actions: [
                {
                    id: 'open',
                    label: '打开项目',
                    capability: 'project.open',
                    input: {projectId: id},
                    variant: 'primary'
                },
                {
                    id: 'reveal',
                    label: '在文件管理器中打开',
                    capability: 'project.revealFile',
                    input: {projectId: id},
                    variant: 'secondary'
                }
            ]
        };
        return {
            ok: true,
            data: {
                id,
                title,
                type: kind,
                typeLabel,
                created: true,
                message: `已新建${typeLabel}「${title}」并切换到该标签`
            },
            ui: card,
            events: ['ui.rendered']
        };
    }
};

export const projectOpen = {
    id: 'project.open',
    domain: 'project',
    title: '打开（跳转到）项目',
    description: '把 SKYEditor 切换到已经打开的指定项目标签页。通常由项目卡片里的「打开项目」按钮调用。',
    inputSchema: {
        type: 'object',
        required: ['projectId'],
        properties: {
            projectId: {type: 'string', minLength: 1, maxLength: 200}
        },
        additionalProperties: false
    },
    outputSchema: {type: 'object'},
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const activateProject = requireEditorMethod(ctx, 'activateProject');
        const result = activateProject(input.projectId);
        if (!result || result.ok === false) {
            throw new AgentError(
                ERROR_CODES.EDITOR_ACTION_FAILED,
                (result && result.error) || '跳转到项目失败（标签可能已被关闭）',
                {capability: 'project.open', projectId: input.projectId}
            );
        }
        return {
            ok: true,
            data: {
                projectId: input.projectId,
                opened: true,
                message: result.message || '已切换到该项目'
            }
        };
    }
};

export const projectRevealFile = {
    id: 'project.revealFile',
    domain: 'project',
    title: '在文件管理器中打开项目文件位置',
    description: '打开 SKYEditor 文件管理器并定位到指定项目的项目文件（如 /项目名.js）。通常由项目卡片里的「在文件管理器中打开」按钮调用。',
    inputSchema: {
        type: 'object',
        required: ['projectId'],
        properties: {
            projectId: {type: 'string', minLength: 1, maxLength: 200},
            nodeId: {type: 'string', maxLength: 1024}
        },
        additionalProperties: false
    },
    outputSchema: {type: 'object'},
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const revealProjectInFileManager = requireEditorMethod(ctx, 'revealProjectInFileManager');
        const result = await revealProjectInFileManager({
            projectId: input.projectId,
            ...(input.nodeId ? {nodeId: input.nodeId} : {})
        });
        if (!result || result.ok === false) {
            throw new AgentError(
                ERROR_CODES.EDITOR_ACTION_FAILED,
                (result && result.error) || '无法在文件管理器中定位该项目（标签可能已被关闭）',
                {capability: 'project.revealFile', projectId: input.projectId}
            );
        }
        return {
            ok: true,
            data: {
                projectId: input.projectId,
                revealed: true,
                nodeId: result.value && result.value.nodeId ? result.value.nodeId : '',
                message: result.message || '已在文件管理器中打开项目文件位置'
            }
        };
    }
};

export const PROJECT_CAPABILITIES = Object.freeze([
    projectGetOverview,
    projectListTargets,
    projectGetTarget,
    projectGetVariables,
    projectGetStage,
    projectGetExtensions
]);

/** R18：项目操作类（新建 / 打开 / 文件管理器定位），单独注册避免混入只读快照集合 */
export const PROJECT_ACTION_CAPABILITIES = Object.freeze([
    projectCreate,
    projectOpen,
    projectRevealFile
]);