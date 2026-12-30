/**
 * Anthropic Provider（R1）
 * ---------------------------------------------------------------------------
 * /v1/messages 协议：system 独立字段；工具调用与工具结果用 content blocks。
 * 支持流式 SSE（content_block_delta / message_delta）与非流式 JSON。
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';
import {parseSSE} from '../sse.js';

const ANTHROPIC_VERSION = '2023-06-01';

const statusToCode = status => {
    if (status === 401 || status === 403) return ERROR_CODES.MODEL_AUTH;
    if (status === 429) return ERROR_CODES.MODEL_RATE_LIMIT;
    if (status === 413) return ERROR_CODES.MODEL_CONTEXT_TOO_LONG;
    return ERROR_CODES.MODEL_REQUEST_FAILED;
};

const dataUrlToImageBlock = url => {
    const match = /^data:([^;,]+)?[^,]*;base64,(.*)$/s.exec(String(url || ''));
    if (match) {
        return {
            type: 'image',
            source: {
                type: 'base64',
                media_type: match[1] || 'image/png',
                data: match[2]
            }
        };
    }
    return {
        type: 'image',
        source: {type: 'url', url: String(url || '')}
    };
};

export const toAnthropicMessages = request => {
    const messages = [];
    (request.messages || []).forEach(message => {
        if (message.role === 'system') return;
        if (message.role === 'tool') {
            messages.push({
                role: 'user',
                content: [{
                    type: 'tool_result',
                    tool_use_id: message.toolCallId || '',
                    content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content || '')
                }]
            });
            return;
        }
        if (message.role === 'assistant' && Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
            const blocks = [];
            if (typeof message.content === 'string' && message.content) {
                blocks.push({type: 'text', text: message.content});
            }
            message.toolCalls.forEach(call => {
                let input = {};
                try {
                    input = JSON.parse(call.arguments || '{}');
                } catch (error) {
                    input = {};
                }
                blocks.push({type: 'tool_use', id: call.id, name: call.name, input});
            });
            messages.push({role: 'assistant', content: blocks});
            return;
        }
        if (Array.isArray(message.contentParts) && message.contentParts.length > 0 && message.role !== 'assistant') {
            const blocks = [];
            message.contentParts.forEach(part => {
                if (!part) return;
                if (part.type === 'text') {
                    const text = part.text || '';
                    if (text) blocks.push({type: 'text', text});
                } else if (part.type === 'image_url') {
                    const url = (part.image_url && typeof part.image_url === 'object')
                        ? part.image_url.url
                        : (part.image_url || part.url || '');
                    if (url) blocks.push(dataUrlToImageBlock(url));
                }
            });
            messages.push({role: 'user', content: blocks.length > 0 ? blocks : ''});
            return;
        }
        messages.push({
            role: message.role === 'assistant' ? 'assistant' : 'user',
            content: typeof message.content === 'string' ? message.content : ''
        });
    });
    return messages;
};

const toToolSchema = tools => {
    if (!Array.isArray(tools) || tools.length === 0) return undefined;
    return tools.map(tool => ({
        name: tool.name,
        description: tool.description || '',
        input_schema: tool.inputSchema || {type: 'object', properties: {}}
    }));
};

const normalizeUsage = usage => {
    if (!usage) return null;
    return {
        inputTokens: Number(usage.input_tokens) || 0,
        outputTokens: Number(usage.output_tokens) || 0,
        cachedTokens: Number(usage.cache_read_input_tokens) || 0
    };
};

export const createAnthropicProvider = (config, {fetchImpl, secretStore} = {}) => {
    const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) throw new Error('当前环境没有 fetch');

    const apiKey = () => {
        if (config.apiKey) return config.apiKey;
        if (config.apiKeyRef && secretStore) return secretStore.get(config.apiKeyRef) || '';
        return '';
    };

    const headers = () => ({
        'Content-Type': 'application/json',
        'anthropic-version': ANTHROPIC_VERSION,
        ...(apiKey() ? {'x-api-key': apiKey()} : {}),
        ...(config.headers || {})
    });

    const request = async (path, options = {}) => {
        const response = await doFetch(`${config.baseUrl}${path}`, {
            ...options,
            headers: {...headers(), ...(options.headers || {})}
        });
        if (!response.ok) {
            let body = '';
            try {
                body = (await response.text()).slice(0, 800);
            } catch (error) {
                // ignore
            }
            throw new AgentError(statusToCode(response.status), `Anthropic 请求失败（HTTP ${response.status}）`, {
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
            const response = await request('/v1/models', {method: 'GET'});
            const data = await response.json();
            return (data.data || []).map(item => ({
                id: item.id,
                contextWindow: Number(item.context_window) || 0,
                maxOutput: Number(item.max_output_tokens) || 0,
                capabilities: {}
            }));
        },

        async testConnection() {
            const startedAt = Date.now();
            try {
                const response = await request('/v1/models', {method: 'GET'});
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
            const reasoningEffort = typeof requestBody.reasoningEffort === 'string' ? requestBody.reasoningEffort.trim() : '';
            const body = {
                model: requestBody.model,
                max_tokens: requestBody.maxTokens || 4096,
                messages: toAnthropicMessages(requestBody),
                stream: requestBody.stream !== false,
                ...(requestBody.system ? {system: requestBody.system} : {}),
                ...(typeof requestBody.temperature === 'number' ? {temperature: requestBody.temperature} : {}),
                ...(reasoningEffort ? {output_config: {effort: reasoningEffort}} : {}),
                ...(toToolSchema(requestBody.tools) ? {tools: toToolSchema(requestBody.tools)} : {})
            };
            const response = await request('/v1/messages', {
                method: 'POST',
                body: JSON.stringify(body),
                ...(signal ? {signal} : {})
            });

            if (body.stream === false) {
                const data = await response.json();
                for (const block of (data.content || [])) {
                    if (block.type === 'thinking' && block.thinking) {
                        yield {type: 'reasoning', delta: block.thinking};
                    }
                }
                const text = (data.content || [])
                    .filter(block => block.type === 'text')
                    .map(block => block.text)
                    .join('');
                if (text) yield {type: 'text', delta: text};
                for (const block of (data.content || []).filter(item => item.type === 'tool_use')) {
                    yield {
                        type: 'tool-call',
                        toolCall: {
                            id: block.id,
                            name: block.name,
                            arguments: JSON.stringify(block.input || {})
                        }
                    };
                }
                const usage = normalizeUsage(data.usage);
                if (usage) yield {type: 'usage', usage};
                yield {type: 'done'};
                return;
            }

            const toolBlocks = new Map();
            let inputTokens = 0;
            let outputTokens = 0;
            for await (const event of parseSSE(response.body)) {
                if (!event.data) continue;
                let data;
                try {
                    data = JSON.parse(event.data);
                } catch (error) {
                    throw new AgentError(ERROR_CODES.MODEL_STREAM_FAILED, 'Anthropic 流返回了无法解析的 JSON', {
                        sample: event.data.slice(0, 160)
                    });
                }
                const type = data.type || event.event;
                if (type === 'message_start' && data.message && data.message.usage) {
                    inputTokens = Number(data.message.usage.input_tokens) || 0;
                } else if (type === 'content_block_start') {
                    const block = data.content_block || {};
                    if (block.type === 'tool_use') {
                        toolBlocks.set(data.index, {id: block.id, name: block.name, json: ''});
                    }
                } else if (type === 'content_block_delta') {
                    const delta = data.delta || {};
                    if (delta.type === 'text_delta' && delta.text) {
                        yield {type: 'text', delta: delta.text};
                    } else if (delta.type === 'input_json_delta') {
                        const current = toolBlocks.get(data.index);
                        if (current) current.json += delta.partial_json || '';
                    } else if (delta.type === 'thinking_delta' && delta.thinking) {
                        yield {type: 'reasoning', delta: delta.thinking};
                    }
                } else if (type === 'content_block_stop') {
                    const current = toolBlocks.get(data.index);
                    if (current) {
                        yield {
                            type: 'tool-call',
                            toolCall: {
                                id: current.id,
                                name: current.name,
                                arguments: current.json || '{}'
                            }
                        };
                        toolBlocks.delete(data.index);
                    }
                } else if (type === 'message_delta' && data.usage) {
                    outputTokens = Number(data.usage.output_tokens) || 0;
                } else if (type === 'message_stop') {
                    break;
                }
            }
            yield {
                type: 'usage',
                usage: {inputTokens, outputTokens}
            };
            yield {type: 'done'};
        }
    };
};
