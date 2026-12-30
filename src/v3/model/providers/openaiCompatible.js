/**
 * OpenAI 兼容 Provider（R1）
 * ---------------------------------------------------------------------------
 * 覆盖 OpenAI、DeepSeek、Moonshot、通义、LM Studio、custom-gateway 等
 * /v1/chat/completions 协议。支持：
 *   - 流式 SSE / 非流式 JSON
 *   - 文本、推理字段、tool_calls 分片累积
 *   - usage（prompt_tokens / completion_tokens / cached_tokens）
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';
import {parseSSE} from '../sse.js';
import {rewriteSameOriginBaseUrl} from '../sameOriginProxy.js';

const statusToCode = status => {
    if (status === 401 || status === 403) return ERROR_CODES.MODEL_AUTH;
    if (status === 429) return ERROR_CODES.MODEL_RATE_LIMIT;
    if (status === 413) return ERROR_CODES.MODEL_CONTEXT_TOO_LONG;
    if (status === 400) return ERROR_CODES.MODEL_REQUEST_FAILED;
    return ERROR_CODES.MODEL_REQUEST_FAILED;
};

const readErrorBody = async response => {
    try {
        const text = await response.text();
        return text.slice(0, 800);
    } catch (error) {
        return '';
    }
};

const toOpenAIMessages = request => {
    const messages = [];
    if (request.system) messages.push({role: 'system', content: request.system});
    (request.messages || []).forEach(message => {
        const output = {role: message.role};
        if (Array.isArray(message.contentParts) && message.contentParts.length > 0) {
            output.content = message.contentParts.map(part => {
                if (part.type === 'text') return {type: 'text', text: part.text || ''};
                if (part.type === 'image_url') return {type: 'image_url', image_url: part.image_url || {url: part.url}};
                return part;
            });
        } else if (typeof message.content === 'string') {
            output.content = message.content;
        }
        if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
            output.tool_calls = message.toolCalls.map(call => ({
                id: call.id,
                type: 'function',
                function: {name: call.name, arguments: call.arguments || '{}'}
            }));
        }
        if (message.toolCallId) output.tool_call_id = message.toolCallId;
        messages.push(output);
    });
    return messages;
};

const toToolSchema = tools => {
    if (!Array.isArray(tools) || tools.length === 0) return undefined;
    return tools.map(tool => ({
        type: 'function',
        function: {
            name: tool.name,
            description: tool.description || '',
            parameters: tool.inputSchema || {type: 'object', properties: {}}
        }
    }));
};

const buildBody = request => {
    const reasoningEffort = typeof request.reasoningEffort === 'string' ? request.reasoningEffort.trim() : '';
    return {
        model: request.model,
        messages: toOpenAIMessages(request),
        stream: request.stream !== false,
        ...(typeof request.temperature === 'number' ? {temperature: request.temperature} : {}),
        ...(typeof request.maxTokens === 'number' ? {max_tokens: request.maxTokens} : {}),
        ...(reasoningEffort ? {reasoning_effort: reasoningEffort} : {}),
        ...(toToolSchema(request.tools) ? {tools: toToolSchema(request.tools), tool_choice: 'auto'} : {})
    };
};

const normalizeUsage = usage => {
    if (!usage) return null;
    return {
        inputTokens: Number(usage.prompt_tokens) || 0,
        outputTokens: Number(usage.completion_tokens) || 0,
        cachedTokens: Number(usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) || 0
    };
};

export const createOpenAICompatibleProvider = (config, {fetchImpl, secretStore} = {}) => {
    const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) throw new Error('当前环境没有 fetch');

    const apiKey = () => {
        if (config.apiKey) return config.apiKey;
        if (config.apiKeyRef && secretStore) return secretStore.get(config.apiKeyRef);
        return '';
    };

    const headers = () => {
        const output = {'Content-Type': 'application/json', ...(config.headers || {})};
        const key = apiKey();
        if (key && !output.Authorization && !output.authorization) {
            output.Authorization = `Bearer ${key}`;
        }
        return output;
    };

    const request = async (path, options = {}) => {
        // 智谱官方地址在浏览器里自动改写为同源 /api/paas/v4 代理，避免 CORS 拦截。
        const baseUrl = rewriteSameOriginBaseUrl(config.baseUrl);
        const response = await doFetch(`${baseUrl}${path}`, {
            ...options,
            headers: {...headers(), ...(options.headers || {})}
        });
        if (!response.ok) {
            const body = await readErrorBody(response);
            throw new AgentError(statusToCode(response.status), `模型请求失败（HTTP ${response.status}）`, {
                status: response.status,
                body
            });
        }
        return response;
    };

    return {
        id: config.id,
        type: config.type,
        config,

        async listModels() {
            const response = await request('/models', {method: 'GET'});
            const data = await response.json();
            return (data.data || data.models || []).map(item => ({
                id: item.id || item.name,
                contextWindow: Number(item.context_window || item.context_length) || 0,
                maxOutput: 0,
                capabilities: {}
            }));
        },

        async testConnection() {
            const startedAt = Date.now();
            try {
                const response = await request('/models', {method: 'GET'});
                await response.text();
                return {ok: true, latencyMs: Date.now() - startedAt};
            } catch (error) {
                return {
                    ok: false,
                    latencyMs: Date.now() - startedAt,
                    error: error.message || String(error),
                    code: error.code || ERROR_CODES.MODEL_REQUEST_FAILED
                };
            }
        },

        async *chat(requestBody, {signal} = {}) {
            const body = buildBody(requestBody);
            const response = await request('/chat/completions', {
                method: 'POST',
                body: JSON.stringify(body),
                ...(signal ? {signal} : {})
            });

            if (body.stream === false) {
                const data = await response.json();
                const choice = (data.choices && data.choices[0]) || {};
                const message = choice.message || {};
                if (message.content) yield {type: 'text', delta: message.content};
                if (Array.isArray(message.tool_calls)) {
                    for (const call of message.tool_calls) {
                        yield {
                            type: 'tool-call',
                            toolCall: {
                                id: call.id,
                                name: call.function && call.function.name,
                                arguments: (call.function && call.function.arguments) || '{}'
                            }
                        };
                    }
                }
                const usage = normalizeUsage(data.usage);
                if (usage) yield {type: 'usage', usage};
                yield {type: 'done'};
                return;
            }

            const toolBuffers = new Map();
            for await (const event of parseSSE(response.body)) {
                if (event.data === '[DONE]') break;
                if (!event.data) continue;
                let data;
                try {
                    data = JSON.parse(event.data);
                } catch (error) {
                    throw new AgentError(ERROR_CODES.MODEL_STREAM_FAILED, '模型流返回了无法解析的 JSON', {
                        sample: event.data.slice(0, 160)
                    });
                }
                const choice = (data.choices && data.choices[0]) || {};
                const delta = choice.delta || {};
                if (typeof delta.content === 'string' && delta.content) {
                    yield {type: 'text', delta: delta.content};
                }
                if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
                    yield {type: 'reasoning', delta: delta.reasoning_content};
                } else if (typeof delta.reasoning === 'string' && delta.reasoning) {
                    yield {type: 'reasoning', delta: delta.reasoning};
                }
                if (Array.isArray(delta.tool_calls)) {
                    for (const call of delta.tool_calls) {
                        const index = Number.isFinite(call.index) ? call.index : 0;
                        const current = toolBuffers.get(index) || {id: '', name: '', arguments: ''};
                        if (call.id) current.id = call.id;
                        if (call.function && call.function.name) current.name += call.function.name;
                        if (call.function && call.function.arguments) current.arguments += call.function.arguments;
                        toolBuffers.set(index, current);
                        yield {
                            type: 'tool-call',
                            toolCall: {
                                id: current.id,
                                name: current.name,
                                arguments: current.arguments
                            }
                        };
                    }
                }
                if (data.usage) {
                    const usage = normalizeUsage(data.usage);
                    if (usage) yield {type: 'usage', usage};
                }
            }
            yield {type: 'done'};
        }
    };
};
