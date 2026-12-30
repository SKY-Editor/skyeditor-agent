/**
 * R0 契约测试：类型、Schema、Registry、三个只读能力、修订号与确认。
 * 运行：npm run test:v3
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    AgentError,
    ERROR_CODES,
    assertCapabilityDescriptor,
    assertUIComponent,
    createContextItem,
    normalizeChatRequest,
    validateSchema
} from '../../src/v3/index.js';
import {
    CapabilityRegistry,
    EventBus,
    RevisionTracker,
    createEditorHost,
    createKernel,
    createStubHost,
    registerReadOnlyCapabilities
} from '../../src/v3/index.js';

const makeReadHost = () => ({
    project: {
        getOverview: () => ({
            available: true,
            name: '测试作品',
            targetCount: 2,
            spriteCount: 1,
            stageCount: 1,
            blockCount: 12,
            assetCount: 3
        }),
        getRevision: () => 0
    },
    runtime: {
        getFps: () => 58
    },
    workspace: {
        getTree: () => ({
            id: 'sky-workspace',
            name: '工作区',
            children: [{id: 'project', name: '测试作品', children: []}]
        })
    }
});

const makeRegistry = (host = makeReadHost()) => {
    const eventBus = new EventBus();
    const revisionTracker = new RevisionTracker(0);
    const registry = new CapabilityRegistry({eventBus, revisionTracker});
    registerReadOnlyCapabilities(registry);
    return {registry, eventBus, revisionTracker, host};
};

test('CapabilityDescriptor：合法描述符通过，缺字段/坏 id/未知域报错', () => {
    const valid = {
        id: 'project.getOverview',
        domain: 'project',
        title: '项目总览',
        description: '读取项目统计',
        inputSchema: {type: 'object'},
        outputSchema: {type: 'object'},
        risk: 'read',
        requiresConfirm: false,
        handler: async () => ({ok: true, data: {}})
    };
    assert.doesNotThrow(() => assertCapabilityDescriptor(valid));
    assert.throws(
        () => assertCapabilityDescriptor({...valid, id: 'bad id'}),
        error => error instanceof AgentError && error.code === ERROR_CODES.INTERNAL
    );
    assert.throws(() => assertCapabilityDescriptor({...valid, domain: 'nope'}));
    assert.throws(() => assertCapabilityDescriptor({...valid, handler: null}));
});

test('JSON Schema 子集：必填、类型、枚举、额外字段', () => {
    const schema = {
        type: 'object',
        required: ['name', 'count'],
        additionalProperties: false,
        properties: {
            name: {type: 'string', minLength: 1},
            count: {type: 'integer', minimum: 0},
            mode: {type: 'string', enum: ['a', 'b']}
        }
    };
    assert.equal(validateSchema({name: 'x', count: 1}, schema).valid, true);
    assert.equal(validateSchema({name: 'x'}, schema).valid, false);
    assert.equal(validateSchema({name: 'x', count: 1, extra: true}, schema).valid, false);
    assert.equal(validateSchema({name: 'x', count: -1}, schema).valid, false);
    assert.equal(validateSchema({name: 'x', count: 1, mode: 'c'}, schema).valid, false);
});

test('ContextItem：补默认 id / revision / tokens，非法 layer 报错', () => {
    const item = createContextItem({layer: 'L1', source: 'project.snapshot', content: {a: 1}});
    assert.equal(item.id, 'L1:project.snapshot');
    assert.equal(item.revision, '0');
    assert.equal(item.tokens, 0);
    assert.throws(() => createContextItem({layer: 'L9', source: 'x', content: {}}));
});

test('ChatRequest：stream 默认 true，缺 model / 空 messages / 坏 role 报错', () => {
    const request = normalizeChatRequest({
        model: 'openai/gpt-4.1',
        messages: [{role: 'user', content: '你好'}]
    });
    assert.equal(request.stream, true);
    assert.throws(() => normalizeChatRequest({messages: [{role: 'user'}]}));
    assert.throws(() => normalizeChatRequest({model: 'x', messages: []}));
    assert.throws(() => normalizeChatRequest({model: 'x', messages: [{role: 'robot'}]}));
});

test('UIComponent：合法组件通过，未知 type / 缺 action label 报错', () => {
    const component = {
        type: 'settings-panel',
        id: 'model-setup',
        props: {schema: []},
        actions: [{id: 'save', label: '保存', capability: 'settings.set'}]
    };
    assert.doesNotThrow(() => assertUIComponent(component));
    assert.throws(() => assertUIComponent({...component, type: 'unknown'}));
    assert.throws(() => assertUIComponent({...component, actions: [{id: 'x'}]}));
});

test('Registry：注册只读 + 源码 + 工作区 + UI 能力，工具名映射可逆', () => {
    const {registry} = makeRegistry();
    // 项目只读 6 + 项目操作 3 + runtime 1 + file 工作区 6 + source 4 + editor 3 + ui 2 + utility 7（R34）
    assert.equal(registry.list().length, 32);
    const tools = registry.toToolSchemas();
    assert.deepEqual(
        tools.map(tool => tool.name).sort(),
        [
            'editor__invoke',
            'editor__listActions',
            'editor__openSettings',
            'file__getWorkspace',
            'file__listTree',
            'file__read',
            'file__reveal',
            'file__search',
            'file__stat',
            'project__create',
            'project__getExtensions',
            'project__getOverview',
            'project__getStage',
            'project__getTarget',
            'project__getVariables',
            'project__listTargets',
            'project__open',
            'project__revealFile',
            'runtime__getFps',
            'source__listTargets',
            'source__readTarget',
            'source__undo',
            'source__writeTarget',
            'ui__ask',
            'ui__render',
            'utility__calculate',
            'utility__convertCurrency',
            'utility__convertUnit',
            'utility__counter',
            'utility__getRegion',
            'utility__getTime',
            'utility__getWeather'
        ]
    );
    assert.equal(registry.resolveToolName('project__getOverview'), 'project.getOverview');
    assert.equal(registry.resolveToolName('project.getOverview'), 'project.getOverview');
    assert.equal(registry.resolveToolName('nope'), null);
});

test('project.getOverview：返回宿主统计并带上当前 revision', async () => {
    const {registry, host, revisionTracker} = makeRegistry();
    const result = await registry.invoke(
        {id: 'c1', capability: 'project.getOverview', input: {}},
        {host, sessionId: 's1', turnId: 't1'}
    );
    assert.equal(result.ok, true);
    assert.equal(result.data.name, '测试作品');
    assert.equal(result.data.blockCount, 12);
    assert.equal(result.revision, revisionTracker.get());
});

test('runtime.getFps：数字与对象两种宿主返回值都归一化', async () => {
    const {registry, host} = makeRegistry();
    const result = await registry.invoke(
        {id: 'c2', capability: 'runtime.getFps', input: {}},
        {host}
    );
    assert.equal(result.ok, true);
    assert.equal(result.data.fps, 58);

    const objectHost = {
        ...host,
        runtime: {getFps: () => ({fps: 30, running: true})}
    };
    const objectResult = await registry.invoke(
        {id: 'c3', capability: 'runtime.getFps', input: {}},
        {host: objectHost}
    );
    assert.equal(objectResult.data.fps, 30);
    assert.equal(objectResult.data.running, true);
});

test('file.getWorkspace：返回工作区树；depth 非法被 schema 拦下', async () => {
    const {registry, host} = makeRegistry();
    const ok = await registry.invoke(
        {id: 'c4', capability: 'file.getWorkspace', input: {}},
        {host}
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.data.id, 'sky-workspace');
    assert.equal(ok.data.children.length, 1);

    const bad = await registry.invoke(
        {id: 'c5', capability: 'file.getWorkspace', input: {depth: 0}},
        {host}
    );
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, ERROR_CODES.INPUT_INVALID);
});

test('未知能力返回 E_CAPABILITY_NOT_FOUND', async () => {
    const {registry, host} = makeRegistry();
    const result = await registry.invoke(
        {id: 'c6', capability: 'project.nope', input: {}},
        {host}
    );
    assert.equal(result.ok, false);
    assert.equal(result.error.code, ERROR_CODES.CAPABILITY_NOT_FOUND);
});

test('Host 缺入口时返回 E_HOST_UNAVAILABLE', async () => {
    const {registry} = makeRegistry();
    const result = await registry.invoke(
        {id: 'c7', capability: 'runtime.getFps', input: {}},
        {host: {project: {}, workspace: {}}}
    );
    assert.equal(result.ok, false);
    assert.equal(result.error.code, ERROR_CODES.HOST_UNAVAILABLE);
});

test('写能力：缺 baseRev / 旧 baseRev 返回 E_CONFLICT，成功后 revision+1 并发事件', async () => {
    const {registry, host, eventBus, revisionTracker} = makeRegistry();
    const seen = [];
    eventBus.on('project.changed', payload => seen.push(payload));

    registry.register({
        id: 'project.testWrite',
        domain: 'project',
        title: '测试写入',
        description: '测试用的可逆写入',
        inputSchema: {
            type: 'object',
            required: ['value'],
            properties: {value: {type: 'number'}},
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['value'],
            properties: {value: {type: 'number'}}
        },
        risk: 'write',
        requiresConfirm: false,
        events: ['project.changed'],
        handler: async input => ({ok: true, data: {value: input.value}})
    });

    const noRev = await registry.invoke(
        {id: 'w1', capability: 'project.testWrite', input: {value: 1}},
        {host}
    );
    assert.equal(noRev.ok, false);
    assert.equal(noRev.error.code, ERROR_CODES.CONFLICT);

    const ok = await registry.invoke(
        {id: 'w2', capability: 'project.testWrite', input: {value: 1}},
        {host, baseRev: 0}
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.revision, 1);
    assert.equal(revisionTracker.get(), 1);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].capability, 'project.testWrite');

    const stale = await registry.invoke(
        {id: 'w3', capability: 'project.testWrite', input: {value: 2}},
        {host, baseRev: 0}
    );
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, ERROR_CODES.CONFLICT);
});

test('危险能力：无确认入口 E_CONFIRM_REQUIRED，拒绝 E_CANCELLED，批准后执行', async () => {
    const {registry, host} = makeRegistry();
    registry.register({
        id: 'project.testDestroy',
        domain: 'project',
        title: '测试删除',
        description: '测试用的破坏性操作',
        inputSchema: {type: 'object', properties: {}},
        outputSchema: {type: 'object', properties: {done: {type: 'boolean'}}},
        risk: 'destructive',
        requiresConfirm: true,
        handler: async () => ({ok: true, data: {done: true}})
    });

    const missing = await registry.invoke(
        {id: 'd1', capability: 'project.testDestroy', input: {}},
        {host}
    );
    assert.equal(missing.error.code, ERROR_CODES.CONFIRM_REQUIRED);

    const rejected = await registry.invoke(
        {id: 'd2', capability: 'project.testDestroy', input: {}},
        {host, confirm: async () => false}
    );
    assert.equal(rejected.error.code, ERROR_CODES.CANCELLED);

    const approved = await registry.invoke(
        {id: 'd3', capability: 'project.testDestroy', input: {}},
        {host, baseRev: 0, confirm: async () => true}
    );
    assert.equal(approved.ok, true);
    assert.equal(approved.data.done, true);
});

test('EventBus：监听器抛错不影响其它监听器，recent 可按前缀过滤', () => {
    const bus = new EventBus();
    const seen = [];
    bus.on('project.changed', () => {
        throw new Error('bad listener');
    });
    bus.on('project.changed', payload => seen.push(payload));
    bus.emit('project.changed', {revision: 1});
    bus.emit('runtime.state', {running: true});
    assert.equal(seen.length, 1);
    assert.equal(bus.recent('project.').length, 1);
    assert.equal(bus.recent().length, 2);
});

test('Kernel：会话 / 轮次 / 能力调用 / 工具列表', async () => {
    const host = makeReadHost();
    const kernel = createKernel({host});
    const session = kernel.createSession({title: '测试'});
    const turn = kernel.beginTurn(session.id, {goal: '看看项目'});

    const result = await kernel.invoke('project.getOverview', {}, {
        sessionId: session.id,
        turnId: turn.id
    });
    assert.equal(result.ok, true);
    assert.equal(kernel.getRevision(), 0);
    assert.equal(kernel.listTools().length, 32);

    kernel.endTurn(session.id, turn.id);
    assert.equal(kernel.getSession(session.id).turns[0].status, 'completed');
});

test('Stub Host：明确返回 available:false，不伪造项目数据', async () => {
    const kernel = createKernel({host: createStubHost()});
    const result = await kernel.invoke('project.getOverview', {});
    assert.equal(result.ok, true);
    assert.equal(result.data.available, false);
    assert.equal(result.data.blockCount, 0);
});

test('EditorHost：从 vm 统计角色/积木/素材，按 depth 裁剪工作区树', async () => {
    const listeners = new Map();
    const vm = {
        runtime: {
            targets: [
                {
                    isOriginal: true,
                    isStage: true,
                    blocks: {_blocks: {a: {}, b: {}}},
                    sprite: {costumes: [{}, {}], sounds: [{}]}
                },
                {
                    isOriginal: true,
                    isStage: false,
                    blocks: {_blocks: {c: {}}},
                    sprite: {costumes: [{}], sounds: []}
                },
                {
                    // clone 不应计入项目统计
                    isOriginal: false,
                    isStage: false,
                    blocks: {_blocks: {d: {}}},
                    sprite: {costumes: [{}], sounds: [{}]}
                }
            ],
            frameLoop: {framerate: 60, running: true},
            threads: [{id: 'thread-1'}],
            on: (event, listener) => listeners.set(event, listener),
            removeListener: (event, listener) => {
                if (listeners.get(event) === listener) listeners.delete(event);
            }
        }
    };

    const host = createEditorHost({
        vm,
        getProjectTitle: () => '测试作品.sb3',
        getWorkspaceTree: () => ({
            id: 'sky-workspace',
            name: '工作区',
            kind: 'folder',
            children: [
                {
                    id: 'sky-workspace/测试作品',
                    name: '测试作品',
                    kind: 'folder',
                    children: [{id: 'sky-workspace/测试作品/角色.sprite3', name: '角色.sprite3', kind: 'file'}]
                }
            ]
        })
    });

    const overview = await host.project.getOverview();
    assert.equal(overview.name, '测试作品');
    assert.equal(overview.targetCount, 2);
    assert.equal(overview.spriteCount, 1);
    assert.equal(overview.blockCount, 3);
    assert.equal(overview.assetCount, 4);

    const tree = host.workspace.getTree({depth: 1});
    assert.equal(tree.children.length, 1);
    assert.equal(tree.children[0].children.length, 0);
    assert.equal(tree.children[0].truncated, true);

    const onStep = listeners.get('AFTER_EXECUTE');
    assert.equal(typeof onStep, 'function');
    onStep();
    onStep();
    const fps = host.runtime.getFps();
    assert.equal(fps.fps, 2);
    assert.equal(fps.running, true);

    // 渲染循环常驻不代表项目在运行：没有活动线程时应为 false。
    const idleHost = createEditorHost({
        vm: {...vm, runtime: {...vm.runtime, threads: []}}
    });
    assert.equal(idleHost.runtime.getFps().running, false);
    idleHost.dispose();

    host.dispose();
    assert.equal(listeners.has('AFTER_EXECUTE'), false);
});
