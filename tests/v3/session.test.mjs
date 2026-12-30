/**
 * R5 会话持久化测试
 * 覆盖：
 *   - serializeSession / dumpSessions / loadStoredSessions 往返、截断、最多 30 个
 *   - sessionToChatView 还原用户 / 助手 / 工具卡 / UI 卡（含参数与错误码）
 *   - createSessionStore（memory 后端 / 无 IndexedDB 环境降级）
 *   - 旧版 skyeditor-agent-sessions-v1 迁移（文本 + 工具摘要；失败不阻塞；30 天后清理）
 *   - createSessionPersistence：save / restore / latest；runtime.chat 收尾自动保存
 * 运行：npm run test:v3
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {createKernel} from '../../src/v3/core/kernel.js';
import {createStubHost} from '../../src/v3/host/hostContract.js';
import {createAgentStack} from '../../src/v3/runtime/createAgentStack.js';
import {
    SESSION_STORE_VERSION,
    MIGRATION_MARKER_KEY,
    LEGACY_SESSIONS_KEY,
    LEGACY_LAST_SESSION_KEY,
    LEGACY_RETAIN_MS,
    MAX_SESSIONS,
    serializeMessage,
    serializeSession,
    dumpSessions,
    loadStoredSessions,
    createMemoryBackend,
    createIndexedDbBackend,
    createLocalStorageBackend,
    createSessionStore,
    migrateLegacySessions,
    cleanupLegacySessions,
    createSessionPersistence,
    sessionToChatView
} from '../../src/v3/storage/sessionStore.js';

const makeFakeStorage = (initial = {}) => {
    const map = new Map(Object.entries(initial));
    return {
        getItem: key => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => {
            map.set(key, String(value));
        },
        removeItem: key => {
            map.delete(key);
        },
        has: key => map.has(key),
        keys: () => Array.from(map.keys())
    };
};

const stringToStream = text => {
    const encoder = new TextEncoder();
    return new ReadableStream({
        start(controller) {
            controller.enqueue(encoder.encode(text));
            controller.close();
        }
    });
};

const textSSE = (text, usage = {prompt_tokens: 10, completion_tokens: 3}) => [
    `data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}\n\n`,
    `data: {"choices":[],"usage":${JSON.stringify(usage)}}\n\n`,
    'data: [DONE]\n\n'
].join('');

const MODEL_PROVIDER = {
    id: 'test',
    type: 'openai-compatible',
    label: '测试',
    baseUrl: 'https://example.com/v1',
    apiKeyRef: 'key',
    models: [{id: 'm', contextWindow: 32000, maxOutput: 4096}]
};

test('serializeSession / dumpSessions / loadStoredSessions：往返、截断与数量上限', () => {
    const longText = '甲'.repeat(25000);
    const session = {
        id: 's1',
        title: '测试会话',
        projectId: 'p1',
        createdAt: 100,
        updatedAt: 200,
        messages: [
            {role: 'user', content: longText},
            {
                role: 'assistant',
                content: '',
                toolCalls: [{id: 'call-1', name: 'ui__render', arguments: '{"type":"form"}'}]
            },
            {
                role: 'tool',
                toolCallId: 'call-1',
                toolName: 'ui__render',
                content: `{"ok":true,"ui":{"id":"c1","type":"form","props":{"x":"${'a'.repeat(17000)}"}}}`
            },
            {role: 'assistant', content: '完成'},
            {role: 'system', content: '不应被持久化'}
        ],
        turns: [{id: 't1', goal: '测试', status: 'completed', startedAt: 100, endedAt: 150}]
    };
    const serialized = serializeSession(session, {now: 300, usage: {inputTokens: 12, outputTokens: 4, requests: 1}});
    assert.equal(serialized.messages.length, 4, 'system 消息被丢弃');
    assert.ok(serialized.messages[0].content.endsWith('…[truncated]'));
    assert.ok(serialized.messages[0].content.length < 25000);
    assert.deepEqual(serialized.messages[1].toolCalls, [
        {id: 'call-1', name: 'ui__render', arguments: '{"type":"form"}'}
    ]);
    assert.ok(serialized.messages[2].content.endsWith('…[truncated]'));
    assert.equal(serialized.messages[2].toolName, 'ui__render');
    assert.equal(serialized.usage.totalTokens, 16);
    assert.equal(serialized.usage.requests, 1);
    assert.equal(serialized.turns.length, 1);

    // 35 个会话 → 只保留最近 MAX_SESSIONS 个，按 updatedAt 倒序
    const many = [];
    for (let i = 0; i < MAX_SESSIONS + 5; i += 1) {
        many.push({id: `s-${i}`, title: `会话 ${i}`, messages: [], updatedAt: i + 1});
    }
    const dumped = JSON.parse(dumpSessions(many, {now: 999}));
    assert.equal(dumped.version, SESSION_STORE_VERSION);
    assert.equal(dumped.sessions.length, MAX_SESSIONS);
    assert.equal(dumped.sessions[0].id, `s-${MAX_SESSIONS + 4}`);
    assert.equal(dumped.sessions[dumped.sessions.length - 1].id, 's-5');

    const loaded = loadStoredSessions(JSON.stringify(dumped));
    assert.equal(loaded.sessions.length, MAX_SESSIONS);
    assert.equal(loadStoredSessions('not-json'), null);
    assert.equal(loadStoredSessions(JSON.stringify({version: 1, sessions: []})), null);
    assert.equal(loadStoredSessions(''), null);
});

test('sessionToChatView：还原用户 / 工具卡 / UI 卡 / 助手文本与错误码', () => {
    const session = {
        id: 's-view',
        messages: [
            {role: 'user', content: '做一个搜索卡片'},
            {
                role: 'assistant',
                content: '',
                toolCalls: [{id: 'call-1', name: 'ui__render', arguments: '{"type":"form","title":"搜索"}'}]
            },
            {
                role: 'tool',
                toolCallId: 'call-1',
                toolName: 'ui__render',
                content: JSON.stringify({
                    ok: true,
                    ui: {id: 'ui_c1', type: 'form', title: '工作区文件搜索', props: {fields: []}, actions: []}
                })
            },
            {role: 'assistant', content: '卡片已生成。'},
            {
                role: 'assistant',
                content: '',
                toolCalls: [{id: 'call-2', name: 'file__read', arguments: '{"path":"/a"}'}]
            },
            {
                role: 'tool',
                toolCallId: 'call-2',
                toolName: 'file__read',
                content: JSON.stringify({ok: false, error: {code: 'E_PATH_NOT_FOUND', message: '路径不存在'}})
            }
        ]
    };
    const view = sessionToChatView(session);
    assert.deepEqual(view.map(item => item.role), ['user', 'tool', 'ui', 'assistant', 'tool']);
    assert.equal(view[1].name, 'ui.render');
    assert.equal(view[1].status, 'done');
    assert.equal(view[1].args, '{"type":"form","title":"搜索"}');
    assert.equal(view[2].component.id, 'ui_c1');
    assert.equal(view[2].component.title, '工作区文件搜索');
    assert.equal(view[3].content, '卡片已生成。');
    assert.equal(view[4].name, 'file.read');
    assert.equal(view[4].status, 'error');
    assert.equal(view[4].code, 'E_PATH_NOT_FOUND');
    assert.equal(view[4].args, '{"path":"/a"}');
    // 空会话
    assert.deepEqual(sessionToChatView({id: 'empty', messages: []}), []);
});

test('createSessionStore：memory / localStorage 后端读写，无 IndexedDB 环境优雅降级', async () => {
    const backend = createMemoryBackend();
    const store = createSessionStore({backend, now: () => 500});
    assert.equal(await store.load(), null);
    const saved = await store.save([{id: 'a', title: 'A', messages: [{role: 'user', content: '你好'}], updatedAt: 10}]);
    assert.equal(saved, true);
    const loaded = await store.load();
    assert.equal(loaded.sessions.length, 1);
    assert.equal(loaded.sessions[0].messages[0].content, '你好');
    await store.clear();
    assert.equal(await store.load(), null);

    const storage = makeFakeStorage();
    const lsStore = createSessionStore({backend: createLocalStorageBackend({storage})});
    assert.equal(await lsStore.save(new Map([['x', {id: 'x', messages: [], updatedAt: 1}]])), true);
    assert.ok(storage.getItem('sky-agent-sessions-v2'));
    const lsLoaded = await lsStore.load();
    assert.equal(lsLoaded.sessions[0].id, 'x');

    // 没有 indexedDBImpl 且 Node 环境无 globalThis.indexedDB → read 返回 null，write 返回 false
    const idb = createIndexedDbBackend({});
    assert.equal(await idb.read(), null);
    assert.equal(await idb.write('x'), false);
});

test('migrateLegacySessions：迁移文本与工具摘要，保留旧键，30 天后清理', async () => {
    const legacySessions = [
        {
            id: 'old-1',
            title: '旧会话',
            createdAt: 1000,
            updatedAt: 2000,
            messages: [
                {id: 'm1', role: 'user', content: '帮我看看项目', blocks: [{type: 'text', text: '帮我看看项目'}]},
                {
                    id: 'm2',
                    role: 'assistant',
                    content: '我看了一下。',
                    blocks: [
                        {type: 'text', text: '我看了一下。'},
                        {type: 'tool', tc: {name: 'project.getOverview', status: 'done'}}
                    ]
                },
                {id: 'm3', role: 'assistant', content: '', blocks: [{type: 'tool', tc: {name: 'file.listTree', status: 'error'}}]}
            ]
        }
    ];
    const storage = makeFakeStorage({
        [LEGACY_SESSIONS_KEY]: JSON.stringify(legacySessions),
        [LEGACY_LAST_SESSION_KEY]: 'old-1',
        'skyeditor-agent-config-v1': '{"x":1}'
    });
    const store = createSessionStore({backend: createMemoryBackend()});
    const now = 5000;
    const result = await migrateLegacySessions({storage, store, now});
    assert.equal(result.migrated, 1);
    assert.equal(result.marker.retainUntil, now + LEGACY_RETAIN_MS);
    assert.ok(storage.has(LEGACY_SESSIONS_KEY), '旧键保留');
    const loaded = await store.load();
    assert.equal(loaded.sessions.length, 1);
    const migrated = loaded.sessions[0];
    assert.equal(migrated.id, 'legacy-old-1');
    assert.equal(migrated.title, '旧会话');
    assert.equal(migrated.messages[0].role, 'user');
    assert.equal(migrated.messages[0].content, '帮我看看项目');
    assert.equal(migrated.messages[1].role, 'assistant');
    assert.ok(migrated.messages[1].content.includes('我看了一下。'));
    assert.ok(migrated.messages[1].content.includes('[工具摘要] 工具 project.getOverview：done'));
    assert.ok(migrated.messages[2].content.includes('工具 file.listTree：error'));
    assert.equal(migrated.legacy, true);

    // 幂等：第二次直接跳过
    const second = await migrateLegacySessions({storage, store, now});
    assert.equal(second.skipped, true);
    assert.equal(second.migrated, 0);

    // 30 天内不清理
    const early = cleanupLegacySessions({storage, now: now + LEGACY_RETAIN_MS - 1});
    assert.equal(early.removed, false);
    assert.equal(early.reason, 'retained');
    assert.ok(storage.has(LEGACY_SESSIONS_KEY));

    // 到期清理旧键与标记，其它旧键（模型配置）不动
    const due = cleanupLegacySessions({storage, now: now + LEGACY_RETAIN_MS});
    assert.equal(due.removed, true);
    assert.equal(storage.has(LEGACY_SESSIONS_KEY), false);
    assert.equal(storage.has(LEGACY_LAST_SESSION_KEY), false);
    assert.equal(storage.has(MIGRATION_MARKER_KEY), false);
    assert.equal(storage.has('skyeditor-agent-config-v1'), true);
});

test('migrateLegacySessions：坏 JSON 不阻塞、不写标记、不动旧键；无旧键不写标记', async () => {
    const broken = makeFakeStorage({[LEGACY_SESSIONS_KEY]: '{bad json'});
    const store = createSessionStore({backend: createMemoryBackend()});
    const result = await migrateLegacySessions({storage: broken, store, now: 100});
    assert.equal(result.migrated, 0);
    assert.ok(result.error);
    assert.equal(broken.has(MIGRATION_MARKER_KEY), false);
    assert.equal(broken.has(LEGACY_SESSIONS_KEY), true);

    const empty = makeFakeStorage();
    const none = await migrateLegacySessions({storage: empty, store, now: 100});
    assert.equal(none.migrated, 0);
    assert.equal(none.reason, 'no_legacy');
    assert.equal(empty.has(MIGRATION_MARKER_KEY), false);
});

test('createSessionPersistence：save / restore / latest 跨 kernel 恢复', async () => {
    const store = createSessionStore({backend: createMemoryBackend()});
    const kernelA = createKernel({host: createStubHost()});
    const persistenceA = createSessionPersistence({kernel: kernelA, store});
    const sessionA = kernelA.createSession({id: 's-a', title: '会话 A'});
    sessionA.messages = sessionA.messages || [];
    sessionA.messages.push({role: 'user', content: '你好'});
    sessionA.messages.push({role: 'assistant', content: '你好，有什么事？'});
    sessionA.updatedAt = 1000;
    assert.equal(await persistenceA.save('s-a'), true);

    const sessionOld = kernelA.createSession({id: 's-old', title: '旧会话'});
    sessionOld.messages = sessionOld.messages || [];
    sessionOld.messages.push({role: 'user', content: '旧消息'});
    sessionOld.updatedAt = 500;
    assert.equal(await persistenceA.save('s-old'), true);

    // 新 kernel（模拟重新打开 Agent 窗口）：restore 后能拿到两个会话，latest 返回最近更新的 s-a
    const kernelB = createKernel({host: createStubHost()});
    const persistenceB = createSessionPersistence({kernel: kernelB, store});
    const restored = await persistenceB.restore();
    assert.equal(restored.restored, 2);
    assert.equal(kernelB.getSession('s-a').messages[1].content, '你好，有什么事？');
    const latest = await persistenceB.latest();
    assert.equal(latest.id, 's-a');
    // 已存在的会话不重复注入
    const again = await persistenceB.restore();
    assert.equal(again.restored, 0);
});

test('runtime.chat 收尾自动保存会话（sessionStore 注入 createAgentStack）', async () => {
    const store = createSessionStore({backend: createMemoryBackend()});
    const kernel = createKernel({host: createStubHost()});
    const stack = createAgentStack({
        kernel,
        providers: [MODEL_PROVIDER],
        routing: {default: 'test/m'},
        sessionStore: store,
        fetchImpl: async () => new Response(stringToStream(textSSE('持久化的回复')), {
            status: 200,
            headers: {'content-type': 'text/event-stream'}
        })
    });
    assert.ok(stack.persistence, 'stack 暴露 persistence');
    const events = [];
    for await (const chunk of stack.runtime.chat({text: '记住这句话', sessionId: 's-chat'})) {
        events.push(chunk);
    }
    const done = events.find(item => item.type === 'done');
    assert.ok(done && done.usage && done.usage.inputTokens > 0 && done.usage.outputTokens > 0);
    assert.ok(kernel.getSession('s-chat'), 'chat 会在 kernel 里建会话');
    const stored0 = (await store.load()).sessions[0];
    assert.equal(stored0.id, 's-chat');
    const loaded = await store.load();
    assert.equal(loaded.sessions.length, 1);
    const stored = loaded.sessions[0];
    assert.equal(stored.id, 's-chat');
    assert.equal(stored.messages.length, 2);
    assert.equal(stored.messages[0].role, 'user');
    assert.equal(stored.messages[0].content, '记住这句话');
    assert.equal(stored.messages[1].content, '持久化的回复');
    const view = sessionToChatView(stored);
    assert.equal(view.length, 2);
    assert.equal(view[1].content, '持久化的回复');
});

test('会话增强：pinned 字段往返、推理 reasoning 保留、persistence.list / remove', async () => {
    const store = createSessionStore({backend: createMemoryBackend()});
    const kernel = createKernel({host: createStubHost()});
    const persistence = createSessionPersistence({kernel, store});

    const a = kernel.createSession({id: 's-pin', title: '置顶会话'});
    a.pinned = true;
    a.updatedAt = 900;
    a.messages.push({role: 'user', content: '问题'});
    a.messages.push({role: 'assistant', content: '回答', reasoning: '先分析一下'});
    assert.equal(await persistence.save('s-pin'), true);

    const b = kernel.createSession({id: 's-next', title: '普通会话'});
    b.updatedAt = 1000;
    b.messages.push({role: 'user', content: '另一个'});
    assert.equal(await persistence.save('s-next'), true);

    const storedA = (await store.load()).sessions.find(item => item.id === 's-pin');
    assert.equal(storedA.pinned, true);
    assert.equal(storedA.messages[1].reasoning, '先分析一下');
    const viewA = sessionToChatView(storedA);
    assert.equal(viewA[1].reasoning, '先分析一下');

    // 新 kernel 恢复后 pinned 保留
    const kernelB = createKernel({host: createStubHost()});
    const persistenceB = createSessionPersistence({kernel: kernelB, store});
    await persistenceB.restore();
    assert.equal(kernelB.getSession('s-pin').pinned, true);

    // list 按 updatedAt 倒序
    const listed = await persistenceB.list();
    assert.deepEqual(listed.map(item => item.id), ['s-next', 's-pin']);

    // remove：内存与存储同时删除
    assert.equal(await persistenceB.remove('s-pin'), true);
    assert.equal(kernelB.getSession('s-pin'), null);
    const afterRemove = await persistenceB.list();
    assert.deepEqual(afterRemove.map(item => item.id), ['s-next']);
});

test('会话增强：workspaceProjectId / permissionMode / archived 往返并在 restore 后保留', async () => {
    const store = createSessionStore({backend: createMemoryBackend()});
    const kernelA = createKernel({host: createStubHost()});
    const persistenceA = createSessionPersistence({kernel: kernelA, store});
    const session = kernelA.createSession({id: 's-ws-meta', title: '工作区归档会话'});
    session.workspaceProjectId = 'ws-main';
    session.permissionMode = 'full';
    session.archived = true;
    session.updatedAt = 1200;
    session.messages.push({role: 'user', content: '问题'});
    assert.equal(await persistenceA.save('s-ws-meta'), true);

    const stored = (await store.load()).sessions.find(item => item.id === 's-ws-meta');
    assert.equal(stored.workspaceProjectId, 'ws-main');
    assert.equal(stored.permissionMode, 'full');
    assert.equal(stored.archived, true);

    const kernelB = createKernel({host: createStubHost()});
    const persistenceB = createSessionPersistence({kernel: kernelB, store});
    await persistenceB.restore();
    const restored = kernelB.getSession('s-ws-meta');
    assert.equal(restored.workspaceProjectId, 'ws-main');
    assert.equal(restored.permissionMode, 'full');
    assert.equal(restored.archived, true);
});

test('runtime.chat：推理流（reasoning）随 assistant 消息持久化', async () => {
    const store = createSessionStore({backend: createMemoryBackend()});
    const kernel = createKernel({host: createStubHost()});
    const stack = createAgentStack({
        kernel,
        providers: [MODEL_PROVIDER],
        routing: {default: 'test/m'},
        sessionStore: store,
        fetchImpl: async () => new Response(stringToStream([
            'data: {"choices":[{"delta":{"reasoning_content":"先分析"}}]}\n\n',
            'data: {"choices":[{"delta":{"reasoning_content":"再回答"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"结论"}}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4}}\n\n',
            'data: [DONE]\n\n'
        ].join('')), {status: 200, headers: {'content-type': 'text/event-stream'}})
    });
    const types = [];
    for await (const chunk of stack.runtime.chat({text: '思考一下', sessionId: 's-think'})) {
        types.push(chunk.type);
    }
    assert.ok(types.includes('reasoning'));
    const session = kernel.getSession('s-think');
    const assistant = session.messages.find(item => item.role === 'assistant');
    assert.equal(assistant.content, '结论');
    assert.equal(assistant.reasoning, '先分析再回答');
    const stored = (await store.load()).sessions.find(item => item.id === 's-think');
    assert.equal(stored.messages.find(item => item.role === 'assistant').reasoning, '先分析再回答');
    assert.ok(stored.messages.find(item => item.role === 'assistant').thinkMs >= 1);
});

test('R40：sessionToChatView 保留仅含 reasoning 的工具步骤与 thinkMs', () => {
    const session = {
        id: 's-reason-steps',
        messages: [
            {role: 'user', content: '改主题色'},
            {role: 'assistant', content: '', reasoning: '先查动作', thinkMs: 2, toolCalls: [{id: 'c1', name: 'project__getOverview', arguments: '{}'}]},
            {role: 'tool', toolCallId: 'c1', toolName: 'project__getOverview', content: JSON.stringify({ok: true, data: {available: false}})},
            {role: 'assistant', content: '看这个', reasoning: '再输出卡片', thinkMs: 3}
        ]
    };
    const view = sessionToChatView(session);
    assert.deepEqual(view.map(item => item.role), ['user', 'assistant', 'tool', 'assistant']);
    assert.equal(view[1].content, '');
    assert.equal(view[1].reasoning, '先查动作');
    assert.equal(view[1].thinkMs, 2);
    assert.equal(view[3].reasoning, '再输出卡片');
    assert.equal(view[3].thinkMs, 3);
});

test('R10 消息元信息：用户时间、回答完成时间、用量与模型随会话持久化并恢复', async () => {
    const store = createSessionStore({backend: createMemoryBackend()});
    const kernel = createKernel({host: createStubHost()});
    const stack = createAgentStack({
        kernel,
        providers: [MODEL_PROVIDER],
        routing: {default: 'test/m'},
        sessionStore: store,
        fetchImpl: async () => new Response(stringToStream([
            'data: {"choices":[{"delta":{"content":"带元信息"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"的回复"}}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":30,"prompt_tokens_details":{"cached_tokens":90}}}\n\n',
            'data: [DONE]\n\n'
        ].join('')), {status: 200, headers: {'content-type': 'text/event-stream'}})
    });
    const started = Date.now();
    for await (const chunk of stack.runtime.chat({text: '带元信息的问题', sessionId: 's-meta'})) {
        assert.ok(chunk && chunk.type);
    }
    const session = kernel.getSession('s-meta');
    assert.equal(session.messages.length, 2);
    const user = session.messages[0];
    const assistant = session.messages[1];
    assert.ok(Number(user.createdAt) >= started, '用户消息记录发送时间');
    assert.ok(Number(assistant.finishedAt) >= started, '助手消息记录最后正文时间');
    assert.deepEqual(assistant.usage, {inputTokens: 120, outputTokens: 30, cachedTokens: 90});
    assert.equal(assistant.provider, 'test');
    assert.equal(assistant.model, 'm');

    const stored = (await store.load()).sessions.find(item => item.id === 's-meta');
    assert.ok(stored.messages[0].createdAt >= started);
    assert.ok(stored.messages[1].finishedAt >= started);
    assert.equal(stored.messages[1].usage.inputTokens, 120);
    assert.equal(stored.messages[1].usage.outputTokens, 30);
    assert.equal(stored.messages[1].usage.cachedTokens, 90);
    assert.equal(stored.messages[1].provider, 'test');
    assert.equal(stored.messages[1].model, 'm');

    const view = sessionToChatView(stored);
    assert.equal(view.length, 2);
    assert.ok(view[0].createdAt >= started);
    assert.ok(view[1].finishedAt >= started);
    assert.equal(view[1].usage.inputTokens, 120);
    assert.equal(view[1].usage.outputTokens, 30);
    assert.equal(view[1].usage.cachedTokens, 90);
    assert.equal(view[1].provider, 'test');
    assert.equal(view[1].model, 'm');
});

test('R10 旧会话消息不带元信息时仍可正常读写', async () => {
    const store = createSessionStore({backend: createMemoryBackend()});
    const kernel = createKernel({host: createStubHost()});
    const persistence = createSessionPersistence({kernel, store});
    const old = kernel.createSession({id: 's-legacy', title: '旧会话'});
    old.messages.push({role: 'user', content: '旧问题'});
    old.messages.push({role: 'assistant', content: '旧回答'});
    assert.equal(await persistence.save('s-legacy'), true);
    const stored = (await store.load()).sessions.find(item => item.id === 's-legacy');
    assert.equal(stored.messages.length, 2);
    assert.equal('createdAt' in stored.messages[0], false);
    assert.equal('usage' in stored.messages[1], false);
    const view = sessionToChatView(stored);
    assert.equal(view.length, 2);
    assert.equal('createdAt' in view[0], false);
    assert.equal('finishedAt' in view[1], false);
});

test('R13 图片输入持久化：user 附件与 contentParts 保存，preview 从图片 dataURL 恢复', () => {
    const dataUrl = 'data:image/png;base64,QUJD';
    const stored = serializeMessage({
        role: 'user',
        content: '看看这张图',
        createdAt: 1700000000123,
        attachments: [{
            id: 'att-1',
            name: 'shot.png',
            kind: 'image',
            size: 3,
            sizeText: '3 B',
            mime: 'image/png',
            preview: dataUrl
        }],
        contentParts: [
            {type: 'text', text: '看看这张图'},
            {type: 'image_url', image_url: {url: dataUrl}}
        ]
    });
    assert.equal(stored.createdAt, 1700000000123);
    assert.equal('preview' in stored.attachments[0], false);
    assert.equal(stored.attachments[0].name, 'shot.png');
    assert.deepEqual(stored.contentParts, [
        {type: 'text', text: '看看这张图'},
        {type: 'image_url', image_url: {url: dataUrl}}
    ]);

    const roundTrip = serializeSession({id: 's-img', title: '图片', messages: [stored]});
    const view = sessionToChatView(roundTrip);
    assert.equal(view[0].role, 'user');
    assert.equal(view[0].createdAt, 1700000000123);
    assert.equal(view[0].attachments[0].name, 'shot.png');
    assert.equal(view[0].attachments[0].preview, dataUrl);

    // 只接受 data:image 或 http(s) 图片，且最多保留 6 张
    const parts = [{type: 'text', text: 'x'}];
    for (let i = 0; i < 8; i += 1) parts.push({type: 'image_url', image_url: {url: `data:image/png;base64,AA${i}`}});
    parts.push({type: 'image_url', image_url: {url: 'javascript:alert(1)'}});
    const sanitized = serializeMessage({role: 'user', content: 'x', contentParts: parts});
    assert.equal(sanitized.contentParts.filter(p => p.type === 'image_url').length, 6);
    assert.ok(sanitized.contentParts.every(p => p.type !== 'image_url' || p.image_url.url.startsWith('data:image/')));
});

test('R44 会话统计：serializeSession / loadStoredSessions 往返保留 stats，旧会话不写空 stats', () => {
    const stats = {
        modelMs: 246000,
        toolMs: 32000,
        ttftMsTotal: 8200,
        ttftCount: 2,
        genMs: 2000,
        genTokens: 68,
        context: {
            used: 1000,
            system: 300,
            tools: 200,
            messages: 500,
            window: 128000,
            approximate: false,
            updatedAt: 1700000000123
        },
        updatedAt: 1700000000456
    };
    const serialized = serializeSession({id: 's-stats', title: '统计', messages: [], stats});
    assert.deepEqual(serialized.stats, stats);

    const dumped = dumpSessions([serialized], {now: 1700000001000});
    const loaded = loadStoredSessions(dumped);
    assert.equal(loaded.sessions.length, 1);
    assert.deepEqual(loaded.sessions[0].stats, stats);
    assert.equal(loaded.sessions[0].stats.context.system, 300);
    assert.equal(loaded.sessions[0].stats.context.window, 128000);

    const legacy = serializeSession({id: 's-legacy', messages: []});
    assert.equal('stats' in legacy, false);
});