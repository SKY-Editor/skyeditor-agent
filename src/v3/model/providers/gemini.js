/**
 * Gemini Provider（R1）
 * ---------------------------------------------------------------------------
 * generateContent / streamGenerateContent（alt=sse）。
 * system 走 systemInstruction；工具调用走 functionCall / functionResponse。
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';
import {parseSSE} from '../sse.js';

const statusToCode = status => {
    if (status === 401 || status === 403) return ERROR_CODES.MODEL_AUTH;
    if (status === 429) return ERROR_CODES.MODEL_RATE_LIMIT;
    if (status === 400 || status === 413) return ERROR_CODES.MODEL_CONTEXT_TOO_LONG;
    return ERROR_CODES.MODEL_REQUEST_FAILED;
};

const toGeminiImagePart = url => {
    const value = String(url || '');
    const match = /^data:([^;,]+)?[^,]*;base64,(.*)$/s.exec(value);
    if (match) {
        return {inlineData: {mimeType: match[1] || 'image/png', data: match[2]}};
    }
    return {fileData: {mimeType: 'image/jpeg', fileUri: value}};
};

const toGeminiParts = message => {
    if (Array.isArray(message.contentParts) && message.contentParts.length > 0) {
        const parts = [];
        message.contentParts.forEach(part => {
            if (!part) return;
            if (part.type === 'text') {
                if (part.text) parts.push({text: part.text});
            } else if (part.type === 'image_url') {
                const url = (part.image_url && typeof part.image_url === 'object')
                    ? part.image_url.url
                    : (part.image_url || part.url || '');
                if (url) parts.push(toGeminiImagePart(url));
            }
        });
        return parts.length > 0 ? parts : [{text: ''}];
    }
    return [{text: typeof message.content === 'string' ? message.content : ''}];
};

const toGeminiContents = request => {
    const contents = [];
    (request.messages || []).forEach(message => {
        if (message.role === 'system') return;
        if (message.role === 'tool') {
            contents.push({
                role: 'user',
                parts: [{
                    functionResponse: {
                        name: message.toolName || 'tool',
                        response: {
                            result: typeof message.content === 'string'
                                ? message.content
                                : JSON.stringify(message.content || '')
                        }
                    }
                }]
            });
            return;
        }
        if (message.role === 'assistant' && Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
            const parts = [];
            if (typeof message.content === 'string' && message.content) parts.push({text: message.content});
            message.toolCalls.forEach(call => {
                let args = {};
                try {
                    args = JSON.parse(call.arguments || '{}');
                } catch (error) {
                    args = {};
                }
                parts.push({functionCall: {name: call.name, args}});
            });
            contents.push({role: 'model', parts});
            return;
        }
        contents.push({
            role: message.role === 'assistant' ? 'model' : 'user',
            parts: toGeminiParts(message)
        });
    });
    return contents;
};

const toToolSchema = tools => {
    if (!Array.isArray(tools) || tools.length === 0) return undefined;
    return [{
        functionDeclarations: tools.map(tool => ({
            name: tool.name,
            description: tool.description || '',
            parameters: tool.inputSchema || {type: 'object', properties: {}}
        }))
    }];
};

const normalizeUsage = usage => {
    if (!usage) return null;
    return {
        inputTokens: Number(usage.promptTokenCount) || 0,
        outputTokens: Number(usage.candidatesTokenCount) || 0,
        cachedTokens: Number(usage.cachedContentTokenCount) || 0
    };
};

export const createGeminiProvider = (config, {fetchImpl, secretStore} = {}) => {
    const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) throw new Error('当前环境没有 fetch');

    const apiKey = () => {
        if (config.apiKey) return config.apiKey;
        if (config.apiKeyRef && secretStore) return secretStore.get(config.apiKeyRef) || '';
        return '';
    };

    const withKey = url => {
        const key = apiKey();
        if (!key) return url;
        return `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
    };

    const request = async (path, options = {}) => {
        const response = await doFetch(withKey(`${config.baseUrl}${path}`), {
            ...options,
            headers: {'Content-Type': 'application/json', ...(config.headers || {}), ...(options.headers || {})}
        });
        if (!response.ok) {
            let body = '';
            try {
                body = (await response.text()).slice(0, 800);
            } catch (error) {
                // ignore
            }
            throw new AgentError(statusToCode(response.status), `Gemini 请求失败（HTTP ${response.status}）`, {
                status: response.status,
                body
            });
        }
        return response;
    };

    const buildBody = requestBody => {
        const reasoningEffort = typeof requestBody.reasoningEffort === 'string' ? requestBody.reasoningEffort.trim() : '';
        let thinkingConfig;
        if (reasoningEffort) {
            if (/^\d+$/.test(reasoningEffort)) {
                thinkingConfig = {thinkingBudget: Number(reasoningEffort)};
            } else if (reasoningEffort === 'off' || reasoningEffort === 'none') {
                thinkingConfig = {thinkingBudget: 0};
            } else {
                thinkingConfig = {thinkingLevel: reasoningEffort, includeThoughts: true};
            }
        }
        return {
            contents: toGeminiContents(requestBody),
            ...(requestBody.system ? {systemInstruction: {parts: [{text: requestBody.system}]}} : {}),
            ...(toToolSchema(requestBody.tools) ? {tools: toToolSchema(requestBody.tools)} : {}),
            generationConfig: {
                ...(typeof requestBody.temperature === 'number' ? {temperature: requestBody.temperature} : {}),
                ...(typeof requestBody.maxTokens === 'number' ? {maxOutputTokens: requestBody.maxTokens} : {}),
                ...(thinkingConfig ? {thinkingConfig} : {})
            }
        };
    };

    return {
        id: config.id,
        type: config.type,
        config,

        async listModels() {
            const response = await request('/models', {method: 'GET'});
            const data = await response.json();
            return (data.models || []).map(item => ({
                id: (item.name || '').replace(/^models\//, ''),
                contextWindow: Number(item.inputTokenLimit) || 0,
                maxOutput: Number(item.outputTokenLimit) || 0,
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
            const stream = requestBody.stream !== false;
            const path = `/models/${encodeURIComponent(requestBody.model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
            const response = await request(path, {
                method: 'POST',
                body: JSON.stringify(buildBody(requestBody)),
                ...(signal ? {signal} : {})
            });

            if (!stream) {
                const data = await response.json();
                const candidate = (data.candidates && data.candidates[0]) || {};
                const parts = (candidate.content && candidate.content.parts) || [];
                for (const part of parts) {
                    if (part.thought && part.text) yield {type: 'reasoning', delta: part.text};
                }
                const text = parts.filter(part => part.text && !part.thought).map(part => part.text).join('');
                if (text) yield {type: 'text', delta: text};
                for (const part of parts.filter(item => item.functionCall)) {
                    yield {
                        type: 'tool-call',
                        toolCall: {
                            id: `gemini_${part.functionCall.name}`,
                            name: part.functionCall.name,
                            arguments: JSON.stringify(part.functionCall.args || {})
                        }
                    };
                }
                const usage = normalizeUsage(data.usageMetadata);
                if (usage) yield {type: 'usage', usage};
                yield {type: 'done'};
                return;
            }

            let usage = null;
            for await (const event of parseSSE(response.body)) {
                if (!event.data) continue;
                let data;
                try {
                    data = JSON.parse(event.data);
                } catch (error) {
                    throw new AgentError(ERROR_CODES.MODEL_STREAM_FAILED, 'Gemini 流返回了无法解析的 JSON', {
                        sample: event.data.slice(0, 160)
                    });
                }
                const candidate = (data.candidates && data.candidates[0]) || {};
                const parts = (candidate.content && candidate.content.parts) || [];
                for (const part of parts) {
                    if (part.text && part.thought) yield {type: 'reasoning', delta: part.text};
                    else if (part.text) yield {type: 'text', delta: part.text};
                    if (part.functionCall) {
                        yield {
                            type: 'tool-call',
                            toolCall: {
                                id: `gemini_${part.functionCall.name}`,
                                name: part.functionCall.name,
                                arguments: JSON.stringify(part.functionCall.args || {})
                            }
                        };
                    }
                }
                if (data.usageMetadata) usage = normalizeUsage(data.usageMetadata);
            }
            yield {type: 'usage', usage: usage || {inputTokens: 0, outputTokens: 0}};
            yield {type: 'done'};
        }
    };
};
