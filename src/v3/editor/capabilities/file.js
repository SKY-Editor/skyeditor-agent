/**
 * file.* —— Agent 工作区文件能力（只读）
 * ---------------------------------------------------------------------------
 * “工作区”就是文件管理器的虚拟根（WORKSPACE_ID = sky-workspace / `/`）：
 *   工作区 → 项目.js / 背景板(背景、声音) / 角色.sprite3(造型、声音、模型、贴图)
 *
 * R0 只有 file.getWorkspace（整棵树，剪枝）。
 * R4 新增：
 *   - file.listTree  按目录浏览（分页/按层展开，items 是摘要）
 *   - file.stat      单个节点元信息（大小、类型、payload 类型）
 *   - file.read      读取文本 / 元信息 / data URI（图片、音频、二进制）
 *   - file.search    按名称模糊搜索（file / folder）
 *   - file.reveal    在文件管理器中定位节点（宿主没有窗口桥时 revealed:false）
 *
 * 所有能力都是 risk='read'：不修改项目、不需要 baseRev。
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';

const assertTreeNode = node => {
    if (!node || typeof node !== 'object') {
        throw new AgentError(
            ERROR_CODES.OUTPUT_INVALID,
            '工作区节点必须是对象',
            {capability: 'file.getWorkspace'}
        );
    }
    if (typeof node.id !== 'string' || typeof node.name !== 'string') {
        throw new AgentError(
            ERROR_CODES.OUTPUT_INVALID,
            '工作区节点缺少 id 或 name',
            {capability: 'file.getWorkspace'}
        );
    }
};

const assertHost = ctx => {
    const host = ctx && ctx.host;
    if (!host || !host.workspace || typeof host.workspace.getTree !== 'function') {
        throw new AgentError(
            ERROR_CODES.HOST_UNAVAILABLE,
            '当前宿主没有接入文件管理器，无法读取工作区',
            {capability: 'file.getWorkspace'}
        );
    }
    return host;
};

const requireWorkspaceMethod = (host, method, capability) => {
    if (!host.workspace || typeof host.workspace[method] !== 'function') {
        throw new AgentError(
            ERROR_CODES.HOST_UNAVAILABLE,
            `当前宿主没有实现 workspace.${method}`,
            {capability}
        );
    }
};

const pathNotFound = (path, capability) => new AgentError(
    ERROR_CODES.PATH_NOT_FOUND,
    `工作区里找不到路径：${path}`,
    {capability, path}
);

export const fileGetWorkspace = {
    id: 'file.getWorkspace',
    domain: 'file',
    title: '工作区文件树',
    description: '读取文件管理器“工作区”的完整树：项目、角色、造型、声音、积木文件。只读，不读取素材内容。',
    inputSchema: {
        type: 'object',
        properties: {
            depth: {type: 'integer', minimum: 1, maximum: 12}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['id', 'name'],
        properties: {
            id: {type: 'string'},
            name: {type: 'string'},
            kind: {type: 'string'},
            children: {type: 'array'},
            count: {type: 'integer', minimum: 0}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    /**
     * @param {{depth?: number}} input
     * @param {import('../../shared/types.js').CapabilityContext} ctx
     */
    handler: async (input, ctx) => {
        const host = assertHost(ctx);
        const tree = await host.workspace.getTree({
            depth: input && input.depth
        });
        assertTreeNode(tree);
        return {ok: true, data: tree};
    }
};

export const fileListTree = {
    id: 'file.listTree',
    domain: 'file',
    title: '浏览工作区目录',
    description: '列出工作区目录 `path`（节点 id，根为 `/`）的直接子项摘要（id、name、kind、size、childCount、payloadType）；depth>0 时向下展开。',
    inputSchema: {
        type: 'object',
        properties: {
            path: {type: 'string', maxLength: 1024},
            depth: {type: 'integer', minimum: 0, maximum: 6}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['path', 'name', 'items', 'childCount'],
        properties: {
            path: {type: 'string'},
            name: {type: 'string'},
            kind: {type: 'string'},
            childCount: {type: 'integer', minimum: 0},
            items: {type: 'array'}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const host = assertHost(ctx);
        requireWorkspaceMethod(host, 'listTree', 'file.listTree');
        const path = input && typeof input.path === 'string' && input.path ? input.path : '/';
        const result = await host.workspace.listTree({
            path,
            depth: input && Number.isInteger(input.depth) ? input.depth : 0
        });
        if (!result) throw pathNotFound(path, 'file.listTree');
        return {ok: true, data: result};
    }
};

export const fileStat = {
    id: 'file.stat',
    domain: 'file',
    title: '读取工作区节点元信息',
    description: '读取工作区节点的元信息（kind、size、ext、payloadType、assetId、targetId），不读内容。',
    inputSchema: {
        type: 'object',
        required: ['path'],
        properties: {
            path: {type: 'string', minLength: 1, maxLength: 1024}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['id', 'name', 'kind'],
        properties: {
            id: {type: 'string'},
            name: {type: 'string'},
            kind: {type: 'string'},
            size: {type: 'number'},
            ext: {type: 'string'},
            payloadType: {type: 'string'},
            dataFormat: {type: 'string'},
            assetId: {type: 'string'},
            targetId: {type: 'string'},
            fileName: {type: 'string'},
            assetType: {type: 'string'},
            childCount: {type: 'integer', minimum: 0}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const host = assertHost(ctx);
        requireWorkspaceMethod(host, 'stat', 'file.stat');
        const result = await host.workspace.stat({path: input.path});
        if (!result) throw pathNotFound(input.path, 'file.stat');
        return {ok: true, data: result};
    }
};

export const fileRead = {
    id: 'file.read',
    domain: 'file',
    title: '读取工作区文件内容',
    description: '读取工作区文件：工程 JSON 与文本资源（svg/json/txt/gltf…）返回 text；图片、音频等二进制默认只给元信息，includeData=true 才返回 data URI（体积大）。文件夹返回 E_NOT_A_FILE。',
    inputSchema: {
        type: 'object',
        required: ['path'],
        properties: {
            path: {type: 'string', minLength: 1, maxLength: 1024},
            includeData: {type: 'boolean'},
            maxChars: {type: 'integer', minimum: 200, maximum: 60000}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['found', 'folder', 'node', 'encoding'],
        properties: {
            found: {type: 'boolean'},
            folder: {type: 'boolean'},
            node: {type: 'object'},
            encoding: {type: 'string', enum: ['text', 'dataUri', 'metadata', 'none']},
            content: {type: 'string'},
            truncated: {type: 'boolean'},
            dataFormat: {type: 'string'},
            size: {type: 'number'},
            payloadType: {type: 'string'},
            note: {type: 'string'}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const host = assertHost(ctx);
        requireWorkspaceMethod(host, 'readFile', 'file.read');
        const result = await host.workspace.readFile({
            path: input.path,
            includeData: input.includeData === true,
            maxChars: input.maxChars
        });
        if (!result) throw pathNotFound(input.path, 'file.read');
        if (!result.found) throw pathNotFound(input.path, 'file.read');
        if (result.folder) {
            throw new AgentError(
                ERROR_CODES.NOT_A_FILE,
                `“${result.node && result.node.name ? result.node.name : input.path}”是文件夹，不能当文件读取；用 file.listTree 查看目录`,
                {capability: 'file.read', path: input.path}
            );
        }
        return {ok: true, data: result};
    }
};

export const fileSearch = {
    id: 'file.search',
    domain: 'file',
    title: '搜索工作区文件',
    description: '按名称子串（大小写不敏感）搜索工作区节点，可按 kind=file|folder 过滤，最多返回 limit 条摘要。',
    inputSchema: {
        type: 'object',
        required: ['query'],
        properties: {
            query: {type: 'string', minLength: 1, maxLength: 200},
            kind: {type: 'string', enum: ['file', 'folder']},
            limit: {type: 'integer', minimum: 1, maximum: 200}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['query', 'matched', 'total'],
        properties: {
            query: {type: 'string'},
            matched: {type: 'array'},
            total: {type: 'integer', minimum: 0}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const host = assertHost(ctx);
        requireWorkspaceMethod(host, 'search', 'file.search');
        const result = await host.workspace.search({
            query: input.query,
            kind: input.kind,
            limit: input.limit
        });
        return {ok: true, data: result};
    }
};

export const fileReveal = {
    id: 'file.reveal',
    domain: 'file',
    title: '在文件管理器中定位文件',
    description: '在文件管理器里定位并选中工作区节点；宿主没有窗口桥时返回 revealed:false（不报错）。',
    inputSchema: {
        type: 'object',
        required: ['path'],
        properties: {
            path: {type: 'string', minLength: 1, maxLength: 1024}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['found', 'revealed'],
        properties: {
            found: {type: 'boolean'},
            revealed: {type: 'boolean'},
            reason: {type: 'string'},
            message: {type: 'string'},
            node: {type: 'object'}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const host = assertHost(ctx);
        requireWorkspaceMethod(host, 'reveal', 'file.reveal');
        const result = await host.workspace.reveal({path: input.path});
        if (!result || result.found === false) throw pathNotFound(input.path, 'file.reveal');
        return {ok: true, data: result};
    }
};

export const FILE_CAPABILITIES = Object.freeze([
    fileGetWorkspace,
    fileListTree,
    fileStat,
    fileRead,
    fileSearch,
    fileReveal
]);