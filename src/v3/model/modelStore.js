/**
 * ModelStore（R1）
 * ---------------------------------------------------------------------------
 * 只持久化“非敏感”的模型接入配置：Provider 元信息与路由。
 * 密钥不写进这里，由 secretStore 单独管理，避免明文混进配置文件。
 * ---------------------------------------------------------------------------
 */

export const MODEL_CONFIG_KEY = 'sky-agent-model-config-v1';
export const MODEL_CONFIG_VERSION = 1;

const getStorage = () => {
    try {
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
    } catch (error) {
        // localStorage 可能被隐私模式禁用
    }
    return null;
};

/**
 * @param {{providers: Array, routing: object}} config
 * @param {Storage} [storage]
 * @returns {boolean} 是否写入成功
 */
export const saveModelConfig = (config, storage = getStorage()) => {
    if (!storage || !config) return false;
    const providers = Array.isArray(config.providers) ? config.providers : [];
    const payload = {
        version: MODEL_CONFIG_VERSION,
        savedAt: Date.now(),
        providers: providers.map(provider => ({
            id: provider.id,
            type: provider.type,
            label: provider.label,
            baseUrl: provider.baseUrl,
            apiKeyRef: provider.apiKeyRef || null,
            // header 值可能携带密钥，统一不持久化；需要时由 Provider 适配层按引用补
            headers: {},
            models: (provider.models || []).map(model => ({
                id: model.id,
                label: model.label,
                contextWindow: model.contextWindow,
                maxOutput: model.maxOutput,
                capabilities: model.capabilities || {},
                ...(model.reasoning ? {
                    reasoning: {
                        enabled: !!model.reasoning.enabled,
                        levels: (model.reasoning.levels || []).map(item => ({
                            level: item.level,
                            value: item.value
                        }))
                    }
                } : {})
            })),
            enabled: provider.enabled !== false,
            timeoutMs: provider.timeoutMs,
            maxRetries: provider.maxRetries,
            retryPolicy: provider.retryPolicy || 'default'
        })),
        routing: config.routing || {}
    };
    try {
        storage.setItem(MODEL_CONFIG_KEY, JSON.stringify(payload));
        return true;
    } catch (error) {
        return false;
    }
};

/**
 * @param {Storage} [storage]
 * @returns {{providers: Array, routing: object, savedAt?: number}|null}
 */
export const loadModelConfig = (storage = getStorage()) => {
    if (!storage) return null;
    let raw;
    try {
        raw = storage.getItem(MODEL_CONFIG_KEY);
    } catch (error) {
        return null;
    }
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.version !== MODEL_CONFIG_VERSION) return null;
        return {
            providers: Array.isArray(parsed.providers) ? parsed.providers : [],
            routing: parsed.routing && typeof parsed.routing === 'object' ? parsed.routing : {},
            savedAt: parsed.savedAt
        };
    } catch (error) {
        return null;
    }
};

export const clearModelConfig = (storage = getStorage()) => {
    if (!storage) return false;
    try {
        storage.removeItem(MODEL_CONFIG_KEY);
        return true;
    } catch (error) {
        return false;
    }
};
