/**
 * OpenAI Responses Provider（R13）
 * ---------------------------------------------------------------------------
 * 适配 POST /v1/responses 协议：
 *   - instructions + input（文本 / input_image / function_call / function_call_output）
 *   - 流式 SSE：response.output_text.delta、reasoning delta、
 *     function_call_arguments.delta / output_item.done、response.completed
 *   - 非流式 JSON：output 数组
 *   - reasoning.effort（由模型配置的推理档位 API 参数值传入）
 *   - usage：input_tokens / output_tokens / cached_tokens
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';
import {parseSSE} from '../sse.js';
import {rewriteSameOriginBaseUrl} from '../sameOriginProxy.js';

const statusToCode = status => {
    if (status === 401 || status === 403) return ERROR_CODES.MODEL_AUTH;
    if (status === 429) return ERROR_CODES.MODEL_RATE_LIMIT;
    if (status === 413) return ERROR_CODES.MODEL_CONTEXT_TOO_LONG;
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

const contentToText = content => {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map(part => {
            if (!part) return '';
            if (typeof part === 'string') return part;
            if (part.type === 'text') return part.text || '';
            if (part.type === 'input_text' || part.type === 'output_text') return part.text || '';
            return '';
        }).filter(Boolean).join('\n');
    }
    if (content && typeof content === 'object') return JSON.stringify(content);
    return '';
};

export const toResponsesInput = request => {
    const input = [];
    (request.messages || []).forEach(message => {
        if (!message || !message.role) return;
        if (message.role === 'tool') {
            input.push({
                type: 'function_call_output',
                call_id: message.toolCallId || message.callId || '',
                output: contentToText(message.content)
            });
            return;
        }
        if (message.role === 'assistant' || message.role === 'model') {
            const text = Array.isArray(message.contentParts)
                ? contentToText(message.contentParts)
                : (typeof message.content === 'string' ? message.content : '');
            if (text) {
                input.push({
                    role: 'assistant',
                    content: [{type: 'output_text', text}]
                });
            }
            (Array.isArray(message.toolCalls) ? message.toolCalls : []).forEach(call => {
                input.push({
                    type: 'function_call',
                    call_id: call.id || '',
                    name: call.name || '',
                    arguments: call.arguments || '{}'
                });
            });
            return;
        }
        // user / system / developer：system 由 instructions 承载，这里只有 user
        if (message.role === 'system' || message.role === 'developer') {
            const text = Array.isArray(message.contentParts)
                ? contentToText(message.contentParts)
                : contentToText(message.content);
            if (text) input.push({role: message.role, content: [{type: 'input_text', text}]});
            return;
        }
        if (Array.isArray(message.contentParts) && message.contentParts.length > 0) {
            const content = [];
            message.contentParts.forEach(part => {
                if (!part) return;
                if (part.type === 'text') {
                    content.push({type: 'input_text', text: part.text || ''});
                } else if (part.type === 'image_url') {
                    const url = (part.image_url && typeof part.image_url === 'object')
                        ? part.image_url.url
                        : (part.image_url || part.url || '');
                    if (url) content.push({type: 'input_image', image_url: url});
                }
            });
            input.push({role: 'user', content});
            return;
        }
        input.push({role: 'user', content: contentToText(message.content)});
    });
    return input;
};

export const toResponsesTools = tools => {
    if (!Array.isArray(tools) || tools.length === 0) return undefined;
    return tools.map(tool => ({
        type: 'function',
        name: tool.name,
        description: tool.description || '',
        parameters: tool.inputSchema || {type: 'object', properties: {}}
    }));
};

export const buildResponsesBody = request => {
    const reasoningEffort = typeof request.reasoningEffort === 'string' ? request.reasoningEffort.trim() : '';
    const tools = toResponsesTools(request.tools);
    return {
        model: request.model,
        input: toResponsesInput(request),
        ...(request.system ? {instructions: request.system} : {}),
        stream: request.stream !== false,
        store: false,
        ...(typeof request.temperature === 'number' ? {temperature: request.temperature} : {}),
        ...(typeof request.maxTokens === 'number' ? {max_output_tokens: request.maxTokens} : {}),
        ...(reasoningEffort ? {reasoning: {effort: reasoningEffort}} : {}),
        ...(tools ? {tools, tool_choice: 'auto'} : {})
    };
};

const normalizeUsage = usage => {
    if (!usage) return null;
    const inputDetails = usage.input_tokens_details || usage.prompt_tokens_details || {};
    return {
        inputTokens: Number(usage.input_tokens != null ? usage.input_tokens : usage.prompt_tokens) || 0,
        outputTokens: Number(usage.output_tokens != null ? usage.output_tokens : usage.completion_tokens) || 0,
        cachedTokens: Number(inputDetails.cached_tokens) || 0
    };
};

const extractNonStreamChunks = data => {
    const chunks = [];
    const output = Array.isArray(data && data.output) ? data.output : [];
    output.forEach(item => {
        if (!item || typeof item !== 'object') return;
        if (item.type === 'message' && Array.isArray(item.content)) {
            item.content.forEach(part => {
                if (part && (part.type === 'output_text' || part.type === 'text') && part.text) {
                    chunks.push({type: 'text', delta: part.text});
                }
            });
        } else if (item.type === 'reasoning') {
            const summaries = Array.isArray(item.summary) ? item.summary : [];
            summaries.forEach(part => {
                if (part && part.text) chunks.push({type: 'reasoning', delta: part.text});
            });
            (Array.isArray(item.content) ? item.content : []).forEach(part => {
                if (part && part.text) chunks.push({type: 'reasoning', delta: part.text});
            });
        } else if (item.type === 'function_call') {
            chunks.push({
                type: 'tool-call',
                toolCall: {
                    id: item.call_id || item.id || '',
                    name: item.name || '',
                    arguments: item.arguments || '{}'
                }
            });
        }
    });
    if (typeof data.output_text === 'string' && data.output_text && !chunks.some(c => c.type === 'text')) {
        chunks.unshift({type: 'text', delta: data.output_text});
    }
    return chunks;
};

export const createOpenAIResponsesProvider = (config, {fetchImpl, secretStore} = {}) => {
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
        let baseUrl = rewriteSameOriginBaseUrl(config.baseUrl);
        if (baseUrl.endsWith('/responses')) {
            if (path === '/responses') path = '';
            else baseUrl = baseUrl.slice(0, -('/responses'.length));
        }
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
            const body = buildResponsesBody(requestBody);
            const response = await request('/responses', {
                method: 'POST',
                body: JSON.stringify(body),
                ...(signal ? {signal} : {})
            });

            if (body.stream === false) {
                const data = await response.json();
                for (const chunk of extractNonStreamChunks(data)) yield chunk;
                const usage = normalizeUsage(data.usage);
                if (usage) yield {type: 'usage', usage};
                yield {type: 'done'};
                return;
            }

            const calls = new Map();
            let emittedText = false;
            let emittedUsage = false;
            let completedResponse = null;
            const keyOf = (data, fallback) => {
                if (data && data.output_index != null) return String(data.output_index);
                if (data && data.item_id != null && data.item_id !== '') return String(data.item_id);
                return String(fallback || '0');
            };

            const emitCall = (key, patch) => {
                const current = calls.get(key) || {id: '', name: '', arguments: ''};
                if (patch.id) current.id = patch.id;
                if (patch.name) current.name = patch.name;
                if (patch.arguments != null) current.arguments = patch.arguments;
                if (patch.appendArguments) current.arguments = (current.arguments || '') + patch.appendArguments;
                calls.set(key, current);
                return {
                    type: 'tool-call',
                    toolCall: {
                        id: current.id || `call_${key}`,
                        name: current.name || '',
                        arguments: current.arguments || '{}'
                    }
                };
            };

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
                const type = data.type || event.event || '';
                if (type === 'response.output_text.delta' && typeof data.delta === 'string' && data.delta) {
                    emittedText = true;
                    yield {type: 'text', delta: data.delta};
                } else if (type.includes('reasoning') && type.endsWith('.delta') && typeof data.delta === 'string' && data.delta) {
                    yield {type: 'reasoning', delta: data.delta};
                } else if (type === 'response.output_item.added' && data.item) {
                    const item = data.item;
                    if (item.type === 'function_call') {
                        yield emitCall(keyOf(data, item.id), {
                            id: item.call_id || item.id || '',
                            name: item.name || '',
                            arguments: item.arguments || ''
                        });
                    }
                } else if (type === 'response.function_call_arguments.delta') {
                    yield emitCall(keyOf(data), {appendArguments: typeof data.delta === 'string' ? data.delta : ''});
                } else if (type === 'response.function_call_arguments.done') {
                    yield emitCall(keyOf(data), {arguments: typeof data.arguments === 'string' ? data.arguments : ''});
                } else if (type === 'response.output_item.done' && data.item) {
                    const item = data.item;
                    if (item.type === 'function_call') {
                        yield emitCall(keyOf(data, item.id), {
                            id: item.call_id || item.id || '',
                            name: item.name || '',
                            arguments: item.arguments || '{}'
                        });
                    }
                } else if (type === 'response.completed' || type === 'response.incomplete') {
                    completedResponse = data.response || null;
                    if (completedResponse) {
                        if (!emittedText) {
                            for (const chunk of extractNonStreamChunks(completedResponse)) {
                                if (chunk.type === 'text') emittedText = true;
                                if (chunk.type !== 'tool-call') yield chunk;
                            }
                            const finalCalls = extractNonStreamChunks(completedResponse).filter(chunk => chunk.type === 'tool-call');
                            if (calls.size === 0 && finalCalls.length > 0) {
                                for (const chunk of finalCalls) yield chunk;
                            }
                        }
                        const usage = normalizeUsage(completedResponse.usage);
                        if (usage) {
                            emittedUsage = true;
                            yield {type: 'usage', usage};
                        }
                    }
                    if (type === 'response.incomplete') break;
                } else if (type === 'response.failed') {
                    const error = (data.response && data.response.error) || data.error || {};
                    throw new AgentError(
                        ERROR_CODES.MODEL_STREAM_FAILED,
                        error.message || '模型响应失败（response.failed）',
                        {code: error.code || '', body: data}
                    );
                } else if (type === 'error') {
                    const error = data.error || data;
                    throw new AgentError(
                        ERROR_CODES.MODEL_STREAM_FAILED,
                        error.message || '模型流返回错误事件',
                        {code: error.code || '', body: data}
                    );
                } else if (data.usage && !emittedUsage && !completedResponse) {
                    const usage = normalizeUsage(data.usage);
                    if (usage) {
                        emittedUsage = true;
                        yield {type: 'usage', usage};
                    }
                }
            }
            yield {type: 'done'};
        }
    };
};