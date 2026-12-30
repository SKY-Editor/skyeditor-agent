/**
 * 模型注册表（R1）
 * ---------------------------------------------------------------------------
 * 管理 ProviderConfig 与模型条目，提供：
 *   - 增删改查 / 启用停用
 *   - modelRef 解析（provider/model、纯 model、路由键）
 *   - 脱敏导出（headers 值、密钥引用）
 * 不负责发请求；请求由 model/providers/* 适配器完成。
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../shared/errors.js';

export const PROVIDER_TYPES = [
    'openai-compatible',
    'openai-responses',
    'anthropic',
    'gemini',
    'ollama',
    'lmstudio',
    'custom-gateway'
];

export const REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export const RETRY_POLICIES = ['default', 'transient', 'all'];

export const DEFAULT_CAPABILITIES = {
    tools: false,
    parallelTools: false,
    vision: false,
    jsonSchema: false,
    streaming: true,
    reasoning: false,
    cache: false
};

const assertNonEmpty = (value, field) => {
    if (typeof value !== 'string' || value.trim() === '') {
        throw new AgentError(ERROR_CODES.INPUT_INVALID, `ProviderConfig 缺少 ${field}`);
    }
};

/**
 * 规范化模型推理等级配置：{enabled, levels:[{level, value}]}
 * level 是 Composer 中展示/选择的档位，value 是发给模型协议的 API 参数值。
 */
export const normalizeReasoningConfig = input => {
    const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const seen = new Set();
    const levels = [];
    (Array.isArray(src.levels) ? src.levels : []).forEach((item, index) => {
        const raw = typeof item === 'string' ? {level: item, value: item} : (item && typeof item === 'object' ? item : null);
        if (!raw) return;
        const levelRaw = String(raw.level == null ? '' : raw.level).trim().toLowerCase();
        const level = REASONING_LEVELS.includes(levelRaw) ? levelRaw : '';
        if (!level || seen.has(level)) return;
        const value = String(raw.value == null ? '' : raw.value).trim() || level;
        seen.add(level);
        levels.push({level, value});
    });
    return {
        enabled: !!src.enabled && levels.length > 0,
        levels
    };
};

const normalizeModel = (model, index) => {
    if (!model || typeof model !== 'object') {
        throw new AgentError(ERROR_CODES.INPUT_INVALID, `models[${index}] 必须是对象`);
    }
    if (!model.id) {
        throw new AgentError(ERROR_CODES.INPUT_INVALID, `models[${index}] 缺少 id`);
    }
    const contextWindow = Number(model.contextWindow);
    const maxOutput = Number(model.maxOutput);
    if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
        throw new AgentError(ERROR_CODES.INPUT_INVALID, `模型 ${model.id} 的 contextWindow 非法`);
    }
    if (!Number.isFinite(maxOutput) || maxOutput < 0 || maxOutput >= contextWindow) {
        throw new AgentError(ERROR_CODES.INPUT_INVALID, `模型 ${model.id} 的 maxOutput 非法`);
    }
    const reasoning = normalizeReasoningConfig(model.reasoning);
    return {
        id: model.id,
        label: model.label || model.id,
        contextWindow,
        maxOutput,
        capabilities: {
            ...DEFAULT_CAPABILITIES,
            ...(model.capabilities || {}),
            reasoning: reasoning.enabled
        },
        reasoning,
        ...(model.pricing ? {pricing: {...model.pricing}} : {})
    };
};

/**
 * 校验并规范化 ProviderConfig
 * @param {object} config
 * @returns {object}
 */
export const normalizeProviderConfig = config => {
    if (!config || typeof config !== 'object') {
        throw new AgentError(ERROR_CODES.INPUT_INVALID, 'ProviderConfig 必须是对象');
    }
    assertNonEmpty(config.id, 'id');
    if (!/^[a-zA-Z0-9_-]+$/.test(config.id)) {
        throw new AgentError(ERROR_CODES.INPUT_INVALID, 'Provider id 只能包含字母、数字、下划线和连字符');
    }
    if (!PROVIDER_TYPES.includes(config.type)) {
        throw new AgentError(ERROR_CODES.INPUT_INVALID, `未知 Provider type：${config.type}`);
    }
    const baseUrl = config.baseUrl || (config.type === 'ollama' ? 'http://localhost:11434' : '');
    assertNonEmpty(baseUrl, 'baseUrl');
    if (!Array.isArray(config.models) || config.models.length === 0) {
        throw new AgentError(ERROR_CODES.INPUT_INVALID, 'Provider 至少需要一个模型');
    }
    return {
        id: config.id,
        type: config.type,
        label: config.label || config.id,
        baseUrl: baseUrl.replace(/\/+$/, ''),
        apiKeyRef: config.apiKeyRef || '',
        headers: {...(config.headers || {})},
        models: config.models.map(normalizeModel),
        enabled: config.enabled !== false,
        timeoutMs: Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 120000,
        maxRetries: Number.isFinite(config.maxRetries) ? Math.max(0, Number(config.maxRetries)) : 3,
        retryPolicy: RETRY_POLICIES.includes(config.retryPolicy) ? config.retryPolicy : 'default'
    };
};

const maskHeaders = headers => {
    const output = {};
    Object.keys(headers || {}).forEach(key => {
        output[key] = '***';
    });
    return output;
};

const safeProvider = provider => ({
    ...provider,
    apiKeyRef: provider.apiKeyRef ? `${provider.apiKeyRef}` : '',
    headers: maskHeaders(provider.headers),
    models: provider.models.map(model => ({
        ...model,
        capabilities: {...model.capabilities},
        reasoning: {
            enabled: !!(model.reasoning && model.reasoning.enabled),
            levels: ((model.reasoning && model.reasoning.levels) || []).map(item => ({...item}))
        }
    }))
});

export const DEFAULT_ROUTING = {
    default: '',
    planning: '',
    execution: '',
    summary: '',
    vision: '',
    fallback: []
};

export class ModelRegistry {
    /**
     * @param {object} [options]
     * @param {Array<object>} [options.providers]
     * @param {object} [options.routing]
     */
    constructor({providers = [], routing = {}} = {}) {
        this.providers = new Map();
        this.routing = {...DEFAULT_ROUTING, ...routing};
        providers.forEach(provider => this.addProvider(provider));
    }

    addProvider(config) {
        const provider = normalizeProviderConfig(config);
        this.providers.set(provider.id, provider);
        return provider;
    }

    updateProvider(id, patch) {
        const current = this.providers.get(id);
        if (!current) {
            throw new AgentError(ERROR_CODES.MODEL_NOT_CONFIGURED, `Provider 不存在：${id}`);
        }
        return this.addProvider({...current, ...patch, id});
    }

    removeProvider(id) {
        return this.providers.delete(id);
    }

    getProvider(id) {
        return this.providers.get(id) || null;
    }

    listProviders({safe = true} = {}) {
        const list = Array.from(this.providers.values());
        return safe ? list.map(safeProvider) : list;
    }

    setRouting(routing) {
        this.routing = {...this.routing, ...(routing || {})};
        return this.routing;
    }

    getRouting() {
        return {...this.routing, fallback: [...(this.routing.fallback || [])]};
    }

    listModels({enabledOnly = true} = {}) {
        const output = [];
        this.providers.forEach(provider => {
            if (enabledOnly && !provider.enabled) return;
            provider.models.forEach(model => {
                output.push({
                    ref: `${provider.id}/${model.id}`,
                    providerId: provider.id,
                    providerLabel: provider.label,
                    providerType: provider.type,
                    ...model
                });
            });
        });
        return output;
    }

    /**
     * 解析 modelRef
     * @param {string} modelRef 'provider/model' | 'model' | 'default' | 'planning' | ...
     * @returns {{provider: object, model: object, ref: string}}
     */
    resolve(modelRef) {
        let ref = modelRef;
        if (!ref) ref = 'default';
        if (Object.prototype.hasOwnProperty.call(this.routing, ref) && ref !== 'fallback') {
            ref = this.routing[ref] || '';
        }
        if (!ref) {
            throw new AgentError(ERROR_CODES.MODEL_NOT_CONFIGURED, '没有配置默认模型');
        }

        const slash = ref.indexOf('/');
        if (slash > 0) {
            const providerId = ref.slice(0, slash);
            const modelId = ref.slice(slash + 1);
            const provider = this.providers.get(providerId);
            if (!provider || !provider.enabled) {
                throw new AgentError(ERROR_CODES.MODEL_NOT_CONFIGURED, `Provider 不存在或未启用：${providerId}`);
            }
            const model = provider.models.find(item => item.id === modelId);
            if (!model) {
                throw new AgentError(ERROR_CODES.MODEL_NOT_CONFIGURED, `模型不存在：${ref}`);
            }
            return {provider, model, ref};
        }

        // 纯 model id：在所有启用 Provider 中找唯一匹配
        const matches = [];
        this.providers.forEach(provider => {
            if (!provider.enabled) return;
            provider.models.forEach(model => {
                if (model.id === ref) matches.push({provider, model, ref: `${provider.id}/${model.id}`});
            });
        });
        if (matches.length === 0) {
            throw new AgentError(ERROR_CODES.MODEL_NOT_CONFIGURED, `找不到模型：${ref}`);
        }
        if (matches.length > 1) {
            throw new AgentError(ERROR_CODES.MODEL_NOT_CONFIGURED, `模型名不唯一，请使用 provider/model：${ref}`, {
                matches: matches.map(item => item.ref)
            });
        }
        return matches[0];
    }

    /**
     * 脱敏导出，可安全写日志 / 存配置
     */
    toSafeJSON() {
        return {
            providers: this.listProviders({safe: true}),
            routing: this.getRouting()
        };
    }
}

export const createModelRegistry = options => new ModelRegistry(options);
