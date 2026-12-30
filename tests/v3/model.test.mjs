import test from 'node:test';
import assert from 'node:assert/strict';

import {
    normalizeProviderConfig,
    normalizeReasoningConfig,
    REASONING_LEVELS,
    createModelRegistry
} from '../../src/v3/model/modelRegistry.js';
import {createOpenAICompatibleProvider} from '../../src/v3/model/providers/openaiCompatible.js';
import {
    createOpenAIResponsesProvider,
    buildResponsesBody,
    toResponsesInput,
    toResponsesTools
} from '../../src/v3/model/providers/openaiResponses.js';
import {createAnthropicProvider, toAnthropicMessages} from '../../src/v3/model/providers/anthropic.js';
import {createGeminiProvider} from '../../src/v3/model/providers/gemini.js';
import {rewriteSameOriginBaseUrl} from '../../src/v3/model/sameOriginProxy.js';
import {createOllamaProvider} from '../../src/v3/model/providers/ollama.js';
import {parseSSE, stringToStream} from '../../src/v3/model/sse.js';
import {ChatClient} from '../../src/v3/model/chatClient.js';
import {TokenMeter, TOKEN_USAGE_STORAGE_KEY} from '../../src/v3/token/meter.js';
import {createSecretStore} from '../../src/v3/model/secretStore.js';
import {createPricingTable, calculateCost} from '../../src/v3/token/pricing.js';
import {createKernel} from '../../src/v3/core/kernel.js';
import {createStubHost} from '../../src/v3/host/hostContract.js';
import {createAgentStack} from '../../src/v3/runtime/createAgentStack.js';
import {
    saveModelConfig,
    loadModelConfig,
    clearModelConfig,
    MODEL_CONFIG_KEY
} from '../../src/v3/model/modelStore.js';

const providerConfig = (overrides = {}) => ({
    id: 'test',
    type: 'openai-compatible',
    label: '测试 Provider',
    baseUrl: 'https://example.com/v1',
    apiKeyRef: 'test-key',
    models: [{
        id: 'test-model',
        contextWindow: 8192,
        maxOutput: 2048,
        capabilities: {tools: true, streaming: true}
    }],
    ...overrides
});

const sseResponse = text => new Response(stringToStream(text), {
    status: 200,
    headers: {'content-type': 'text/event-stream'}
});

test('ProviderConfig：校验、默认能力与脱敏', () => {
    const config = normalizeProviderConfig(providerConfig({
        headers: {Authorization: 'Bearer secret'}
    }));
    assert.equal(config.id, 'test');
    assert.equal(config.models[0].capabilities.tools, true);
    assert.equal(config.models[0].capabilities.vision, false);

    const registry = createModelRegistry({providers: [config]});
    const safe = registry.toSafeJSON();
    assert.equal(safe.providers[0].headers.Authorization, '***');
    assert.equal(safe.providers[0].apiKeyRef, 'test-key');

    assert.throws(
        () => normalizeProviderConfig(providerConfig({type: 'unknown'})),
        /未知 Provider type/
    );
    assert.throws(
        () => normalizeProviderConfig(providerConfig({models: []})),
        /至少需要一个模型/
    );
});

test('ModelRegistry：provider/model、纯模型名、路由与未配置', () => {
    const registry = createModelRegistry({
        providers: [providerConfig()],
        routing: {default: 'test/test-model'}
    });
    assert.equal(registry.resolve('default').model.id, 'test-model');
    assert.equal(registry.resolve('test/test-model').provider.id, 'test');
    assert.equal(registry.resolve('test-model').model.id, 'test-model');
    assert.throws(() => registry.resolve('missing'), /找不到模型/);
    assert.throws(() => registry.resolve('missing/x'), /Provider 不存在/);
});

test('SSE 解析：多行 data 与 event 字段', async () => {
    const stream = stringToStream('event: message\ndata: {"a":1}\n\ndata: [DONE]\n\n');
    const events = [];
    for await (const event of parseSSE(stream)) events.push(event);
    assert.equal(events[0].event, 'message');
    assert.equal(events[0].data, '{"a":1}');
    assert.equal(events[1].data, '[DONE]');
});

test('OpenAI 兼容：流式文本 / 工具分片 / usage', async () => {
    const sse = [
        'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"project__getOverview","arguments":"{\\"a\\":"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n',
        'data: [DONE]\n\n'
    ].join('');
    const provider = createOpenAICompatibleProvider(providerConfig(), {
        fetchImpl: async () => sseResponse(sse)
    });
    const chunks = [];
    for await (const chunk of provider.chat({
        model: 'test-model',
        system: 'sys',
        messages: [{role: 'user', content: 'hi'}],
        tools: [{name: 'project__getOverview', description: 'x', inputSchema: {type: 'object'}}]
    })) {
        chunks.push(chunk);
    }
    assert.equal(chunks.filter(chunk => chunk.type === 'text').map(chunk => chunk.delta).join(''), '你好');
    const tool = chunks.filter(chunk => chunk.type === 'tool-call').pop();
    assert.equal(tool.toolCall.name, 'project__getOverview');
    assert.equal(tool.toolCall.arguments, '{"a":1}');
    const usage = chunks.find(chunk => chunk.type === 'usage');
    assert.equal(usage.usage.inputTokens, 10);
    assert.equal(usage.usage.outputTokens, 2);
    assert.equal(chunks[chunks.length - 1].type, 'done');
});

test('OpenAI 兼容：非流式 JSON', async () => {
    const provider = createOpenAICompatibleProvider(providerConfig(), {
        fetchImpl: async () => new Response(JSON.stringify({
            choices: [{
                message: {
                    content: '非流式回答',
                    tool_calls: [{id: 'c1', function: {name: 'runtime__getFps', arguments: '{}'}}]
                }
            }],
            usage: {prompt_tokens: 4, completion_tokens: 3}
        }), {status: 200, headers: {'content-type': 'application/json'}})
    });
    const chunks = [];
    for await (const chunk of provider.chat({
        model: 'test-model',
        messages: [{role: 'user', content: 'hi'}],
        stream: false
    })) {
        chunks.push(chunk);
    }
    assert.equal(chunks.find(chunk => chunk.type === 'text').delta, '非流式回答');
    assert.equal(chunks.find(chunk => chunk.type === 'tool-call').toolCall.name, 'runtime__getFps');
    assert.equal(chunks[chunks.length - 1].type, 'done');
});

test('Ollama：NDJSON 流与 usage', async () => {
    const ndjson = [
        '{"message":{"content":"你"},"done":false}\n',
        '{"message":{"content":"好"},"done":false}\n',
        '{"done":true,"prompt_eval_count":5,"eval_count":2}\n'
    ].join('');
    const provider = createOllamaProvider({
        id: 'local',
        type: 'ollama',
        baseUrl: 'http://localhost:11434',
        models: [],
        headers: {}
    }, {
        fetchImpl: async () => new Response(stringToStream(ndjson), {status: 200})
    });
    const chunks = [];
    for await (const chunk of provider.chat({
        model: 'qwen',
        messages: [{role: 'user', content: 'hi'}]
    })) {
        chunks.push(chunk);
    }
    assert.equal(chunks.filter(chunk => chunk.type === 'text').map(chunk => chunk.delta).join(''), '你好');
    const usage = chunks.find(chunk => chunk.type === 'usage');
    assert.equal(usage.usage.inputTokens, 5);
    assert.equal(usage.usage.outputTokens, 2);
});

test('ChatClient：429 重试后成功', async () => {
    let calls = 0;
    const registry = createModelRegistry({
        providers: [providerConfig()],
        routing: {default: 'test/test-model'}
    });
    const client = new ChatClient({
        registry,
        retry: {maxRetries: 2, baseDelayMs: 0},
        fetchImpl: async () => {
            calls += 1;
            if (calls < 3) {
                return new Response('rate limited', {status: 429});
            }
            return sseResponse('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
        }
    });
    const chunks = [];
    for await (const chunk of client.stream({
        model: 'default',
        messages: [{role: 'user', content: 'hi'}]
    })) {
        chunks.push(chunk);
    }
    assert.equal(calls, 3);
    assert.equal(chunks.filter(chunk => chunk.type === 'text').map(chunk => chunk.delta).join(''), 'ok');
});

test('ChatClient：Provider retryPolicy=all 会重试鉴权错误', async () => {
    let calls = 0;
    const registry = createModelRegistry({
        providers: [providerConfig({retryPolicy: 'all'})],
        routing: {default: 'test/test-model'}
    });
    const client = new ChatClient({
        registry,
        retry: {maxRetries: 2, baseDelayMs: 0},
        fetchImpl: async () => {
            calls += 1;
            if (calls === 1) return new Response('unauthorized', {status: 401});
            return sseResponse('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
        }
    });
    const chunks = [];
    for await (const chunk of client.stream({
        model: 'default',
        messages: [{role: 'user', content: 'hi'}]
    })) {
        chunks.push(chunk);
    }
    assert.equal(calls, 2);
    assert.equal(chunks.filter(chunk => chunk.type === 'text').map(chunk => chunk.delta).join(''), 'ok');
});

test('ProviderConfig：retryPolicy 规范化默认值并随 ModelStore 持久化', () => {
    assert.equal(normalizeProviderConfig(providerConfig()).retryPolicy, 'default');
    assert.equal(normalizeProviderConfig(providerConfig({retryPolicy: 'all'})).retryPolicy, 'all');
    assert.equal(normalizeProviderConfig(providerConfig({retryPolicy: 'unknown'})).retryPolicy, 'default');

    const storage = memoryStorage();
    const provider = normalizeProviderConfig(providerConfig({retryPolicy: 'transient'}));
    assert.equal(saveModelConfig({providers: [provider], routing: {default: 'test/test-model'}}, storage), true);
    const loaded = loadModelConfig(storage);
    assert.equal(loaded.providers[0].retryPolicy, 'transient');
});

test('ChatClient：Token 预算超限直接报错', async () => {
    const registry = createModelRegistry({
        providers: [providerConfig()],
        routing: {default: 'test/test-model'}
    });
    const meter = new TokenMeter({limits: {turnRatio: 0.001}});
    const client = new ChatClient({registry, meter, fetchImpl: async () => sseResponse('')});
    const chunks = [];
    for await (const chunk of client.stream({
        model: 'default',
        messages: [{role: 'user', content: '这是一段足够长的输入，用来触发预算阻断'}]
    })) {
        chunks.push(chunk);
    }
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].type, 'error');
    assert.equal(chunks[0].error.code, 'E_TOKEN_BUDGET_EXCEEDED');
});

test('ChatClient：task 预算超限提示本地防失控保护，并说明新消息会重置预算', async () => {
    let fetched = 0;
    const registry = createModelRegistry({
        providers: [providerConfig({
            models: [{
                id: 'test-model',
                contextWindow: 64000,
                maxOutput: 1024,
                capabilities: {tools: true, streaming: true}
            }]
        })],
        routing: {default: 'test/test-model'}
    });
    const meter = new TokenMeter({limits: {task: 200000}});
    meter.record({model: 'm', inputTokens: 190000, outputTokens: 15491});
    const client = new ChatClient({
        registry,
        meter,
        fetchImpl: async () => {
            fetched += 1;
            return sseResponse('');
        }
    });
    const chunks = [];
    for await (const chunk of client.stream({
        model: 'default',
        messages: [{role: 'user', content: '继续'}]
    })) {
        chunks.push(chunk);
    }
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].type, 'error');
    assert.equal(chunks[0].error.code, 'E_TOKEN_BUDGET_EXCEEDED');
    assert.equal(chunks[0].error.details.scope, 'task');
    assert.match(chunks[0].error.message, /^本地 Token 预算超限（本任务）：\d+ \/ 200000/);
    assert.match(chunks[0].error.message, /不是模型服务商扣费或额度限制/);
    assert.match(chunks[0].error.message, /发送新消息会重新计算本任务预算/);
    assert.equal(fetched, 0);
});

test('TokenMeter：累计、校正与任务预算', () => {
    const meter = new TokenMeter({limits: {task: 100, session: 1000, day: 1000}});
    meter.record({model: 'm', inputTokens: 50, outputTokens: 20, estimatedInput: 60});
    assert.equal(meter.getTaskUsage().totalTokens, 70);
    assert.ok(meter.getCorrectionFactor() > 0.5);

    const blocked = meter.check({contextWindow: 1000, estimatedInput: 30, maxOutput: 10});
    assert.equal(blocked.ok, false);
    assert.equal(blocked.scope, 'task');

    const pricing = createPricingTable({m: {input: 1, output: 2, currency: 'USD'}});
    const cost = calculateCost({pricing: pricing.get('m'), inputTokens: 1000000, outputTokens: 500000});
    assert.equal(cost.cost, 2);
    assert.equal(cost.priced, true);
});

test('TokenMeter：任务 / 会话 / 今日 / byModel 用量持久化，刷新后不重置', () => {
    const storage = memoryStorage();
    const first = new TokenMeter({storage, storageKey: TOKEN_USAGE_STORAGE_KEY});
    first.setActiveSession('sess-1', null);
    first.record({model: 'deepseek-chat', inputTokens: 100, outputTokens: 25});
    assert.equal(first.getTaskUsage().totalTokens, 125);
    assert.equal(first.getSessionUsage().totalTokens, 125);
    assert.equal(first.getDayUsage().totalTokens, 125);
    assert.equal(first.getByModel()['deepseek-chat'].totalTokens, 125);

    // 模拟刷新：新实例从同一 storage 恢复全部统计
    const reloaded = new TokenMeter({storage, storageKey: TOKEN_USAGE_STORAGE_KEY});
    assert.equal(reloaded.getTaskUsage().totalTokens, 125);
    assert.equal(reloaded.getSessionUsage().totalTokens, 125);
    assert.equal(reloaded.getSessionUsage('sess-1').totalTokens, 125);
    assert.equal(reloaded.getSessionUsage('other-session'), null);
    assert.equal(reloaded.getDayUsage().totalTokens, 125);
    assert.equal(reloaded.getByModel()['deepseek-chat'].requests, 1);

    // 切换会话：本会话跟随会话快照，任务/今日/byModel 继续累计
    reloaded.setActiveSession('sess-2', {inputTokens: 30, outputTokens: 10, totalTokens: 40, requests: 1});
    reloaded.record({model: 'deepseek-chat', inputTokens: 5, outputTokens: 5});
    assert.equal(reloaded.getSessionUsage().totalTokens, 50);
    assert.equal(reloaded.getTaskUsage().totalTokens, 135);
    assert.equal(reloaded.getDayUsage().totalTokens, 135);

    const afterSwitch = new TokenMeter({storage, storageKey: TOKEN_USAGE_STORAGE_KEY});
    assert.equal(afterSwitch.getSessionUsage().totalTokens, 50);
    assert.equal(afterSwitch.getTaskUsage().totalTokens, 135);
    assert.equal(afterSwitch.getDayUsage().totalTokens, 135);

    // 损坏存储不抛错，回到零值
    storage.setItem(TOKEN_USAGE_STORAGE_KEY, '{bad json');
    const recovered = new TokenMeter({storage, storageKey: TOKEN_USAGE_STORAGE_KEY});
    assert.equal(recovered.getTaskUsage().totalTokens, 0);
});

test('TokenMeter：每日历史用量按日期/模型持久化，旧存储可迁入今日，供详细用量查询使用', () => {
    const storage = memoryStorage();
    let current = new Date(2026, 11, 19, 10, 0, 0);
    const meter = new TokenMeter({storage, storageKey: TOKEN_USAGE_STORAGE_KEY, now: () => current});
    meter.record({model: 'gpt-5', inputTokens: 100, outputTokens: 20});

    current = new Date(2026, 11, 20, 9, 0, 0);
    meter.record({model: 'deepseek-v3', inputTokens: 200, outputTokens: 30});
    meter.record({model: 'gpt-5', inputTokens: 10, outputTokens: 5});

    const daily = meter.getDailyUsage();
    assert.equal(daily.length, 2);
    assert.equal(daily[0].date, '2026-12-19');
    assert.equal(daily[0].totalTokens, 120);
    assert.equal(daily[0].models['gpt-5'].requests, 1);
    assert.equal(daily[1].date, '2026-12-20');
    assert.equal(daily[1].totalTokens, 245);
    assert.equal(daily[1].requests, 2);
    assert.equal(daily[1].models['deepseek-v3'].totalTokens, 230);
    assert.equal(daily[1].models['gpt-5'].totalTokens, 15);

    const reloaded = new TokenMeter({storage, storageKey: TOKEN_USAGE_STORAGE_KEY, now: () => current});
    const restored = reloaded.getDailyUsage();
    assert.equal(restored.length, 2);
    assert.equal(restored[1].models['deepseek-v3'].inputTokens, 200);
    assert.equal(restored[0].models['gpt-5'].totalTokens, 120);

    // 旧格式只含 day / byModel：加载时迁入今日 daily[today]
    const legacyStorage = memoryStorage();
    legacyStorage.setItem(TOKEN_USAGE_STORAGE_KEY, JSON.stringify({
        version: 1,
        savedAt: 1,
        activeSessionId: '',
        task: {inputTokens: 50, outputTokens: 10, totalTokens: 60, requests: 1},
        session: {},
        day: {inputTokens: 50, outputTokens: 10, totalTokens: 60, requests: 1},
        dayKey: '2026-12-20',
        byModel: {'gpt-5': {inputTokens: 50, outputTokens: 10, totalTokens: 60, requests: 1}},
        samples: []
    }));
    const migrated = new TokenMeter({storage: legacyStorage, storageKey: TOKEN_USAGE_STORAGE_KEY, now: () => new Date(2026, 11, 20, 12, 0, 0)});
    const migratedDaily = migrated.getDailyUsage();
    assert.equal(migratedDaily.length, 1);
    assert.equal(migratedDaily[0].date, '2026-12-20');
    assert.equal(migratedDaily[0].totalTokens, 60);
    assert.equal(migratedDaily[0].models['gpt-5'].totalTokens, 60);

    migrated.resetDay();
    assert.equal(migrated.getDailyUsage().length, 0);
});

test('SecretStore：浏览器 localStorage 持久化与 session 旧值兼容', () => {
    const storage = memoryStorage();
    const store = createSecretStore({kind: 'local', storage});
    store.set('deepseek-main', 'sk-persist');
    assert.equal(store.has('deepseek-main'), true);
    assert.equal(store.get('deepseek-main'), 'sk-persist');
    const reopened = createSecretStore({kind: 'local', storage});
    assert.equal(reopened.get('deepseek-main'), 'sk-persist');
    // 旧调用方传 session 也统一升级为本地持久化
    const legacyKind = createSecretStore({kind: 'session', storage});
    assert.equal(legacyKind.get('deepseek-main'), 'sk-persist');
    reopened.delete('deepseek-main');
    assert.equal(createSecretStore({kind: 'local', storage}).has('deepseek-main'), false);
});

test('SecretStore：旧 sessionStorage 密钥迁移后删除不会在重启时复活', () => {
    const local = memoryStorage();
    const map = new Map();
    const session = {
        get length() { return map.size; },
        key: i => Array.from(map.keys())[i] ?? null,
        getItem: key => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => map.set(key, String(value)),
        removeItem: key => map.delete(key)
    };
    session.setItem('sky-agent-secret:legacy-key', 'sk-legacy');
    globalThis.window = {sessionStorage: session};
    try {
        const store = createSecretStore({kind: 'local', storage: local});
        assert.equal(store.get('legacy-key'), 'sk-legacy');
        // 迁移成功后旧 session 副本应被清理
        assert.equal(session.getItem('sky-agent-secret:legacy-key'), null);
        store.delete('legacy-key');
        // 重新创建 store（模拟刷新）不应被旧 session 值复活
        assert.equal(createSecretStore({kind: 'local', storage: local}).has('legacy-key'), false);
    } finally {
        delete globalThis.window;
    }
});

test('AgentRuntime：端到端组装上下文、流式输出并写回会话', async () => {
    let requestBody = null;
    const kernel = createKernel({host: createStubHost()});
    const runtimeProvider = providerConfig();
    // 身份提示词补全后固定 8k 窗口的默认预算紧贴上限（4916/4915）；R34 新增 7 个 utility.* 基础工具后
    // 16k 窗口也会被工具 schema 与单轮预算挡住，这里放大到 32k 窗口，测试目标仍是运行时组装与流式输出。
    runtimeProvider.models[0].contextWindow = 32768;
    const stack = createAgentStack({
        kernel,
        providers: [runtimeProvider],
        routing: {default: 'test/test-model'},
        fetchImpl: async (url, options) => {
            requestBody = JSON.parse(options.body);
            return sseResponse(
                'data: {"choices":[{"delta":{"content":"回答"}}]}\n\n' +
                'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\n' +
                'data: [DONE]\n\n'
            );
        }
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's1', text: '你好'})) {
        chunks.push(chunk);
    }
    assert.equal(chunks.filter(chunk => chunk.type === 'text').map(chunk => chunk.delta).join(''), '回答');
    assert.equal(requestBody.messages[0].role, 'system');
    assert.ok(requestBody.messages[0].content.includes('SKYEditor'));
    assert.equal(requestBody.messages[requestBody.messages.length - 1].content, '你好');
    assert.equal(requestBody.model, 'test-model');

    const session = kernel.getSession('s1');
    assert.equal(session.messages.length, 2);
    assert.equal(session.messages[1].content, '回答');
    assert.equal(session.turns[0].status, 'completed');
    assert.ok(session.turns[0].contextReport.totalTokens > 0);
    assert.equal(stack.meter.getSessionUsage().totalTokens, 15);
});

const memoryStorage = () => {
    const map = new Map();
    return {
        getItem: key => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => map.set(key, String(value)),
        removeItem: key => map.delete(key)
    };
};

test('ModelStore：只保存非敏感配置，密钥与 headers 不落盘', () => {
    const storage = memoryStorage();
    const provider = normalizeProviderConfig(providerConfig({
        headers: {Authorization: 'Bearer secret'}
    }));
    const ok = saveModelConfig({
        providers: [provider],
        routing: {default: 'test/test-model'}
    }, storage);
    assert.equal(ok, true);

    const raw = storage.getItem(MODEL_CONFIG_KEY);
    assert.ok(raw.includes('test/test-model'));
    assert.ok(!raw.includes('Bearer secret'));
    assert.ok(!raw.includes('Authorization'));

    const loaded = loadModelConfig(storage);
    assert.equal(loaded.providers.length, 1);
    assert.equal(loaded.providers[0].id, 'test');
    assert.equal(loaded.routing.default, 'test/test-model');
    assert.deepEqual(loaded.providers[0].headers, {});

    storage.setItem(MODEL_CONFIG_KEY, JSON.stringify({version: 99, providers: []}));
    assert.equal(loadModelConfig(storage), null);

    assert.equal(clearModelConfig(storage), true);
    assert.equal(storage.getItem(MODEL_CONFIG_KEY), null);
});

test('ChatClient：testConnection 与 discoverModels 走真实适配器', async () => {
    const registry = createModelRegistry({
        providers: [providerConfig()],
        routing: {default: 'test/test-model'}
    });
    const client = new ChatClient({
        registry,
        fetchImpl: async url => {
            if (String(url).endsWith('/models')) {
                return new Response(JSON.stringify({
                    data: [{id: 'discovered-model', context_window: 32000}]
                }), {status: 200, headers: {'content-type': 'application/json'}});
            }
            return sseResponse('');
        }
    });

    const connection = await client.testConnection('test/test-model');
    assert.equal(connection.ok, true);
    assert.ok(Number.isFinite(connection.latencyMs));

    const discovered = await client.discoverModels('test/test-model');
    assert.equal(discovered.ok, true);
    assert.equal(discovered.models[0].id, 'discovered-model');
    assert.equal(discovered.models[0].contextWindow, 32000);
});

test('同源代理：智谱官方 baseUrl 在浏览器 http(s) 环境下改写为 /api/paas/v4', async () => {
    assert.equal(
        rewriteSameOriginBaseUrl('https://open.bigmodel.cn/api/paas/v4/', 'http://localhost:8601'),
        'http://localhost:8601/api/paas/v4'
    );
    assert.equal(
        rewriteSameOriginBaseUrl('https://open.bigmodel.cn/api/paas/v4', 'http://127.0.0.1:8601'),
        'http://127.0.0.1:8601/api/paas/v4'
    );
    // 非官方中转、file://（Electron 直载）或无 origin 不改写
    assert.equal(
        rewriteSameOriginBaseUrl('https://proxy.example.com/v1', 'http://localhost:8601'),
        'https://proxy.example.com/v1'
    );
    assert.equal(
        rewriteSameOriginBaseUrl('https://open.bigmodel.cn/api/paas/v4', 'file://'),
        'https://open.bigmodel.cn/api/paas/v4'
    );
    assert.equal(
        rewriteSameOriginBaseUrl('https://open.bigmodel.cn/api/paas/v4', ''),
        'https://open.bigmodel.cn/api/paas/v4'
    );

    // Provider 实际请求落在同源代理路径，Authorization 仍原样透传
    const calls = [];
    const provider = createOpenAICompatibleProvider({
        ...providerConfig({id: 'glm', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'test-key'})
    }, {
        fetchImpl: async (url, init) => {
            calls.push({url: String(url), init});
            return new Response(JSON.stringify({data: [{id: 'glm-4.5-flash'}]}), {
                status: 200,
                headers: {'content-type': 'application/json'}
            });
        }
    });
    globalThis.window = {location: {origin: 'http://localhost:8601'}};
    try {
        const models = await provider.listModels();
        assert.equal(models[0].id, 'glm-4.5-flash');
    } finally {
        delete globalThis.window;
    }
    assert.equal(calls[0].url, 'http://localhost:8601/api/paas/v4/models');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer test-key');
});

test('ChatClient：Failed to fetch 归一为可诊断的 CORS/网络错误', async () => {
    const registry = createModelRegistry({
        providers: [providerConfig({baseUrl: 'https://direct.example.com/v1'})],
        routing: {default: 'test/test-model'}
    });
    const client = new ChatClient({
        registry,
        retry: {maxRetries: 0},
        fetchImpl: async () => {
            throw new TypeError('Failed to fetch');
        }
    });
    const chunks = [];
    for await (const chunk of client.stream({
        model: 'default',
        messages: [{role: 'user', content: 'hi'}]
    })) {
        chunks.push(chunk);
    }
    const error = chunks.find(chunk => chunk.type === 'error');
    assert.equal(error.error.code, 'E_MODEL_REQUEST_FAILED');
    assert.match(error.error.message, /无法连接模型服务（Failed to fetch）/);
    assert.equal(error.error.details.reason, 'network_or_cors');
});

/* ── R13：推理等级 / OpenAI Responses / 图片输入 / 零模型测试与发现 ── */

const collect = async generator => {
    const chunks = [];
    for await (const chunk of generator) chunks.push(chunk);
    return chunks;
};

test('R13：推理等级配置规范化、默认能力与持久化往返', () => {
    assert.deepEqual(REASONING_LEVELS, ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    assert.deepEqual(
        normalizeReasoningConfig({
            enabled: true,
            levels: [
                {level: 'low', value: 'low'},
                {level: 'high', value: 'high'},
                {level: 'bogus', value: 'x'},
                {level: 'low', value: 'duplicate'},
                {level: 'max'}
            ]
        }),
        {
            enabled: true,
            levels: [
                {level: 'low', value: 'low'},
                {level: 'high', value: 'high'},
                {level: 'max', value: 'max'}
            ]
        }
    );
    assert.deepEqual(normalizeReasoningConfig({enabled: true, levels: []}), {enabled: false, levels: []});

    const provider = normalizeProviderConfig(providerConfig({
        type: 'openai-responses',
        models: [{
            id: 'gpt-5',
            contextWindow: 128000,
            maxOutput: 4096,
            capabilities: {tools: true, streaming: true, vision: true},
            reasoning: {
                enabled: true,
                levels: [{level: 'low', value: 'low'}, {level: 'high', value: 'high'}]
            }
        }]
    }));
    assert.equal(provider.type, 'openai-responses');
    assert.equal(provider.models[0].capabilities.reasoning, true);
    assert.equal(provider.models[0].capabilities.vision, true);
    assert.deepEqual(provider.models[0].reasoning, {
        enabled: true,
        levels: [{level: 'low', value: 'low'}, {level: 'high', value: 'high'}]
    });

    const storage = memoryStorage();
    assert.equal(saveModelConfig({providers: [provider], routing: {default: 'test/gpt-5'}}, storage), true);
    const loaded = loadModelConfig(storage);
    assert.deepEqual(loaded.providers[0].models[0].reasoning, provider.models[0].reasoning);
    assert.equal(loaded.providers[0].models[0].capabilities.reasoning, true);
});

test('R13：OpenAI Responses 请求体映射（instructions / input_image / 函数调用 / reasoning.effort）', () => {
    const request = {
        model: 'gpt-5',
        system: '你是助手',
        stream: true,
        temperature: 0.3,
        maxTokens: 1024,
        reasoningEffort: 'high',
        tools: [{name: 'read_file', description: '读文件', inputSchema: {type: 'object', properties: {path: {type: 'string'}}}}],
        messages: [
            {
                role: 'user',
                contentParts: [
                    {type: 'text', text: '看看这张图'},
                    {type: 'image_url', image_url: {url: 'data:image/png;base64,QUJD'}}
                ]
            },
            {
                role: 'assistant',
                content: '我来读取',
                toolCalls: [{id: 'call_1', name: 'read_file', arguments: '{"path":"a.js"}'}]
            },
            {role: 'tool', toolCallId: 'call_1', content: 'console.log(1)'}
        ]
    };
    const body = buildResponsesBody(request);
    assert.equal(body.model, 'gpt-5');
    assert.equal(body.instructions, '你是助手');
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 1024);
    assert.deepEqual(body.reasoning, {effort: 'high'});
    assert.deepEqual(body.tools, [{
        type: 'function',
        name: 'read_file',
        description: '读文件',
        parameters: {type: 'object', properties: {path: {type: 'string'}}}
    }]);
    assert.equal(body.tool_choice, 'auto');

    const input = toResponsesInput(request);
    assert.equal(input.length, 4);
    assert.deepEqual(input[0], {
        role: 'user',
        content: [
            {type: 'input_text', text: '看看这张图'},
            {type: 'input_image', image_url: 'data:image/png;base64,QUJD'}
        ]
    });
    assert.deepEqual(input[1], {role: 'assistant', content: [{type: 'output_text', text: '我来读取'}]});
    assert.deepEqual(input[2], {type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.js"}'});
    assert.deepEqual(input[3], {type: 'function_call_output', call_id: 'call_1', output: 'console.log(1)'});
    assert.deepEqual(toResponsesTools([]), undefined);
});

test('R13：OpenAI Responses 流式 SSE（文本 / 推理 / 函数调用 / usage）', async () => {
    const sse = [
        'data: {"type":"response.reasoning_summary_text.delta","output_index":0,"delta":"先想"}',
        'data: {"type":"response.output_text.delta","output_index":0,"delta":"你好"}',
        'data: {"type":"response.output_item.added","output_index":1,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"read_file","arguments":""}}',
        'data: {"type":"response.function_call_arguments.delta","output_index":1,"item_id":"fc_1","delta":"{\\"path\\":"}',
        'data: {"type":"response.function_call_arguments.done","output_index":1,"arguments":"{\\"path\\":\\"a.js\\"}"}',
        'data: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":5,"input_tokens_details":{"cached_tokens":2}}}}',
        ''
    ].join('\n\n');
    const calls = [];
    const provider = createOpenAIResponsesProvider(providerConfig({type: 'openai-responses', baseUrl: 'https://example.com/v1', apiKey: 'k'}), {
        fetchImpl: async (url, init) => {
            calls.push({url: String(url), body: JSON.parse(init.body)});
            return sseResponse(sse);
        }
    });
    const chunks = await collect(provider.chat({
        model: 'gpt-5',
        stream: true,
        reasoningEffort: 'high',
        messages: [{role: 'user', content: 'hi'}]
    }));
    assert.equal(calls[0].url, 'https://example.com/v1/responses');
    assert.deepEqual(calls[0].body.reasoning, {effort: 'high'});
    assert.equal(chunks.filter(c => c.type === 'reasoning').map(c => c.delta).join(''), '先想');
    assert.equal(chunks.filter(c => c.type === 'text').map(c => c.delta).join(''), '你好');
    const toolCall = chunks.filter(c => c.type === 'tool-call').pop();
    assert.deepEqual(toolCall.toolCall, {id: 'call_1', name: 'read_file', arguments: '{"path":"a.js"}'});
    const usage = chunks.find(c => c.type === 'usage');
    assert.deepEqual(usage.usage, {inputTokens: 10, outputTokens: 5, cachedTokens: 2});
    assert.equal(chunks[chunks.length - 1].type, 'done');
});

test('R13：OpenAI Responses 非流式解析与 /responses 结尾 baseUrl 兼容', async () => {
    const calls = [];
    const provider = createOpenAIResponsesProvider(providerConfig({type: 'openai-responses', baseUrl: 'https://example.com/v1/responses', apiKey: 'k'}), {
        fetchImpl: async (url, init) => {
            calls.push({url: String(url), body: JSON.parse(init.body)});
            return new Response(JSON.stringify({
                output: [
                    {type: 'reasoning', summary: [{type: 'summary_text', text: '推理'}]},
                    {type: 'message', content: [{type: 'output_text', text: '回答'}]},
                    {type: 'function_call', call_id: 'call_9', name: 'run', arguments: '{"a":1}'}
                ],
                usage: {input_tokens: 3, output_tokens: 4}
            }), {status: 200, headers: {'content-type': 'application/json'}});
        }
    });
    const chunks = await collect(provider.chat({
        model: 'gpt-5',
        stream: false,
        reasoningEffort: 'low',
        messages: [{role: 'user', content: 'hi'}]
    }));
    assert.equal(calls[0].url, 'https://example.com/v1/responses');
    assert.deepEqual(calls[0].body.reasoning, {effort: 'low'});
    assert.equal(calls[0].body.stream, false);
    assert.equal(chunks.filter(c => c.type === 'reasoning').map(c => c.delta).join(''), '推理');
    assert.equal(chunks.filter(c => c.type === 'text').map(c => c.delta).join(''), '回答');
    assert.deepEqual(chunks.find(c => c.type === 'tool-call').toolCall, {id: 'call_9', name: 'run', arguments: '{"a":1}'});
    assert.deepEqual(chunks.find(c => c.type === 'usage').usage, {inputTokens: 3, outputTokens: 4, cachedTokens: 0});
    assert.equal(chunks[chunks.length - 1].type, 'done');
});

test('R13：Anthropic / Gemini / Ollama 的图片输入与推理参数映射', async () => {
    const imagePart = {type: 'image_url', image_url: {url: 'data:image/png;base64,QUJD'}};

    const anthropicMessages = toAnthropicMessages({
        messages: [{role: 'user', contentParts: [{type: 'text', text: '看图'}, imagePart]}]
    });
    assert.deepEqual(anthropicMessages[0].content, [
        {type: 'text', text: '看图'},
        {type: 'image', source: {type: 'base64', media_type: 'image/png', data: 'QUJD'}}
    ]);

    const anthropicCalls = [];
    const anthropic = createAnthropicProvider(providerConfig({id: 'anth', type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'k'}), {
        fetchImpl: async (url, init) => {
            anthropicCalls.push(JSON.parse(init.body));
            return sseResponse('');
        }
    });
    await collect(anthropic.chat({
        model: 'claude-sonnet-4-5',
        reasoningEffort: 'high',
        messages: [{role: 'user', contentParts: [{type: 'text', text: '看图'}, imagePart]}]
    }));
    assert.deepEqual(anthropicCalls[0].output_config, {effort: 'high'});
    assert.equal(anthropicCalls[0].messages[0].content[1].source.data, 'QUJD');

    const geminiCalls = [];
    const gemini = createGeminiProvider(providerConfig({id: 'gem', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'k'}), {
        fetchImpl: async (url, init) => {
            geminiCalls.push(JSON.parse(init.body));
            return new Response(JSON.stringify({
                candidates: [{content: {parts: [{thought: true, text: '思考'}, {text: '回答'}]}}],
                usageMetadata: {promptTokenCount: 4, candidatesTokenCount: 2}
            }), {status: 200, headers: {'content-type': 'application/json'}});
        }
    });
    const geminiChunks = await collect(gemini.chat({
        model: 'gemini-2.5-pro',
        stream: false,
        reasoningEffort: 'high',
        messages: [{role: 'user', contentParts: [{type: 'text', text: '看图'}, imagePart]}]
    }));
    assert.deepEqual(geminiCalls[0].generationConfig.thinkingConfig, {thinkingLevel: 'high', includeThoughts: true});
    assert.deepEqual(geminiCalls[0].contents[0].parts[1], {inlineData: {mimeType: 'image/png', data: 'QUJD'}});
    assert.equal(geminiChunks.filter(c => c.type === 'reasoning').map(c => c.delta).join(''), '思考');
    assert.equal(geminiChunks.filter(c => c.type === 'text').map(c => c.delta).join(''), '回答');

    const ollamaCalls = [];
    const ollama = createOllamaProvider(providerConfig({id: 'oll', type: 'ollama', baseUrl: 'http://localhost:11434', models: [{id: 'qwen3-vl', contextWindow: 8192, maxOutput: 2048}]}), {
        fetchImpl: async (url, init) => {
            ollamaCalls.push(JSON.parse(init.body));
            return new Response(JSON.stringify({
                message: {thinking: '想', content: '答'},
                prompt_eval_count: 3,
                eval_count: 2
            }), {status: 200, headers: {'content-type': 'application/json'}});
        }
    });
    const ollamaChunks = await collect(ollama.chat({
        model: 'qwen3-vl',
        stream: false,
        maxTokens: 512,
        temperature: 0.2,
        reasoningEffort: 'high',
        messages: [{role: 'user', contentParts: [{type: 'text', text: '看图'}, imagePart]}]
    }));
    assert.equal(ollamaCalls[0].think, 'high');
    assert.deepEqual(ollamaCalls[0].options, {temperature: 0.2, num_predict: 512});
    assert.deepEqual(ollamaCalls[0].messages[0].images, ['QUJD']);
    assert.equal(ollamaCalls[0].messages[0].content, '看图');
    assert.equal(ollamaChunks.filter(c => c.type === 'reasoning').map(c => c.delta).join(''), '想');
    assert.equal(ollamaChunks.filter(c => c.type === 'text').map(c => c.delta).join(''), '答');
});

test('R13：ChatClient 透传 reasoningEffort，非视觉模型自动剥离图片', async () => {
    const calls = [];
    const registry = createModelRegistry({
        providers: [providerConfig({
            models: [{
                id: 'text-only',
                contextWindow: 8192,
                maxOutput: 2048,
                capabilities: {tools: true, streaming: true, vision: false}
            }]
        })],
        routing: {default: 'test/text-only'}
    });
    const client = new ChatClient({
        registry,
        retry: {maxRetries: 0},
        fetchImpl: async (url, init) => {
            calls.push(JSON.parse(init.body));
            return sseResponse('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\ndata: [DONE]\n\n');
        }
    });
    const chunks = await collect(client.stream({
        model: 'default',
        reasoningEffort: 'high',
        messages: [{
            role: 'user',
            contentParts: [
                {type: 'text', text: '描述图片'},
                {type: 'image_url', image_url: {url: 'data:image/png;base64,QUJD'}}
            ]
        }]
    }));
    assert.equal(chunks.filter(c => c.type === 'text').map(c => c.delta).join(''), 'ok');
    assert.equal(calls[0].reasoning_effort, 'high');
    const userMessage = calls[0].messages.find(m => m.role === 'user');
    assert.equal(typeof userMessage.content, 'string');
    assert.ok(userMessage.content.includes('描述图片'));
    assert.ok(userMessage.content.includes('已省略图片内容'));
    assert.ok(!JSON.stringify(calls[0]).includes('image_url'));
});

test('R13：ChatClient 临时 Provider 连通性测试与模型发现（零模型也可用）', async () => {
    const urls = [];
    const client = new ChatClient({
        registry: createModelRegistry({providers: [providerConfig()]}),
        fetchImpl: async url => {
            urls.push(String(url));
            return new Response(JSON.stringify({data: [{id: 'gpt-5', context_window: 200000}]}), {
                status: 200,
                headers: {'content-type': 'application/json'}
            });
        }
    });
    const zeroModelConfig = {
        id: 'temp',
        type: 'openai-responses',
        label: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test',
        models: []
    };
    const tested = await client.testConnectionForProvider(zeroModelConfig);
    assert.equal(tested.ok, true);
    const discovered = await client.discoverModelsForProvider(zeroModelConfig);
    assert.equal(discovered.ok, true);
    assert.equal(discovered.models[0].id, 'gpt-5');
    assert.equal(discovered.models[0].contextWindow, 200000);
    assert.equal(urls.length, 2);
    assert.ok(urls.every(url => url.endsWith('/models')));
});

test('R17：ChatClient 把 AbortSignal 传给 Provider，停止时返回 E_CANCELLED 且不重试/不切换 fallback', async () => {
    const calls = [];
    const client = new ChatClient({
        registry: createModelRegistry({
            providers: [providerConfig({id: 'primary'}), providerConfig({id: 'fallback'})],
            routing: {default: 'primary/test-model', fallback: ['fallback/test-model']}
        }),
        fetchImpl: (url, options) => {
            calls.push({url: String(url), signal: options && options.signal});
            return new Promise((resolve, reject) => {
                const signal = options && options.signal;
                const fail = () => {
                    const error = new Error('The operation was aborted');
                    error.name = 'AbortError';
                    reject(error);
                };
                if (!signal) return;
                if (signal.aborted) fail();
                else signal.addEventListener('abort', fail, {once: true});
            });
        }
    });
    const controller = new AbortController();
    const chunks = [];
    const task = (async () => {
        for await (const chunk of client.stream({
            model: 'default',
            messages: [{role: 'user', content: '你好'}],
            tools: []
        }, {signal: controller.signal})) {
            chunks.push(chunk);
        }
    })();
    await new Promise(resolve => setTimeout(resolve, 10));
    controller.abort();
    await task;
    assert.equal(calls.length, 1, '只应请求主候选一次，不应重试或切到 fallback');
    assert.ok(calls[0].signal, 'fetch 必须收到 AbortSignal');
    const errorChunk = chunks.find(chunk => chunk.type === 'error');
    assert.ok(errorChunk);
    assert.equal(errorChunk.error.code, 'E_CANCELLED');
});
