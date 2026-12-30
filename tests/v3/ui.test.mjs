/**
 * R4 生成式 UI 协议测试：
 *   - ui.render 白名单校验（未知 type / 未注册能力 / 未知 props 丢弃 / 截断）
 *   - dispatchUIEvent：表单动作、prompt 动作、未知组件/动作错误码、写能力 baseRev、危险动作确认
 *   - 运行时：ui.render 工具结果产生 {type:'ui'} 事件；系统提示词含 UI 规则
 * 运行：npm run test:v3
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {createKernel} from '../../src/v3/core/kernel.js';
import {createStubHost} from '../../src/v3/host/hostContract.js';
import {createAgentStack} from '../../src/v3/runtime/createAgentStack.js';
import {createUIDispatcher, normalizeUIComponent} from '../../src/v3/ui/index.js';
import {normalizeAskInput, buildAskResult} from '../../src/v3/ui/askContract.js';
import {buildSystemPrompt} from '../../src/v3/context/systemPrompt.js';
import {ERROR_CODES} from '../../src/v3/shared/errors.js';
import {createPermissionPolicy, evaluatePermission} from '../../src/v3/shared/permissions.js';
import {stringToStream} from '../../src/v3/model/sse.js';
import {assignThinkModes, hasReasoningText, isPendingThinking, formatDeepThinkTitle} from '../../src/ui/v4/thinkingView.js';
import {
    buildSessionStatus,
    formatCompactTokens,
    formatDuration,
    formatInt,
    formatLatency,
    formatTokenLimit,
    formatTps
} from '../../src/ui/v4/sessionStats.js';
import {
    DEFAULT_PLUGIN_SETTINGS,
    INSTALLED_PLUGINS_KEY,
    PLUGIN_SETTINGS_KEY,
    loadInstalledPlugins,
    loadPluginSettings,
    normalizeInstalledPlugins,
    normalizeLoopMaxSteps,
    normalizePluginSettings,
    normalizeToolRepeatLimit,
    saveInstalledPlugins,
    savePluginSettings,
    setInstalledPluginEnabled,
    validatePluginInstallInput
} from '../../src/ui/v4/pluginSettings.js';
import {
    installHostPlugin,
    isPluginHostAvailable,
    listHostPlugins,
    removeHostPlugin,
    setHostPluginEnabled,
    syncPluginCapabilities
} from '../../src/ui/v4/pluginHost.js';

const sseResponse = text => new Response(stringToStream(text), {
    status: 200,
    headers: {'content-type': 'text/event-stream'}
});

const toolCallSSE = (name, argsObj = {}, id = 'call_1') => {
    const payload = {
        choices: [{
            delta: {
                tool_calls: [{
                    index: 0,
                    id,
                    function: {name, arguments: JSON.stringify(argsObj)}
                }]
            }
        }]
    };
    return `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`;
};

const textSSE = (text, usage = {prompt_tokens: 10, completion_tokens: 3}) => [
    `data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}\n\n`,
    `data: {"choices":[],"usage":${JSON.stringify(usage)}}\n\n`,
    'data: [DONE]\n\n'
].join('');

const provider = {
    id: 'test',
    type: 'openai-compatible',
    label: '测试',
    baseUrl: 'https://example.com/v1',
    apiKeyRef: 'key',
    models: [{id: 'm', contextWindow: 32000, maxOutput: 4096}]
};

const makeStack = (fetchImpl = async () => sseResponse(textSSE('ok'))) => {
    const kernel = createKernel({host: createStubHost()});
    kernel.registry.register({
        id: 'test.echo',
        domain: 'project',
        title: '回显',
        description: '测试用只读回显能力',
        inputSchema: {
            type: 'object',
            required: ['value'],
            properties: {value: {type: 'string'}},
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['value'],
            properties: {value: {type: 'string'}}
        },
        risk: 'read',
        requiresConfirm: false,
        events: [],
        handler: async input => ({ok: true, data: {value: input.value}})
    });
    kernel.registry.register({
        id: 'test.writeValue',
        domain: 'project',
        title: '测试写值',
        description: '测试用写能力',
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
        events: [],
        handler: async input => ({ok: true, data: {value: input.value}})
    });
    kernel.registry.register({
        id: 'test.destroyValue',
        domain: 'project',
        title: '测试破坏性写',
        description: '测试用破坏性能力',
        inputSchema: {
            type: 'object',
            required: ['value'],
            properties: {value: {type: 'string'}},
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['value'],
            properties: {value: {type: 'string'}}
        },
        risk: 'destructive',
        requiresConfirm: true,
        events: [],
        handler: async input => ({ok: true, data: {value: input.value}})
    });
    const stack = createAgentStack({
        kernel,
        providers: [provider],
        routing: {default: 'test/m'},
        fetchImpl
    });
    return {kernel, stack};
};

test('ui.render：合法组件规范化，未知 props 丢弃、title 截断、id 自动生成', async () => {
    const {kernel} = makeStack();
    const result = await kernel.invoke('ui.render', {
        type: 'form',
        title: 'A'.repeat(300),
        props: {
            fields: [
                {key: 'name', label: '名称', type: 'text', value: '角色1', bogus: true},
                {key: 'mode', label: '模式', type: 'nope', options: ['a', 'b']},
                {key: '', label: '无效字段'}
            ],
            values: {name: '角色1', extra: {nested: true}},
            unknownProp: 123,
            submitLabel: '保存'
        },
        actions: [
            {id: 'save', label: '保存', capability: 'test.echo', inputFrom: 'form', variant: 'primary'},
            {label: '继续聊', prompt: '帮我看看脚本'}
        ]
    }, {});

    assert.equal(result.ok, true);
    assert.equal(result.ui.type, 'form');
    assert.ok(result.ui.id.startsWith('ui_'));
    assert.equal(result.ui.title.length, 121);
    assert.equal(result.ui.props.unknownProp, undefined);
    assert.equal(result.ui.props.fields.length, 2);
    assert.equal(result.ui.props.fields[0].bogus, undefined);
    assert.equal(result.ui.props.fields[1].type, 'text');
    assert.deepEqual(result.ui.props.fields[1].options, [{label: 'a', value: 'a'}, {label: 'b', value: 'b'}]);
    assert.deepEqual(result.ui.props.values, {name: '角色1'});
    assert.equal(result.ui.actions.length, 2);
    assert.equal(result.ui.actions[0].capability, 'test.echo');
    assert.equal(result.ui.actions[0].inputFrom, 'form');
    assert.ok(result.ui.actions[1].id.startsWith('action_'));
    assert.equal(result.ui.actions[1].prompt, '帮我看看脚本');
    assert.deepEqual(result.events, ['ui.rendered']);
    assert.equal(result.revision, 0);
});

test('ui.render：未知 type 与未注册能力返回 E_UI_INVALID', async () => {
    const {kernel} = makeStack();
    const badType = await kernel.invoke('ui.render', {type: 'html-injection', props: {}}, {});
    assert.equal(badType.ok, false);
    assert.equal(badType.error.code, ERROR_CODES.UI_INVALID);

    const badCap = await kernel.invoke('ui.render', {
        type: 'action-button',
        props: {buttons: [{id: 'b1', label: '危险按钮'}]},
        actions: [{id: 'go', label: '执行', capability: 'nope.notRegistered'}]
    }, {});
    assert.equal(badCap.ok, false);
    assert.equal(badCap.error.code, ERROR_CODES.UI_INVALID);
    assert.ok(badCap.error.details.errors.some(message => message.includes('nope.notRegistered')));

    const noBinding = await kernel.invoke('ui.render', {
        type: 'confirm',
        props: {message: '真的要删除吗？'},
        actions: [{id: 'ok', label: '确定'}]
    }, {});
    assert.equal(noBinding.ok, false);
    assert.equal(noBinding.error.code, ERROR_CODES.UI_INVALID);
});

test('normalizeUIComponent：危险能力动作自动标记 confirm，白名单丢弃 unknown 字段', () => {
    const getCapability = id => ({
        'test.destroyValue': {risk: 'destructive'},
        'test.echo': {risk: 'read'}
    })[id] || null;
    const checked = normalizeUIComponent({
        type: 'asset-preview',
        props: {kind: 'image', src: 'data:image/png;base64,AAAA', name: '造型1', evil: '<script>'},
        actions: [
            {id: 'del', label: '删除', capability: 'test.destroyValue', input: {value: 'x'}},
            {id: 'say', label: '回显', capability: 'test.echo', input: {value: 'hi'}}
        ]
    }, {getCapability});
    assert.equal(checked.valid, true);
    assert.equal(checked.component.props.evil, undefined);
    assert.equal(checked.component.actions[0].confirm, true);
    assert.equal(checked.component.actions[1].confirm, undefined);
});

test('dispatchUIEvent：表单动作调用真实能力，input 合并与 inputFrom=form 两种模式', async () => {
    const {stack} = makeStack();
    const {dispatch} = createUIDispatcher({kernel: stack.runtime.kernel});

    const formComponent = {
        type: 'form',
        id: 'form-1',
        props: {fields: [{key: 'value', label: '值', type: 'text'}]},
        actions: [
            {id: 'submit', label: '提交', capability: 'test.echo', inputFrom: 'form'},
            {id: 'fixed', label: '固定参数', capability: 'test.echo', input: {value: '固定'}}
        ]
    };
    const submit = await dispatch({component: formComponent, actionId: 'submit', values: {value: '用户输入'}});
    assert.equal(submit.ok, true);
    assert.deepEqual(submit.data, {value: '用户输入'});

    const merged = await dispatch({component: formComponent, actionId: 'submit', values: {value: '覆盖'}});
    assert.equal(merged.data.value, '覆盖');

    const fixed = await dispatch({component: formComponent, actionId: 'fixed', values: {value: '会被覆盖'}});
    assert.equal(fixed.data.value, '会被覆盖');
});

test('dispatchUIEvent：prompt 动作返回 kind=prompt；未知组件/动作错误码', async () => {
    const {stack, kernel} = makeStack();
    const {dispatch} = createUIDispatcher({kernel});
    const component = {
        type: 'action-button',
        id: 'btn-1',
        props: {},
        actions: [{id: 'ask', label: '继续', prompt: '继续生成脚本'}]
    };
    const promptResult = await dispatch({component, actionId: 'ask'});
    assert.equal(promptResult.ok, true);
    assert.equal(promptResult.kind, 'prompt');
    assert.equal(promptResult.prompt, '继续生成脚本');

    const noComponent = await dispatch({component: null, componentId: 'missing', actionId: 'ask'});
    assert.equal(noComponent.ok, false);
    assert.equal(noComponent.error.code, ERROR_CODES.UI_COMPONENT_NOT_FOUND);

    const noAction = await dispatch({component, actionId: 'not-exist'});
    assert.equal(noAction.ok, false);
    assert.equal(noAction.error.code, ERROR_CODES.UI_ACTION_NOT_FOUND);

    const runtimeResult = await stack.runtime.dispatchUIEvent({component, actionId: 'ask'});
    assert.equal(runtimeResult.kind, 'prompt');
});

test('dispatchUIEvent：写能力带 baseRev 校验，冲突返回 E_CONFLICT；破坏性动作需确认', async () => {
    const {stack, kernel} = makeStack();
    const component = {
        type: 'form',
        id: 'write-1',
        props: {fields: [{key: 'value', label: '数值', type: 'number'}]},
        actions: [
            {id: 'save', label: '保存', capability: 'test.writeValue', inputFrom: 'form'},
            {id: 'destroy', label: '销毁', capability: 'test.destroyValue', inputFrom: 'form', confirm: true}
        ]
    };
    const first = await stack.runtime.dispatchUIEvent({
        component, actionId: 'save', values: {value: 7}, baseRev: 0
    });
    assert.equal(first.ok, true);
    assert.equal(first.revision, 1);
    assert.equal(kernel.getRevision(), 1);

    const stale = await stack.runtime.dispatchUIEvent({
        component, actionId: 'save', values: {value: 8}, baseRev: 0
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, ERROR_CODES.CONFLICT);
    assert.equal(kernel.getRevision(), 1);

    const needConfirm = await stack.runtime.dispatchUIEvent({
        component, actionId: 'destroy', values: {value: 'x'}, baseRev: 1
    });
    assert.equal(needConfirm.ok, false);
    assert.equal(needConfirm.error.code, ERROR_CODES.CONFIRM_REQUIRED);

    const confirmed = await stack.runtime.dispatchUIEvent({
        component, actionId: 'destroy', values: {value: 'x'}, baseRev: 1, confirm: async () => true
    });
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.revision, 2);
});

test('运行时：模型调用 ui__render 后产出 {type:"ui"} 事件，结果回填到工具消息', async () => {
    const requests = [];
    let callIndex = 0;
    const componentArgs = {
        type: 'confirm',
        title: '确认操作',
        props: {message: '要读取项目总览吗？', danger: false},
        actions: [{id: 'yes', label: '读取', capability: 'project.getOverview', input: {}}]
    };
    const {stack} = makeStack(async (url, options) => {
        requests.push(JSON.parse(options.body));
        callIndex += 1;
        if (callIndex === 1) return sseResponse(toolCallSSE('ui__render', componentArgs, 'call_ui'));
        return sseResponse(textSSE('已生成卡片'));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 'ui-1', text: '给我一个卡片'})) {
        chunks.push(chunk);
    }

    const toolResult = chunks.find(chunk => chunk.type === 'tool-result');
    assert.equal(toolResult.toolCall.ok, true);
    assert.equal(toolResult.result.ui.type, 'confirm');

    const uiChunk = chunks.find(chunk => chunk.type === 'ui');
    assert.ok(uiChunk);
    assert.equal(uiChunk.ui.type, 'confirm');
    assert.equal(uiChunk.ui.title, '确认操作');
    assert.equal(uiChunk.ui.actions[0].capability, 'project.getOverview');
    assert.equal(uiChunk.toolCall.capability, 'ui.render');

    const second = requests[1];
    const toolMessage = second.messages.find(message => message.role === 'tool');
    assert.ok(toolMessage.content.includes('"ui"'));
    assert.equal(second.tools.some(tool => tool.function && tool.function.name === 'ui__render'), true);
});

test('系统提示词：带 ui__render / file__* 工具时自动追加对应规则段', () => {
    const {kernel} = makeStack();
    const prompt = buildSystemPrompt({tools: kernel.listTools()});
    assert.ok(prompt.includes('生成式 UI（ui.render）'));
    assert.ok(prompt.includes('Agent 工作区（file.*）'));
    assert.ok(prompt.includes('积木源码操作'));

    const empty = buildSystemPrompt({tools: []});
    assert.equal(empty.includes('生成式 UI 卡片'), false);
});

/* ── R18：直接/间接按钮卡片 + 询问卡片 ─────────────────────── */

test('R18：direct-button / project-card 白名单校验与未知字段丢弃', () => {
    const getCapability = id => ({id, risk: 'read'});
    const direct = normalizeUIComponent({
        type: 'direct-button',
        title: '打开设置',
        props: {actionId: 'editor.openSettings', description: '真实设置按钮', evil: 'x'},
        actions: [{id: 'go', label: '设置', capability: 'editor.invoke', input: {actionId: 'editor.openSettings'}}]
    }, {getCapability});
    assert.equal(direct.valid, true);
    assert.equal(direct.component.props.actionId, 'editor.openSettings');
    assert.equal(direct.component.props.evil, undefined);

    const project = normalizeUIComponent({
        type: 'project-card',
        title: '已新建项目「我的世界」',
        props: {
            projectId: 'tab-9',
            projectName: '我的世界',
            projectType: 'sky3d',
            typeLabel: 'SKY 3D 混合项目',
            description: '已在新标签页打开',
            rawHtml: '<b>x</b>'
        },
        actions: [
            {id: 'open', label: '打开项目', capability: 'project.open', input: {projectId: 'tab-9'}, variant: 'primary'},
            {id: 'reveal', label: '在文件管理器中打开', capability: 'project.revealFile', input: {projectId: 'tab-9'}}
        ]
    }, {getCapability});
    assert.equal(project.valid, true);
    assert.equal(project.component.props.projectType, 'sky3d');
    assert.equal(project.component.props.rawHtml, undefined);
    assert.equal(project.component.actions.length, 2);
    assert.equal(project.component.actions[0].capability, 'project.open');
    assert.equal(project.component.actions[1].capability, 'project.revealFile');
});

test('R18：askContract 规范化多问题 / 单选多选 / 其他输入 / 取消', () => {
    const normalized = normalizeAskInput({
        questions: [
            {title: '问题A', options: ['回答A', '回答B', '回答C']},
            {title: '问题B', multiple: true, options: [{label: '选项1'}, {label: '选项2'}]}
        ]
    });
    assert.equal(normalized.valid, true);
    assert.equal(normalized.ask.questions.length, 2);
    assert.equal(normalized.ask.questions[0].id, 'q1');
    assert.equal(normalized.ask.questions[0].multiple, false);
    assert.equal(normalized.ask.questions[1].multiple, true);
    assert.equal(normalized.ask.questions[1].options[0].label, '选项1');

    const result = buildAskResult(normalized.ask.questions, {
        answers: [
            {questionId: 'q1', selected: [2], other: ''},
            {questionId: 'q2', selected: [0, 1], other: '自己的回答'}
        ]
    });
    assert.equal(result.answered, true);
    assert.equal(result.cancelled, false);
    assert.deepEqual(result.answers[0].display, ['回答C']);
    assert.deepEqual(result.answers[1].display, ['选项1', '选项2', '自己的回答']);
    assert.equal(result.answers[1].other, '自己的回答');

    const cancelled = buildAskResult(normalized.ask.questions, {cancelled: true, answers: []});
    assert.equal(cancelled.answered, false);
    assert.equal(cancelled.cancelled, true);
    assert.deepEqual(cancelled.answers, []);

    assert.equal(normalizeAskInput({questions: []}).valid, false);
    assert.equal(normalizeAskInput({questions: [{title: '', options: ['a']}]}).valid, false);
});

test('R18：ui.ask 挂起等待 runtime.resolveAsk，提交 / 取消 / 中止都能返回', async () => {
    const {stack} = makeStack();
    const questions = [
        {id: 'a', title: '问题A', multiple: false, options: ['回答A', '回答B', '回答C']},
        {id: 'b', title: '问题B', multiple: true, options: ['X', 'Y']}
    ];
    const pending = stack.kernel.invoke('ui.ask', {questions}, {sessionId: 'ask-1', toolCallId: 'call_ask'});
    await new Promise(resolve => setTimeout(resolve, 10));
    const answeredResolve = stack.runtime.resolveAsk({
        sessionId: 'ask-1',
        toolCallId: 'call_ask',
        answers: [
            {questionId: 'a', selected: [2], other: ''},
            {questionId: 'b', selected: [0], other: '其他自由输入'}
        ]
    });
    assert.equal(answeredResolve.ok, true);
    const answered = await pending;
    assert.equal(answered.ok, true);
    assert.equal(answered.data.answered, true);
    assert.equal(answered.data.cancelled, false);
    assert.deepEqual(answered.data.answers[0].display, ['回答C']);
    assert.deepEqual(answered.data.answers[1].display, ['X', '其他自由输入']);

    const cancelPending = stack.kernel.invoke('ui.ask', {questions: [questions[0]]}, {
        sessionId: 'ask-1',
        toolCallId: 'call_cancel'
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(stack.runtime.resolveAsk({sessionId: 'ask-1', toolCallId: 'call_cancel', cancelled: true}).ok, true);
    const cancelled = await cancelPending;
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.data.answered, false);
    assert.equal(cancelled.data.cancelled, true);
    assert.deepEqual(cancelled.data.answers, []);

    const controller = new AbortController();
    const abortPending = stack.kernel.invoke('ui.ask', {questions: [questions[0]]}, {
        sessionId: 'ask-1',
        toolCallId: 'call_abort',
        signal: controller.signal
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    controller.abort();
    const aborted = await abortPending;
    assert.equal(aborted.ok, true);
    assert.equal(aborted.data.cancelled, true);
    assert.equal(aborted.data.answered, false);
});

test('R18：project.create 返回项目卡片，project.open / project.revealFile 调用真实宿主', async () => {
    const calls = [];
    const host = {
        ...createStubHost(),
        editor: {
            createProject: async ({name, type}) => {
                calls.push({create: {name, type}});
                // 与 sky-editor-api.js 真实宿主一致：结果包在 value/data 里
                const result = {
                    ok: true,
                    id: 'tab-9',
                    title: name || '未命名项目',
                    kind: type,
                    typeLabel: type === 'sky3d' ? 'SKY 3D 混合项目' : (type === '3d' ? '3D 项目' : 'Scratch 2D 项目')
                };
                return {ok: true, value: result, data: result};
            },
            activateProject: id => {
                calls.push({open: id});
                return {ok: true, message: '已切换'};
            },
            revealProjectInFileManager: async payload => {
                calls.push({reveal: payload});
                return {ok: true, value: {nodeId: '/我的世界.js'}, message: '已定位'};
            }
        }
    };
    const kernel = createKernel({host});
    const created = await kernel.invoke('project.create', {name: '我的世界', type: 'sky3d'}, {sessionId: 's1'});
    assert.equal(created.ok, true);
    assert.equal(created.data.title, '我的世界');
    assert.equal(created.data.type, 'sky3d');
    assert.equal(calls[0].create.name, '我的世界');
    assert.equal(calls[0].create.type, 'sky3d');
    assert.equal(created.ui.type, 'project-card');
    assert.equal(created.ui.props.projectName, '我的世界');
    assert.equal(created.ui.props.projectType, 'sky3d');
    assert.equal(created.ui.props.typeLabel, 'SKY 3D 混合项目');
    assert.deepEqual(created.ui.actions.map(action => action.capability), ['project.open', 'project.revealFile']);
    assert.equal(created.ui.actions[0].label, '打开项目');
    assert.equal(created.ui.actions[1].label, '在文件管理器中打开');

    const opened = await kernel.invoke('project.open', {projectId: 'tab-9'}, {sessionId: 's1'});
    assert.equal(opened.ok, true);
    assert.deepEqual(calls[1], {open: 'tab-9'});

    const revealed = await kernel.invoke('project.revealFile', {projectId: 'tab-9'}, {sessionId: 's1'});
    assert.equal(revealed.ok, true);
    assert.deepEqual(calls[2], {reveal: {projectId: 'tab-9'}});

    const bad = await kernel.invoke('project.create', {type: 'not-a-type'}, {sessionId: 's1'});
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, ERROR_CODES.INPUT_INVALID);
});

test('R18：权限门禁中 ui.ask 任意模式都可用，project.create 受限模式需绑定', () => {
    const restricted = createPermissionPolicy({mode: 'workspace-write'});
    assert.equal(evaluatePermission(restricted, {id: 'ui.ask', domain: 'ui', risk: 'read'}).allowed, true);
    assert.equal(evaluatePermission(restricted, {id: 'project.create', domain: 'project', risk: 'read'}).allowed, false);
    const full = createPermissionPolicy({mode: 'full'});
    assert.equal(evaluatePermission(full, {id: 'project.create', domain: 'project', risk: 'read'}).allowed, true);
});

test('R18：系统提示词包含直接/间接按钮与询问卡片规则', () => {
    const {kernel} = makeStack();
    const prompt = buildSystemPrompt({tools: kernel.listTools()});
    assert.ok(prompt.includes('直接按钮呈现'));
    assert.ok(prompt.includes('间接按钮呈现'));
    assert.ok(prompt.includes('向用户询问（ui.ask 询问卡片）'));
    assert.ok(prompt.includes('用户未回答'));
});
test('R21 feature-card：只保留 cardId 与 features，忽略 AI 传入的样式 / 标题 / actions', () => {
    const ok = normalizeUIComponent({
        type: 'feature-card',
        title: 'AI 标题',
        props: {
            cardId: 'feature-card',
            features: ['settings.theme.accent', 'editor.openSettings', 'settings.theme.accent'],
            title: '不应该保留',
            style: 'color:red',
            options: ['a']
        },
        actions: [{id: 'x', label: 'x', capability: 'editor.invoke'}]
    });
    assert.equal(ok.valid, true);
    assert.equal(ok.component.type, 'feature-card');
    assert.deepEqual(ok.component.props, {
        cardId: 'feature-card',
        features: ['settings.theme.accent', 'editor.openSettings']
    });
    assert.deepEqual(ok.component.actions, []);

    const empty = normalizeUIComponent({type: 'feature-card', props: {features: []}});
    assert.equal(empty.valid, false);

    const nonArray = normalizeUIComponent({type: 'feature-card', props: {features: 'settings.theme.accent'}});
    assert.equal(nonArray.valid, false);
});

test('R21 系统提示词：功能卡片要求只输出 cardId 与 features，嵌入控件自动带「在 XXX 中打开」', () => {
    const uiRules = buildSystemPrompt({tools: [{name: 'ui__render'}]});
    assert.equal(uiRules.includes('feature-card'), true);
    assert.equal(uiRules.includes('在 设置 / 菜单栏 中打开'), true);
    assert.equal(uiRules.includes('不要传 title/description/label/options/value/style'), true);
    // R39：ui.render 的 feature-card 同样默认只给 1 个最匹配功能，禁止多候选猜测
    assert.equal(uiRules.includes('feature-card 单一目标默认原则'), true);
    assert.equal(uiRules.includes('只能填 1 个最匹配的 action id'), true);
    assert.equal(uiRules.includes('严禁因搜索结果多于 1 条'), true);

    const all = buildSystemPrompt({
        tools: [{name: 'editor__listActions'}, {name: 'ui__render'}]
    });
    assert.equal(all.includes('{"cardId":"feature-card","features":["settings.theme.accent"]}'), true);
    assert.equal(all.includes('不决定样式'), true);
    assert.equal(all.includes('在 设置 中打开'), true);
});

test('R40 思考展示分配：每轮仅顶部一个「深度思考」，其余为不带时间的「思考」，空推理不显示', () => {
    assert.equal(hasReasoningText({role: 'assistant', reasoning: '   \n '}), false);
    const messages = [
        {id: 'u1', role: 'user'},
        {id: 'a1', role: 'assistant', reasoning: '第一步思考'},
        {id: 't1', role: 'tool'},
        {id: 'a2', role: 'assistant', reasoning: '第二步思考', content: '正文'},
        {id: 'a3', role: 'assistant', reasoning: '  '},
        {id: 'u2', role: 'user'},
        {id: 'a4', role: 'assistant', reasoning: ''},
        {id: 'a5', role: 'assistant', reasoning: '新的一轮思考'}
    ];
    const modes = assignThinkModes(messages);
    assert.equal(modes.get('a1'), 'deep');
    assert.equal(modes.get('a2'), 'inline');
    assert.equal(modes.get('a3'), 'none');
    assert.equal(modes.get('a4'), 'none');
    assert.equal(modes.get('a5'), 'deep');
});

test('R40 深度思考标题：进行中「深度思考 已思考 …」，完成后「已完成 用时 …」', () => {
    assert.equal(
        formatDeepThinkTitle({done: false, startedAt: 1000, now: 63000}),
        '深度思考 已思考 1分2秒'
    );
    assert.equal(
        formatDeepThinkTitle({done: true, thinkMs: 3661}),
        '已完成 用时 1时1分1秒'
    );
    assert.equal(formatDeepThinkTitle({done: true, thinkMs: null}), '已完成');
});

test('R41 发送后立即显示顶部深度思考：本轮首条 pending 等待态分配 deep，后续等待态不重复', () => {
    const waiting = {
        id: 'w1',
        role: 'assistant',
        reasoning: '',
        pending: true,
        thinkingActive: true,
        reasoningDone: false
    };
    assert.equal(isPendingThinking(waiting), true);
    // 已有实际 reasoning 或已结束的都不算等待态
    assert.equal(isPendingThinking({...waiting, reasoning: ' 已有思考 '}), false);
    assert.equal(isPendingThinking({...waiting, pending: false}), false);
    assert.equal(isPendingThinking({...waiting, reasoningDone: true}), false);

    const modes = assignThinkModes([
        {id: 'u1', role: 'user'},
        waiting,
        {...waiting, id: 'w2'},
        {id: 't1', role: 'tool'}
    ]);
    assert.equal(modes.get('w1'), 'deep');
    assert.equal(modes.get('w2'), 'none');

    // 本轮已有思考后，后续步骤的等待态不抢顶部深度思考；思考到达后按 inline 展示
    const later = assignThinkModes([
        {id: 'u2', role: 'user'},
        {id: 'a1', role: 'assistant', reasoning: '第一段思考', pending: false},
        {...waiting, id: 'w3'},
        {id: 'a3', role: 'assistant', reasoning: '后续思考'}
    ]);
    assert.equal(later.get('a1'), 'deep');
    assert.equal(later.get('w3'), 'none');
    assert.equal(later.get('a3'), 'inline');

    // 不思考直接回答/结束：不保留空的完成态思考框
    const noThink = assignThinkModes([
        {id: 'u3', role: 'user'},
        {id: 'e1', role: 'assistant', reasoning: '', pending: false, thinkingActive: false, reasoningDone: true}
    ]);
    assert.equal(noThink.get('e1'), 'none');
});

test('R44 底部状态栏数据：轮/步、会话统计、Token 用量与上下文构成', () => {
    const status = buildSessionStatus({
        messages: [
            {role: 'user', content: '问题一'},
            {role: 'assistant', content: '回答一'},
            {role: 'user', content: '问题二'},
            {role: 'assistant', content: '调用工具'},
            {role: 'assistant', content: '最终回答'}
        ],
        usage: {inputTokens: 73968299, outputTokens: 740363, cachedTokens: 70630976},
        modelInfo: {contextWindow: 1048576},
        stats: {
            modelMs: 23461000,
            toolMs: 3169000,
            ttftMsTotal: 8200 * 4,
            ttftCount: 4,
            genMs: 20000,
            genTokens: 680,
            context: {
                used: 245000,
                system: 1800,
                tools: 8900,
                messages: 194000,
                window: 1048576,
                approximate: false,
                updatedAt: 1700000000000
            }
        }
    });
    assert.equal(status.rounds, 2);
    assert.equal(status.steps, 3);
    assert.equal(status.usage.total, 74708662);
    assert.equal(status.usage.uncached, 3337323);
    assert.equal(status.usage.cached, 70630976);
    assert.equal(status.usage.cacheHitText, '95%');
    assert.equal(formatInt(status.usage.total), '74,708,662');
    assert.equal(formatCompactTokens(status.usage.total), '74.7M');
    assert.equal(formatCompactTokens(245000), '245K');
    assert.equal(formatCompactTokens(1800), '1.8K');
    assert.equal(formatCompactTokens(8900), '8.9K');
    assert.equal(formatTokenLimit(1048576), '1M');
    assert.equal(formatTokenLimit(128000), '128K');
    assert.equal(formatDuration(status.modelMs), '391分1秒');
    assert.equal(formatDuration(status.toolMs), '52分49秒');
    assert.equal(formatLatency(status.ttftMs), '8.2秒');
    assert.equal(formatTps(status.tps), '34 tok/s');
    assert.equal(status.context.percentText, '23%');
    assert.equal(status.context.system, 1800);
    assert.equal(status.context.tools, 8900);
    assert.equal(status.context.messages, 194000);

    // 缓存读取超过输入时按输入封顶，不出现负数未缓存
    const clamped = buildSessionStatus({
        messages: [],
        usage: {inputTokens: 100, outputTokens: 50, cachedTokens: 200}
    });
    assert.equal(clamped.usage.cached, 100);
    assert.equal(clamped.usage.uncached, 0);
    assert.equal(clamped.usage.cacheHitText, '100%');
    assert.equal(clamped.usage.total, 150);
});

test('R44 底部状态栏数据：旧会话缺 stats 时安全回退', () => {
    const empty = buildSessionStatus({});
    assert.equal(empty.rounds, 0);
    assert.equal(empty.steps, 0);
    assert.equal(formatTps(empty.tps), '— tok/s');
    assert.equal(formatDuration(empty.modelMs), '—');
    assert.equal(formatLatency(empty.ttftMs), '—');
    assert.equal(empty.context, null);

    const fallback = buildSessionStatus({
        messages: [
            {role: 'user', content: '请帮我检查项目文件内容'},
            {role: 'assistant', content: '好的，我先读取项目结构'}
        ],
        usage: {inputTokens: 0, outputTokens: 0, cachedTokens: 0},
        modelInfo: {contextWindow: 128000},
        stats: null
    });
    assert.equal(fallback.rounds, 1);
    assert.equal(fallback.steps, 1);
    assert.equal(fallback.tps, null);
    assert.equal(formatTps(fallback.tps), '— tok/s');
    assert.ok(fallback.context);
    assert.equal(fallback.context.system, null);
    assert.equal(fallback.context.tools, null);
    assert.ok(fallback.context.messages > 0);
    assert.ok(fallback.context.percent > 0);
});

function createMemoryStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(key, String(value));
        },
        removeItem(key) {
            map.delete(key);
        },
        dump() {
            return Object.fromEntries(map.entries());
        }
    };
}

test('R45 插件设置：默认值、范围归一化与持久化合并', () => {
    assert.equal(DEFAULT_PLUGIN_SETTINGS.loopMaxSteps, 64);
    assert.equal(DEFAULT_PLUGIN_SETTINGS.toolRepeatLimit, 2);
    assert.equal(DEFAULT_PLUGIN_SETTINGS.autoNameSessions, true);

    assert.equal(normalizeLoopMaxSteps(undefined), 64);
    assert.equal(normalizeLoopMaxSteps(''), 64);
    assert.equal(normalizeLoopMaxSteps('abc'), 64);
    assert.equal(normalizeLoopMaxSteps(0), 1);
    assert.equal(normalizeLoopMaxSteps(999), 256);
    assert.equal(normalizeLoopMaxSteps(42.9), 42);

    assert.equal(normalizeToolRepeatLimit(undefined), 2);
    assert.equal(normalizeToolRepeatLimit(0), 1);
    assert.equal(normalizeToolRepeatLimit(99), 10);
    assert.equal(normalizeToolRepeatLimit(3.8), 3);

    const normalized = normalizePluginSettings({loopMaxSteps: 128, toolRepeatLimit: 3, autoNameSessions: false});
    assert.deepEqual(normalized, {loopMaxSteps: 128, toolRepeatLimit: 3, autoNameSessions: false});
    assert.deepEqual(normalizePluginSettings(null), {...DEFAULT_PLUGIN_SETTINGS});
    assert.deepEqual(normalizePluginSettings([]), {...DEFAULT_PLUGIN_SETTINGS});

    const storage = createMemoryStorage();
    assert.deepEqual(loadPluginSettings(storage), {...DEFAULT_PLUGIN_SETTINGS});
    const saved = savePluginSettings({loopMaxSteps: 96}, storage);
    assert.equal(saved.loopMaxSteps, 96);
    assert.equal(saved.toolRepeatLimit, 2);
    assert.equal(saved.autoNameSessions, true);
    assert.equal(JSON.parse(storage.dump()[PLUGIN_SETTINGS_KEY]).loopMaxSteps, 96);

    const merged = savePluginSettings({autoNameSessions: false, toolRepeatLimit: 5}, storage);
    assert.deepEqual(merged, {loopMaxSteps: 96, toolRepeatLimit: 5, autoNameSessions: false});
    assert.deepEqual(loadPluginSettings(storage), merged);

    const broken = createMemoryStorage({[PLUGIN_SETTINGS_KEY]: '{bad json'});
    assert.deepEqual(loadPluginSettings(broken), {...DEFAULT_PLUGIN_SETTINGS});
    // 无 storage 环境（纯 Node）安全回退，不抛错
    assert.deepEqual(loadPluginSettings(), {...DEFAULT_PLUGIN_SETTINGS});
});

test('R45 插件安装输入：识别 npm 包、GitHub 仓库与本地目录并拒绝无效值', () => {
    assert.equal(validatePluginInstallInput('').ok, false);
    assert.equal(validatePluginInstallInput('   ').reason, 'empty');
    assert.equal(validatePluginInstallInput('hello world').ok, false);
    assert.equal(validatePluginInstallInput('hello world').reason, 'invalid');
    assert.equal(validatePluginInstallInput('a'.repeat(501)).ok, false);

    const npm = validatePluginInstallInput('dsh-plugin-whale-pet');
    assert.equal(npm.ok, true);
    assert.equal(npm.kind, 'npm');
    assert.equal(validatePluginInstallInput('@scope/sky-plugin').kind, 'npm');
    assert.equal(validatePluginInstallInput('  dsh-plugin-whale-pet  ').value, 'dsh-plugin-whale-pet');

    assert.equal(validatePluginInstallInput('https://github.com/owner/repo').kind, 'github');
    assert.equal(validatePluginInstallInput('https://github.com/owner/repo.git').kind, 'github');
    assert.equal(validatePluginInstallInput('git@github.com:owner/repo.git').kind, 'github');
    assert.equal(validatePluginInstallInput('github:owner/repo').kind, 'github');
    assert.equal(validatePluginInstallInput('owner/repo').kind, 'github');

    assert.equal(validatePluginInstallInput('E:\\plugins\\whale-pet').kind, 'local');
    assert.equal(validatePluginInstallInput('./plugins/whale-pet').kind, 'local');
    assert.equal(validatePluginInstallInput('/opt/plugins/whale-pet').kind, 'local');
    assert.equal(validatePluginInstallInput('~/plugins/whale-pet').kind, 'local');
});

test('R45 已安装插件清单：规范化、去重与真实启停持久化', () => {
    assert.deepEqual(normalizeInstalledPlugins(null), []);
    const list = normalizeInstalledPlugins([
        {name: 'whale-pet', title: '小鲸鱼桌宠', description: '在界面角落显示一只桌宠', version: '1.2.0', source: 'npm', enabled: true},
        {name: 'whale-pet', title: '重复项应被忽略'},
        'dsh-plugin-extra',
        {title: '缺少 name 应跳过'},
        null
    ]);
    assert.equal(list.length, 2);
    assert.equal(list[0].name, 'whale-pet');
    assert.equal(list[0].title, '小鲸鱼桌宠');
    assert.equal(list[0].enabled, true);
    assert.equal(list[1].name, 'dsh-plugin-extra');
    assert.equal(list[1].enabled, true);

    const storage = createMemoryStorage();
    assert.deepEqual(loadInstalledPlugins(storage), []);
    saveInstalledPlugins(list, storage);
    assert.equal(JSON.parse(storage.dump()[INSTALLED_PLUGINS_KEY]).length, 2);

    const disabled = setInstalledPluginEnabled('whale-pet', false, storage);
    assert.equal(disabled.find(item => item.name === 'whale-pet').enabled, false);
    assert.equal(disabled.find(item => item.name === 'dsh-plugin-extra').enabled, true);
    assert.equal(loadInstalledPlugins(storage).find(item => item.name === 'whale-pet').enabled, false);

    const broken = createMemoryStorage({[INSTALLED_PLUGINS_KEY]: 'not-json'});
    assert.deepEqual(loadInstalledPlugins(broken), []);
    assert.deepEqual(loadInstalledPlugins(), []);
});

test('R46 已安装插件清单：工具摘要、错误、警告与 npm@version 校验', () => {
    assert.equal(validatePluginInstallInput('dsh-3d-whale-pet@0.7.27').kind, 'npm');
    assert.equal(validatePluginInstallInput('@scope/pkg@1.2.3').kind, 'npm');
    assert.equal(validatePluginInstallInput('dsh-plugin@bad version!').ok, false);
    assert.equal(validatePluginInstallInput('@scope/pkg@').ok, false);

    const list = normalizeInstalledPlugins([{
        name: 'dsh-echo',
        title: '回声',
        version: '1.0.0',
        sourceKind: 'npm',
        installedAt: 1700000000000,
        enabled: false,
        error: '  初始化失败  ',
        warnings: [' 跳过依赖 ', '', null, 123],
        skills: [{name: ' echo ', description: ' 说明 '}],
        tools: [
            {name: 'echo', slug: 'echo_abc123', description: '原样返回', inputSchema: {type: 'object', properties: {q: {type: 'string'}}}},
            {name: 'echo', slug: 'dup', description: '重复应丢弃'},
            {name: 'noSlug', slug: ''},
            'bad'
        ]
    }, {name: 'legacy', tools: 'oops'}]);
    assert.equal(list.length, 2);
    assert.equal(list[0].enabled, false);
    assert.equal(list[0].error, '初始化失败');
    assert.deepEqual(list[0].warnings, ['跳过依赖', '123']);
    assert.deepEqual(list[0].skills, [{name: 'echo', description: '说明'}]);
    assert.equal(list[0].sourceKind, 'npm');
    assert.equal(list[0].installedAt, 1700000000000);
    assert.equal(list[0].tools.length, 1);
    assert.equal(list[0].tools[0].slug, 'echo_abc123');
    assert.deepEqual(list[0].tools[0].inputSchema.properties.q, {type: 'string'});
    assert.deepEqual(list[1].tools, []);
    assert.equal(list[1].enabled, true);
});

test('R46 插件宿主桥：无桌面宿主时明确报错且不伪造安装成功', async () => {
    const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const previousWindow = globalThis.window;
    try {
        delete globalThis.window;
        assert.equal(isPluginHostAvailable(), false);
        const listed = await listHostPlugins();
        assert.equal(listed.ok, true);
        assert.equal(listed.hostAvailable, false);

        const installed = await installHostPlugin({input: 'dsh-echo'});
        assert.equal(installed.ok, false);
        assert.equal(installed.error.code, 'E_PLUGIN_HOST_UNAVAILABLE');
        assert.match(installed.error.message, /桌面版/);

        const toggled = await setHostPluginEnabled('dsh-echo', true);
        assert.equal(toggled.ok, false);
        assert.equal(toggled.error.code, 'E_PLUGIN_HOST_UNAVAILABLE');
        const removed = await removeHostPlugin('dsh-echo');
        assert.equal(removed.ok, false);
        assert.equal(removed.error.code, 'E_PLUGIN_HOST_UNAVAILABLE');

        const fakeKernel = {registry: {register() {}, unregister() {}}};
        const synced = await syncPluginCapabilities(fakeKernel);
        assert.equal(synced.ok, true);
        assert.equal(synced.hostAvailable, false);
        assert.equal(synced.tools, 0);
    } finally {
        if (hadWindow) globalThis.window = previousWindow;
        else delete globalThis.window;
    }
});

test('R46 插件宿主桥：工具同步注册 / 停用移除 / 安装启停移除调用宿主通道', async () => {
    const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const previousWindow = globalThis.window;
    const calls = [];
    const enabledPlugins = [{
        name: 'dsh-echo',
        title: '回声插件',
        enabled: true,
        tools: [{
            name: 'echo',
            slug: 'echo_abc123',
            description: '原样返回',
            inputSchema: {type: 'object', properties: {q: {type: 'string'}}, required: ['q']}
        }]
    }, {
        name: 'dsh-off',
        title: '已停用',
        enabled: false,
        tools: [{name: 'hidden', slug: 'hidden_def456', description: '不应注册', inputSchema: {type: 'object', properties: {}}}]
    }];
    let hostPlugins = enabledPlugins;
    const fakeHost = {
        async invoke(channel, payload) {
            calls.push({channel, payload});
            if (channel === 'plugin:list') return {ok: true, plugins: hostPlugins, desktop: true};
            if (channel === 'plugin:invoke') {
                return {ok: true, value: {echo: payload.args && payload.args.q}, text: 'echo-ok', content: []};
            }
            if (channel === 'plugin:install') {
                return {ok: true, plugin: hostPlugins[0], plugins: hostPlugins};
            }
            if (channel === 'plugin:set-enabled') return {ok: true, plugin: {...hostPlugins[0], enabled: !!payload.enabled}, plugins: hostPlugins};
            if (channel === 'plugin:remove') return {ok: true, plugins: []};
            return {ok: false, error: {code: 'E_UNKNOWN', message: channel}};
        }
    };
    const registryMap = new Map();
    const fakeKernel = {
        registry: {
            register(descriptor) { registryMap.set(descriptor.id, descriptor); },
            unregister(id) { registryMap.delete(id); }
        }
    };
    try {
        globalThis.window = {skyAgentHost: fakeHost, __SKY_AGENT_V3__: fakeKernel};
        assert.equal(isPluginHostAvailable(), true);

        const synced = await syncPluginCapabilities(fakeKernel);
        assert.equal(synced.ok, true);
        assert.equal(synced.tools, 1);
        assert.deepEqual(synced.registered, ['plugin.echo_abc123']);
        assert.deepEqual(Array.from(registryMap.keys()), ['plugin.echo_abc123']);
        assert.equal(registryMap.has('plugin.hidden_def456'), false);
        const descriptor = registryMap.get('plugin.echo_abc123');
        assert.equal(descriptor.domain, 'plugin');
        assert.equal(descriptor.risk, 'read');
        assert.deepEqual(descriptor.inputSchema.required, ['q']);
        assert.match(descriptor.description, /回声插件/);
        const result = await descriptor.handler({q: '你好'}, {sessionId: 's1', toolCallId: 't1'});
        assert.equal(result.ok, true);
        assert.deepEqual(result.data.value, {echo: '你好'});
        const invokeCall = calls.find(call => call.channel === 'plugin:invoke');
        assert.equal(invokeCall.payload.name, 'dsh-echo');
        assert.equal(invokeCall.payload.tool, 'echo');
        assert.equal(invokeCall.payload.args.q, '你好');

        // 安装：调用 plugin:install 且不传自定义 registry（默认镜像），随后同步工具
        calls.length = 0;
        const installed = await installHostPlugin({input: 'dsh-echo', registry: undefined});
        assert.equal(installed.ok, true);
        assert.equal(installed.plugin.name, 'dsh-echo');
        const installCall = calls.find(call => call.channel === 'plugin:install');
        assert.equal(installCall.payload.input, 'dsh-echo');
        assert.equal(installCall.payload.registry, undefined);
        assert.ok(calls.some(call => call.channel === 'plugin:list'));
        assert.equal(registryMap.has('plugin.echo_abc123'), true);

        // 启停与移除透传字段
        calls.length = 0;
        const toggled = await setHostPluginEnabled('dsh-echo', false);
        assert.equal(toggled.ok, true);
        assert.deepEqual(calls.find(call => call.channel === 'plugin:set-enabled').payload, {name: 'dsh-echo', enabled: false});
        calls.length = 0;
        const removed = await removeHostPlugin('dsh-echo');
        assert.equal(removed.ok, true);
        assert.deepEqual(calls.find(call => call.channel === 'plugin:remove').payload, {name: 'dsh-echo'});

        // 宿主返回工具列表为空（全部停用）时，旧能力应被注销
        hostPlugins = [{...enabledPlugins[0], enabled: false}, enabledPlugins[1]];
        const syncedOff = await syncPluginCapabilities(fakeKernel);
        assert.equal(syncedOff.ok, true);
        assert.equal(syncedOff.tools, 0);
        assert.equal(registryMap.size, 0);
    } finally {
        if (hadWindow) globalThis.window = previousWindow;
        else delete globalThis.window;
    }
});
