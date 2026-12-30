/**
 * Agent v3 四组核心契约（R0 定稿）
 * ---------------------------------------------------------------------------
 * 这里只定义“跨模块必须一致”的形状，不包含实现：
 *
 *   1. CapabilityDescriptor / CapabilityCall / CapabilityResult
 *      —— AI 与编辑器之间的唯一调用面（Editor API）
 *   2. ContextItem
 *      —— Context Engine 与 Token Manager 之间传递的上下文单元
 *   3. ChatRequest / ChatChunk
 *      —— Model Gateway 与 Provider 之间的流式协议
 *   4. UIComponent / UIAction
 *      —— 生成式 UI 的声明式协议
 *
 * 所有字段以 JSDoc typedef 描述，运行时用下面的 assert/normalize 函数校验。
 * 修改本文件视为破坏性变更：必须同步规划第 7 / 3 / 5 / 8 章与测试。
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from './errors.js';

/* ── 1. Editor API ─────────────────────────────────────────────── */

/**
 * @typedef {object} CapabilityDescriptor
 * @property {string} id 唯一标识，`domain.name` 形式，如 `project.getOverview`
 * @property {'project'|'source'|'target'|'block'|'asset'|'runtime'|'debug'|'ui'|'editor'|'file'|'git'|'collab'|'settings'|'search'|'model'|'utility'} domain
 * @property {string} title 一句话名称（工具卡标题）
 * @property {string} description 给模型看的用途说明
 * @property {object} inputSchema JSON Schema（子集）
 * @property {object} outputSchema JSON Schema（子集）
 * @property {'read'|'write'|'destructive'|'external'} risk 风险等级
 * @property {boolean} requiresConfirm 是否必须用户确认
 * @property {(input: object, ctx: CapabilityContext) => Promise<CapabilityResult|object>} handler
 * @property {string[]} [events] 成功后发出的事件名
 * @property {boolean} [internal] 是否仅内部/调试可见（不暴露给模型）
 * @property {string} [since] 引入版本
 */

/**
 * @typedef {object} CapabilityContext
 * @property {string} sessionId
 * @property {string} turnId
 * @property {string} [transactionId]
 * @property {number} [baseRev] 写操作开始时的项目修订号
 * @property {object} host 宿主能力（vm / Electron / 文件系统）
 * @property {object} events EventBus
 * @property {AbortSignal} [signal]
 * @property {(request: {capability: string, input: object, reason?: string}) => Promise<boolean>} [confirm]
 */

/**
 * @typedef {object} CapabilityCall
 * @property {string} id 调用 id
 * @property {string} capability
 * @property {object} input
 * @property {string} [transactionId]
 */

/**
 * @typedef {object} CapabilityResult
 * @property {boolean} ok
 * @property {any} [data]
 * @property {{code: string, message: string, details?: object}} [error]
 * @property {Array<object>} [artifacts]
 * @property {UIComponent} [ui]
 * @property {string[]} [events]
 * @property {{tokensIn: number, tokensOut: number}} [usage]
 * @property {number} [revision]
 */

const RISK_LEVELS = ['read', 'write', 'destructive', 'external'];
const DOMAINS = [
    'project', 'source', 'target', 'block', 'asset', 'runtime', 'debug',
    'ui', 'editor', 'file', 'git', 'collab', 'settings', 'search', 'model',
    // R34：编辑器 / Scratch 项目之外的基础工具（时间、地区、天气、计数器、单位、汇率、算术）
    'utility',
    // R46：第三方 DSH 兼容插件注册的工具（由插件页安装 / 启停，宿主侧执行）
    'plugin'
];

/**
 * 校验能力描述符；不合格直接抛 AgentError（属于开发者错误，不返回给模型）
 * @param {CapabilityDescriptor} descriptor
 * @returns {CapabilityDescriptor}
 */
export const assertCapabilityDescriptor = descriptor => {
    if (!descriptor || typeof descriptor !== 'object') {
        throw new AgentError(ERROR_CODES.INTERNAL, '能力描述符必须是对象');
    }
    const required = ['id', 'domain', 'title', 'description', 'inputSchema', 'outputSchema', 'risk', 'handler'];
    required.forEach(key => {
        if (descriptor[key] === undefined || descriptor[key] === null) {
            throw new AgentError(ERROR_CODES.INTERNAL, `能力描述符缺少字段：${key}`, {capability: descriptor.id});
        }
    });
    if (!/^[a-z][a-zA-Z0-9]*\.[a-zA-Z][a-zA-Z0-9_]*$/.test(descriptor.id)) {
        throw new AgentError(ERROR_CODES.INTERNAL, `能力 id 必须形如 domain.name：${descriptor.id}`);
    }
    if (!DOMAINS.includes(descriptor.domain)) {
        throw new AgentError(ERROR_CODES.INTERNAL, `未知能力域：${descriptor.domain}`, {capability: descriptor.id});
    }
    if (!RISK_LEVELS.includes(descriptor.risk)) {
        throw new AgentError(ERROR_CODES.INTERNAL, `未知风险等级：${descriptor.risk}`, {capability: descriptor.id});
    }
    if (typeof descriptor.handler !== 'function') {
        throw new AgentError(ERROR_CODES.INTERNAL, `能力 handler 必须是函数：${descriptor.id}`);
    }
    if (typeof descriptor.requiresConfirm !== 'boolean') {
        descriptor.requiresConfirm = descriptor.risk === 'destructive' || descriptor.risk === 'external';
    }
    return descriptor;
};

/**
 * 规范能力返回值：handler 可以只返回 data，Registry 统一包成 CapabilityResult
 * @param {CapabilityResult|object} value
 * @returns {CapabilityResult}
 */
export const normalizeCapabilityResult = value => {
    if (value && typeof value === 'object' && typeof value.ok === 'boolean') {
        return value;
    }
    return {ok: true, data: value};
};

/* ── 2. Context ────────────────────────────────────────────────── */

/**
 * @typedef {object} ContextItem
 * @property {string} id
 * @property {'L0'|'L1'|'L2'|'L3'|'L4'|'L5'} layer
 * @property {string} source 来源标识（provider id / capability id / file path）
 * @property {string} revision 内容版本（项目 revision 或内容 hash）
 * @property {number} tokens 估算 token
 * @property {string|object} content
 * @property {Array<{type: string, id: string}>} [refs]
 * @property {boolean} [pinned] 压缩时不可裁剪
 * @property {object} [meta] 模块内部附加数据（如原始 ChatMessage），不直接发给模型
 */

const CONTEXT_LAYERS = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5'];

/**
 * 创建上下文项并补默认值
 * @param {Partial<ContextItem> & {layer: string, source: string, content: any}} input
 * @returns {ContextItem}
 */
export const createContextItem = input => {
    if (!input || !CONTEXT_LAYERS.includes(input.layer)) {
        throw new AgentError(ERROR_CODES.INTERNAL, `上下文 layer 必须是 ${CONTEXT_LAYERS.join(' / ')}`);
    }
    if (!input.source) {
        throw new AgentError(ERROR_CODES.INTERNAL, '上下文项缺少 source');
    }
    const content = input.content;
    return {
        id: input.id || `${input.layer}:${input.source}`,
        layer: input.layer,
        source: input.source,
        revision: input.revision || '0',
        tokens: typeof input.tokens === 'number' ? input.tokens : 0,
        content,
        ...(Array.isArray(input.refs) ? {refs: input.refs} : {}),
        ...(input.pinned ? {pinned: true} : {}),
        ...(input.meta && typeof input.meta === 'object' ? {meta: input.meta} : {})
    };
};

/* ── 3. Model Gateway ──────────────────────────────────────────── */

/**
 * @typedef {object} ChatMessage
 * @property {'system'|'user'|'assistant'|'tool'} role
 * @property {string} [content] 文本内容
 * @property {Array<object>} [contentParts] 多模态片段（text / image_url）
 * @property {Array<{id: string, name: string, arguments: string}>} [toolCalls]
 * @property {string} [toolCallId]
 */

/**
 * @typedef {object} ToolSchema
 * @property {string} name
 * @property {string} description
 * @property {object} inputSchema
 */

/**
 * @typedef {object} ChatRequest
 * @property {string} model provider/model 或模型名
 * @property {ChatMessage[]} messages
 * @property {string} [system] 系统提示（与 messages 中的 system 二选一）
 * @property {ToolSchema[]} [tools]
 * @property {number} [temperature]
 * @property {number} [maxTokens]
 * @property {boolean} [stream]
 * @property {AbortSignal} [signal]
 * @property {object} [metadata] 路由 / 会话信息，不发给模型
 */

/**
 * @typedef {object} ChatChunk
 * @property {'text'|'reasoning'|'tool-call'|'usage'|'done'|'error'} type
 * @property {string} [delta]
 * @property {{id: string, name: string, arguments: string}} [toolCall]
 * @property {{inputTokens: number, outputTokens: number, cachedTokens?: number}} [usage]
 * @property {{code: string, message: string}} [error]
 */

const MESSAGE_ROLES = ['system', 'user', 'assistant', 'tool'];

/**
 * 校验并补默认值；Provider 收到的请求必须是规范形状
 * @param {ChatRequest} request
 * @returns {ChatRequest}
 */
export const normalizeChatRequest = request => {
    if (!request || typeof request !== 'object') {
        throw new AgentError(ERROR_CODES.INTERNAL, 'ChatRequest 必须是对象');
    }
    if (!request.model) {
        throw new AgentError(ERROR_CODES.INTERNAL, 'ChatRequest 缺少 model');
    }
    if (!Array.isArray(request.messages) || request.messages.length === 0) {
        throw new AgentError(ERROR_CODES.INTERNAL, 'ChatRequest.messages 不能为空');
    }
    request.messages.forEach((message, index) => {
        if (!message || !MESSAGE_ROLES.includes(message.role)) {
            throw new AgentError(ERROR_CODES.INTERNAL, `messages[${index}] 的 role 非法`);
        }
    });
    return {
        ...request,
        stream: request.stream !== false,
        temperature: typeof request.temperature === 'number' ? request.temperature : undefined,
        maxTokens: typeof request.maxTokens === 'number' ? request.maxTokens : undefined
    };
};

/* ── 4. Generative UI ──────────────────────────────────────────── */

/**
 * @typedef {object} UIAction
 * @property {string} id
 * @property {string} label
 * @property {string} [capability] 点击后调用的能力（必须在注册表中）
 * @property {object} [input] 固定输入；与表单 values 合并（values 覆盖同名键）
 * @property {'form'} [inputFrom] 为 'form' 时直接以表单 values 作为输入
 * @property {string} [prompt] 没有 capability 时：点击后把这句话当作用户消息继续对话
 * @property {boolean} [confirm] 执行前是否需要确认
 * @property {'primary'|'secondary'|'danger'} [variant]
 */

/**
 * @typedef {object} UIComponent
 * @property {'settings-panel'|'action-button'|'form'|'select'|'file-picker'|'asset-preview'|'git-panel'|'collab-panel'|'progress'|'table'|'chart'|'confirm'|'project-card'|'direct-button'|'feature-card'} type
 * @property {string} id
 * @property {string} [title]
 * @property {object} props
 * @property {UIAction[]} [actions]
 */

const UI_TYPES = [
    'settings-panel', 'action-button', 'form', 'select', 'file-picker',
    'asset-preview', 'git-panel', 'collab-panel', 'progress', 'table', 'chart', 'confirm',
    'project-card', 'direct-button', 'feature-card'
];

/**
 * 校验生成式 UI 组件声明
 * @param {UIComponent} component
 * @returns {UIComponent}
 */
export const assertUIComponent = component => {
    if (!component || typeof component !== 'object') {
        throw new AgentError(ERROR_CODES.INTERNAL, 'UIComponent 必须是对象');
    }
    if (!UI_TYPES.includes(component.type)) {
        throw new AgentError(ERROR_CODES.INTERNAL, `未知 UIComponent type：${component.type}`);
    }
    if (!component.id) {
        throw new AgentError(ERROR_CODES.INTERNAL, 'UIComponent 缺少 id');
    }
    if (component.props === undefined) component.props = {};
    if (component.actions) {
        component.actions.forEach(action => {
            if (!action || !action.id || !action.label) {
                throw new AgentError(ERROR_CODES.INTERNAL, 'UIAction 必须包含 id 与 label', {component: component.id});
            }
        });
    }
    return component;
};

export {DOMAINS, RISK_LEVELS, CONTEXT_LAYERS, MESSAGE_ROLES, UI_TYPES};
