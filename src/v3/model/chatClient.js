/**
 * ChatClient（R1）
 * ---------------------------------------------------------------------------
 * 统一入口：解析模型 → 预算检查 → Provider 流式请求 → usage 记账 → 重试 / fallback。
 * 约束：
 *   - 已经输出过文本/工具调用后不再自动重试，避免重复内容。
 *   - 429 / 5xx / 网络错误可重试；鉴权、配置、上下文超长默认不重试
 *     （Provider 的 retryPolicy 设为 all 时，除 ABORTED / INPUT_INVALID 外都会重试）。
 *   - fallback 只在“尚未输出任何内容”时切换。
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../shared/errors.js';
import {estimateChatRequestTokens} from '../context/tokenEstimator.js';
import {createProvider} from './providers/index.js';

const RETRYABLE_CODES = new Set([
    ERROR_CODES.MODEL_RATE_LIMIT,
    ERROR_CODES.MODEL_REQUEST_FAILED,
    ERROR_CODES.MODEL_STREAM_FAILED
]);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const NETWORK_FETCH_ERROR = /failed to fetch|load failed|networkerror|network request failed/i;

const isAbortLike = (error, signal) => !!(
    (signal && signal.aborted) ||
    (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR' || (error.cause && error.cause.name === 'AbortError')))
);

const toCancelledError = () => new AgentError(ERROR_CODES.CANCELLED, '已停止生成');

const toAgentError = error => {
    if (error instanceof AgentError) return error;
    const raw = (error && error.message) || '模型请求失败';
    if (NETWORK_FETCH_ERROR.test(raw)) {
        return new AgentError(
            ERROR_CODES.MODEL_REQUEST_FAILED,
            `无法连接模型服务（${raw}）：请检查网络、Base URL 是否正确，或确认该服务允许浏览器跨域（CORS）访问`,
            {reason: 'network_or_cors', original: raw}
        );
    }
    return new AgentError(ERROR_CODES.MODEL_REQUEST_FAILED, raw);
};

const stripImagesForModel = (request, model) => {
    if (model && model.capabilities && model.capabilities.vision) return request;
    let changed = false;
    const messages = (request.messages || []).map(message => {
        if (!message || !Array.isArray(message.contentParts)) return message;
        if (!message.contentParts.some(part => part && part.type === 'image_url')) return message;
        changed = true;
        const text = message.contentParts
            .filter(part => part && part.type === 'text')
            .map(part => part.text || '')
            .filter(Boolean)
            .concat('[当前模型未开启图片输入，已省略图片内容]')
            .join('\n');
        const next = {...message, content: text};
        delete next.contentParts;
        return next;
    });
    return changed ? {...request, messages} : request;
};

export class ChatClient {
    /**
     * @param {object} options
     * @param {object} options.registry ModelRegistry
     * @param {object} [options.meter] TokenMeter
     * @param {Function} [options.fetchImpl]
     * @param {object} [options.secretStore]
     * @param {object} [options.retry] {maxRetries, baseDelayMs}
     * @param {number} [options.timeoutMs]
     */
    constructor({registry, meter, fetchImpl, secretStore, retry = {}, timeoutMs = 120000} = {}) {
        if (!registry) throw new Error('ChatClient 需要 ModelRegistry');
        this.registry = registry;
        this.meter = meter || null;
        this.fetchImpl = fetchImpl;
        this.secretStore = secretStore;
        this.maxRetries = Number.isFinite(retry.maxRetries) ? retry.maxRetries : 3;
        this.baseDelayMs = Number.isFinite(retry.baseDelayMs) ? retry.baseDelayMs : 1000;
        this.timeoutMs = timeoutMs;
        this.providers = new Map();
    }

    getProvider(providerConfig) {
        const cached = this.providers.get(providerConfig.id);
        if (cached && cached.config === providerConfig) return cached.instance;
        const instance = createProvider(providerConfig, {
            fetchImpl: this.fetchImpl,
            secretStore: this.secretStore
        });
        this.providers.set(providerConfig.id, {config: providerConfig, instance});
        return instance;
    }

    /**
     * 连通性测试：按 modelRef 解析 Provider 并请求一次。
     * @param {string} modelRef
     * @returns {Promise<{ok: boolean, latencyMs?: number, models?: string[], error?: object}>}
     */
    async testConnection(modelRef) {
        let resolved;
        try {
            resolved = this.registry.resolve(modelRef);
        } catch (error) {
            return {ok: false, error: toAgentError(error).toJSON()};
        }
        try {
            const provider = this.getProvider(resolved.provider);
            const result = await provider.testConnection();
            return {ok: true, ...result};
        } catch (error) {
            return {ok: false, error: toAgentError(error).toJSON()};
        }
    }

    /**
     * 模型发现：拉取 Provider 的模型列表。
     * @param {string} modelRef
     * @returns {Promise<{ok: boolean, models?: string[], error?: object}>}
     */
    async discoverModels(modelRef) {
        let resolved;
        try {
            resolved = this.registry.resolve(modelRef);
        } catch (error) {
            return {ok: false, error: toAgentError(error).toJSON()};
        }
        try {
            const provider = this.getProvider(resolved.provider);
            const models = await provider.listModels();
            return {ok: true, models};
        } catch (error) {
            return {ok: false, error: toAgentError(error).toJSON()};
        }
    }

    /**
     * 对尚未保存进注册表的临时 Provider 做连通性测试（零模型也可用）
     * @param {object} providerConfig
     */
    async testConnectionForProvider(providerConfig) {
        try {
            const provider = createProvider(providerConfig, {
                fetchImpl: this.fetchImpl,
                secretStore: this.secretStore
            });
            const result = await provider.testConnection();
            return {ok: true, ...(result || {})};
        } catch (error) {
            return {ok: false, error: toAgentError(error).toJSON()};
        }
    }

    /**
     * 对尚未保存进注册表的临时 Provider 拉取可用模型（零模型也可用）
     * @param {object} providerConfig
     */
    async discoverModelsForProvider(providerConfig) {
        try {
            const provider = createProvider(providerConfig, {
                fetchImpl: this.fetchImpl,
                secretStore: this.secretStore
            });
            const models = await provider.listModels();
            return {ok: true, models};
        } catch (error) {
            return {ok: false, error: toAgentError(error).toJSON()};
        }
    }

    /**
     * 流式请求
     * @param {object} request ChatRequest（model 可以是 provider/model 或路由键）
     * @param {object} [options]
     * @param {string} [options.modelRef] 覆盖 request.model
     * @param {AbortSignal} [options.signal]
     * @returns {AsyncGenerator<object>}
     */
    async *stream(request, {modelRef, signal} = {}) {
        if (signal && signal.aborted) {
            yield {type: 'error', error: toCancelledError().toJSON()};
            return;
        }
        const ref = modelRef || request.model;
        let resolved;
        try {
            resolved = this.registry.resolve(ref);
        } catch (error) {
            yield {type: 'error', error: toAgentError(error).toJSON()};
            return;
        }

        const estimatedInput = this.meter
            ? this.meter.correctEstimate(estimateChatRequestTokens({...request, model: resolved.model.id}))
            : estimateChatRequestTokens({...request, model: resolved.model.id});
        const maxOutput = request.maxTokens || resolved.model.maxOutput || 4096;

        if (this.meter) {
            const check = this.meter.check({
                contextWindow: resolved.model.contextWindow,
                estimatedInput,
                maxOutput
            });
            if (!check.ok) {
                const scopeLabels = {turn: '单轮上下文', task: '本任务', session: '本会话', day: '今日'};
                const scopeLabel = scopeLabels[check.scope] || check.scope;
                const scopeHint = check.scope === 'task'
                    ? '；这是 SKYEditor 本地防失控保护，不是模型服务商扣费或额度限制，发送新消息会重新计算本任务预算'
                    : '；这是 SKYEditor 本地防失控保护，不是模型服务商扣费或额度限制';
                yield {
                    type: 'error',
                    error: {
                        code: ERROR_CODES.TOKEN_BUDGET_EXCEEDED,
                        message: `本地 Token 预算超限（${scopeLabel}）：${check.used} / ${check.limit}${scopeHint}`,
                        details: check
                    }
                };
                return;
            }
        }

        const candidates = [resolved];
        const fallback = this.registry.getRouting().fallback || [];
        fallback.forEach(item => {
            try {
                const candidate = this.registry.resolve(item);
                if (candidate.ref !== resolved.ref) candidates.push(candidate);
            } catch (error) {
                // 忽略无效 fallback，继续用主模型
            }
        });

        let lastError = null;
        for (const candidate of candidates) {
            let emitted = false;
            for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
                try {
                    const provider = this.getProvider(candidate.provider);
                    const isPrimary = candidate.ref === resolved.ref;
                    const candidateRequest = stripImagesForModel(request, candidate.model);
                    const providerRequest = {
                        ...candidateRequest,
                        model: candidate.model.id,
                        stream: true,
                        ...(isPrimary && request.reasoningEffort ? {reasoningEffort: request.reasoningEffort} : {reasoningEffort: undefined})
                    };
                    for await (const chunk of provider.chat(providerRequest, {signal})) {
                        if (signal && signal.aborted) throw toCancelledError();
                        if (chunk.type === 'text' && chunk.delta) emitted = true;
                        if (chunk.type === 'tool-call') emitted = true;
                        if (chunk.type === 'usage' && this.meter) {
                            this.meter.record({
                                model: candidate.model.id,
                                inputTokens: chunk.usage.inputTokens,
                                outputTokens: chunk.usage.outputTokens,
                                cachedTokens: chunk.usage.cachedTokens,
                                estimatedInput
                            });
                        }
                        yield {
                            ...chunk,
                            model: candidate.model.id,
                            provider: candidate.provider.id
                        };
                    }
                    return;
                } catch (error) {
                    const agentError = isAbortLike(error, signal) ? toCancelledError() : toAgentError(error);
                    lastError = agentError;
                    if (agentError.code === ERROR_CODES.CANCELLED) {
                        yield {type: 'error', error: agentError.toJSON()};
                        return;
                    }
                    const retryable = agentError.code !== ERROR_CODES.CANCELLED && (
                        candidate.provider.retryPolicy === 'all'
                            ? agentError.code !== ERROR_CODES.INPUT_INVALID
                            : RETRYABLE_CODES.has(agentError.code)
                    );
                    if (emitted || !retryable || attempt >= this.maxRetries) break;
                    await sleep(this.baseDelayMs * Math.pow(2, attempt));
                }
            }
            if (emitted) {
                yield {type: 'error', error: lastError ? lastError.toJSON() : {code: ERROR_CODES.MODEL_STREAM_FAILED, message: '模型流中断'}};
                return;
            }
        }

        yield {
            type: 'error',
            error: lastError
                ? lastError.toJSON()
                : {code: ERROR_CODES.MODEL_NOT_CONFIGURED, message: '没有可用的模型'}
        };
    }
}

export const createChatClient = options => new ChatClient(options);
