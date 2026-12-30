/**
 * Ollama Provider（R1）
 * ---------------------------------------------------------------------------
 * 本地模型：/api/chat NDJSON 流；/api/tags 发现模型。
 * 工具调用参数在 Ollama 里是对象，这里统一转成 JSON 字符串。
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';
import {readNDJSON} from '../sse.js';

const toOllamaMessages = request => {
    const messages = [];
    if (request.system) messages.push({role: 'system', content: request.system});
    (request.messages || []).forEach(message => {
        const output = {role: message.role === 'tool' ? 'tool' : message.role};
        if (typeof message.content === 'string') output.content = message.content;
        if (Array.isArray(message.contentParts)) {
            output.content = message.contentParts
                .filter(part => part.type === 'text')
                .map(part => part.text || '')
                .join('\n');
            const images = message.contentParts
                .filter(part => part && part.type === 'image_url')
                .map(part => {
                    const url = (part.image_url && typeof part.image_url === 'object')
                        ? part.image_url.url
                        : (part.image_url || part.url || '');
                    const match = /^data:[^,]*;base64,(.*)$/s.exec(String(url || ''));
                    return match ? match[1] : '';
                })
                .filter(Boolean);
            if (images.length > 0) output.images = images;
        }
        if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
            output.tool_calls = message.toolCalls.map(call => ({
                function: {
                    name: call.name,
                    arguments: (() => {
                        try {
                            return JSON.parse(call.arguments || '{}');
                        } catch (error) {
                            return {};
                        }
                    })()
                }
            }));
        }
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

export const createOllamaProvider = (config, {fetchImpl} = {}) => {
    const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) throw new Error('当前环境没有 fetch');

    const headers = () => ({'Content-Type': 'application/json', ...(config.headers || {})});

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
            throw new AgentError(
                response.status === 404 ? ERROR_CODES.MODEL_NOT_CONFIGURED : ERROR_CODES.MODEL_REQUEST_FAILED,
                `Ollama 请求失败（HTTP ${response.status}）`,
                {status: response.status, body}
            );
        }
        return response;
    };

    return {
        id: config.id,
        type: config.type,
        config,

        async listModels() {
            const response = await request('/api/tags', {method: 'GET'});
            const data = await response.json();
            return (data.models || []).map(item => ({
                id: item.name || item.model,
                contextWindow: 0,
                maxOutput: 0,
                capabilities: {}
            }));
        },

        async testConnection() {
            const startedAt = Date.now();
            try {
                const response = await request('/api/tags', {method: 'GET'});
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
            let think;
            if (reasoningEffort) {
                const lower = reasoningEffort.toLowerCase();
                if (lower === 'off' || lower === 'none' || lower === 'false') think = false;
                else if (lower === 'true') think = true;
                else if (['low', 'medium', 'high'].includes(lower)) think = lower;
                else think = true;
            }
            const options = {
                ...(typeof requestBody.temperature === 'number' ? {temperature: requestBody.temperature} : {}),
                ...(typeof requestBody.maxTokens === 'number' ? {num_predict: requestBody.maxTokens} : {})
            };
            const body = {
                model: requestBody.model,
                messages: toOllamaMessages(requestBody),
                stream: requestBody.stream !== false,
                ...(Object.keys(options).length > 0 ? {options} : {}),
                ...(think !== undefined ? {think} : {}),
                ...(toToolSchema(requestBody.tools) ? {tools: toToolSchema(requestBody.tools)} : {})
            };
            const response = await request('/api/chat', {
                method: 'POST',
                body: JSON.stringify(body),
                ...(signal ? {signal} : {})
            });

            if (body.stream === false) {
                const data = await response.json();
                const message = data.message || {};
                if (message.thinking) yield {type: 'reasoning', delta: message.thinking};
                if (message.content) yield {type: 'text', delta: message.content};
                for (const call of (message.tool_calls || [])) {
                    yield {
                        type: 'tool-call',
                        toolCall: {
                            id: call.id || '',
                            name: call.function && call.function.name,
                            arguments: JSON.stringify((call.function && call.function.arguments) || {})
                        }
                    };
                }
                if (data.prompt_eval_count || data.eval_count) {
                    yield {
                        type: 'usage',
                        usage: {
                            inputTokens: Number(data.prompt_eval_count) || 0,
                            outputTokens: Number(data.eval_count) || 0
                        }
                    };
                }
                yield {type: 'done'};
                return;
            }

            for await (const data of readNDJSON(response.body)) {
                const message = data.message || {};
                if (message.thinking) yield {type: 'reasoning', delta: message.thinking};
                if (message.content) yield {type: 'text', delta: message.content};
                for (const call of (message.tool_calls || [])) {
                    yield {
                        type: 'tool-call',
                        toolCall: {
                            id: call.id || '',
                            name: call.function && call.function.name,
                            arguments: JSON.stringify((call.function && call.function.arguments) || {})
                        }
                    };
                }
                if (data.done && (data.prompt_eval_count || data.eval_count)) {
                    yield {
                        type: 'usage',
                        usage: {
                            inputTokens: Number(data.prompt_eval_count) || 0,
                            outputTokens: Number(data.eval_count) || 0
                        }
                    };
                }
                if (data.done) break;
            }
            yield {type: 'done'};
        }
    };
};
