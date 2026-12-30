import test from 'node:test';
import assert from 'node:assert/strict';

import {createKernel} from '../../src/v3/core/kernel.js';
import {createEditorHost} from '../../src/v3/host/editorHost.js';
import {createAgentStack} from '../../src/v3/runtime/createAgentStack.js';
import {stringToStream} from '../../src/v3/model/sse.js';

const sseResponse = text => new Response(stringToStream(text), {
    status: 200,
    headers: {'content-type': 'text/event-stream'}
});

const toolCallSSE = (name, args = '{}', id = 'call_1') => {
    const payload = {
        choices: [{
            delta: {
                tool_calls: [{
                    index: 0,
                    id,
                    function: {name, arguments: typeof args === 'string' ? args : JSON.stringify(args)}
                }]
            }
        }]
    };
    return `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`;
};

const textSSE = (text, usage = {prompt_tokens: 10, completion_tokens: 3}) => [
    `data: {"choices":[{"delta":{"content":"${text}"}}]}\n\n`,
    `data: {"choices":[],"usage":${JSON.stringify(usage)}}\n\n`,
    'data: [DONE]\n\n'
].join('');

const makeBlocks = () => ({
    b1: {
        id: 'b1',
        opcode: 'event_whenflagclicked',
        next: 'b2',
        parent: null,
        topLevel: true,
        shadow: false,
        x: 20,
        y: 30,
        inputs: {},
        fields: {}
    },
    b2: {
        id: 'b2',
        opcode: 'motion_movesteps',
        next: null,
        parent: 'b1',
        topLevel: false,
        shadow: false,
        inputs: {STEPS: {name: 'STEPS', block: null, shadow: 'b2s'}},
        fields: {}
    },
    b2s: {
        id: 'b2s',
        opcode: 'math_number',
        next: null,
        parent: 'b2',
        topLevel: false,
        shadow: true,
        inputs: {},
        fields: {NUM: {name: 'NUM', value: '10'}}
    }
});

const makeVm = () => {
    const spriteBlocks = makeBlocks();
    const stageBlocks = {};
    const target = {
        id: 'sprite-1',
        isStage: false,
        isOriginal: true,
        name: '角色1',
        variables: {v1: {id: 'v1', name: '我的变量', type: ''}},
        getName() {
            return this.name;
        },
        blocks: {
            _blocks: spriteBlocks,
            _scripts: ['b1'],
            resetCache() {
                this.cacheResets = (this.cacheResets || 0) + 1;
            }
        }
    };
    const stage = {
        id: 'stage-1',
        isStage: true,
        isOriginal: true,
        name: '舞台',
        variables: {
            v1: {id: 'v1', name: '我的变量', type: ''},
            bcast: {id: 'bcast', name: '消息1', type: 'broadcast_msg'}
        },
        getName() {
            return this.name;
        },
        blocks: {
            _blocks: stageBlocks,
            _scripts: [],
            resetCache() {}
        }
    };
    const runtime = {
        targets: [target, stage],
        frameLoop: {framerate: 60},
        requestBlocksUpdate() {
            this.updated = (this.updated || 0) + 1;
        },
        emitProjectChanged() {
            this.changed = (this.changed || 0) + 1;
        },
        on() {},
        removeListener() {}
    };
    return {
        runtime,
        vm: {runtime},
        target,
        stage
    };
};

const setup = () => {
    const fake = makeVm();
    const host = createEditorHost({
        vm: fake.vm,
        getProjectTitle: () => '测试项目',
        getWorkspaceTree: () => ({id: '/', name: '工作区', kind: 'folder', children: []})
    });
    const kernel = createKernel({host});
    return {fake, host, kernel};
};

test('source.listTargets：返回舞台与角色的脚本概况', async () => {
    const {kernel} = setup();
    const result = await kernel.invoke('source.listTargets', {});
    assert.equal(result.ok, true);
    assert.equal(result.data.targets.length, 2);
    const sprite = result.data.targets.find(item => item.id === 'sprite-1');
    const stage = result.data.targets.find(item => item.id === 'stage-1');
    assert.equal(sprite.blockCount, 3);
    assert.equal(sprite.scriptCount, 1);
    assert.equal(stage.blockCount, 0);
});

test('source.readTarget：返回 blocks、可读文本与 revision', async () => {
    const {kernel} = setup();
    const result = await kernel.invoke('source.readTarget', {targetId: 'sprite-1'});
    assert.equal(result.ok, true);
    assert.equal(result.data.targetId, 'sprite-1');
    assert.equal(result.data.blockCount, 3);
    assert.equal(result.data.scriptCount, 1);
    assert.equal(result.revision, 0);
    assert.ok(result.data.text.includes('event_whenflagclicked'));
    assert.ok(result.data.text.includes('motion_movesteps STEPS=10'));

    const missing = await kernel.invoke('source.readTarget', {targetId: 'nope'});
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, 'E_TARGET_NOT_FOUND');
});

test('source.writeTarget：缺 baseRev / baseRev 过期都返回 E_CONFLICT', async () => {
    const {kernel, fake} = setup();
    const blocks = fake.target.blocks._blocks;

    const noBase = await kernel.invoke('source.writeTarget', {targetId: 'sprite-1', blocks});
    assert.equal(noBase.ok, false);
    assert.equal(noBase.error.code, 'E_CONFLICT');

    const stale = await kernel.invoke('source.writeTarget', {targetId: 'sprite-1', blocks}, {baseRev: 99});
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, 'E_CONFLICT');
    assert.equal(fake.target.blocks._blocks.b1.opcode, 'event_whenflagclicked');
});

test('source.writeTarget：写入成功、revision 递增、Blockly 刷新事件触发', async () => {
    const {kernel, fake} = setup();
    const original = JSON.parse(JSON.stringify(fake.target.blocks._blocks));
    original.b2.fields = {};
    original.b3 = {
        id: 'b3',
        opcode: 'looks_say',
        next: null,
        parent: 'b2',
        topLevel: false,
        shadow: false,
        inputs: {MESSAGE: {name: 'MESSAGE', block: null, shadow: 'b3s'}},
        fields: {}
    };
    original.b3s = {
        id: 'b3s',
        opcode: 'text',
        next: null,
        parent: 'b3',
        topLevel: false,
        shadow: true,
        inputs: {},
        fields: {TEXT: {name: 'TEXT', value: '你好'}}
    };
    original.b2.next = 'b3';

    const result = await kernel.invoke(
        'source.writeTarget',
        {targetId: 'sprite-1', blocks: original},
        {baseRev: 0}
    );
    assert.equal(result.ok, true);
    assert.equal(result.revision, 1);
    assert.equal(result.data.blockCount, 5);

    assert.equal(fake.target.blocks._blocks.b3.opcode, 'looks_say');
    assert.deepEqual(fake.target.blocks._scripts, ['b1']);
    assert.equal(fake.runtime.updated, 1);
    assert.equal(fake.runtime.changed, 1);
    assert.ok(fake.target.blocks.cacheResets >= 1);

    const after = await kernel.invoke('source.readTarget', {targetId: 'sprite-1'});
    assert.equal(after.revision, 1);
    assert.ok(after.data.text.includes('looks_say'));
});

test('source.writeTarget：引用破损时拒绝写入且不改动项目', async () => {
    const {kernel, fake} = setup();
    const broken = JSON.parse(JSON.stringify(fake.target.blocks._blocks));
    broken.b2.next = 'ghost-block';

    const result = await kernel.invoke(
        'source.writeTarget',
        {targetId: 'sprite-1', blocks: broken},
        {baseRev: 0}
    );
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'E_SOURCE_INVALID');
    assert.ok(result.error.details.errors.some(item => item.includes('ghost-block')));
    assert.equal(fake.target.blocks._blocks.b2.next, null);
    assert.equal(fake.runtime.updated, undefined);
});

test('source.undo：恢复上一次写入前的 blocks', async () => {
    const {kernel, fake} = setup();
    const original = JSON.parse(JSON.stringify(fake.target.blocks._blocks));
    original.b3 = {
        id: 'b3',
        opcode: 'looks_say',
        next: null,
        parent: 'b2',
        topLevel: false,
        shadow: false,
        inputs: {},
        fields: {}
    };
    original.b2.next = 'b3';

    const written = await kernel.invoke(
        'source.writeTarget',
        {targetId: 'sprite-1', blocks: original},
        {baseRev: 0}
    );
    assert.equal(written.ok, true);
    assert.equal(fake.target.blocks._blocks.b3 !== undefined, true);

    const undone = await kernel.invoke('source.undo', {targetId: 'sprite-1'}, {baseRev: 1});
    assert.equal(undone.ok, true);
    assert.equal(undone.revision, 2);
    assert.equal(fake.target.blocks._blocks.b3, undefined);
    assert.equal(fake.target.blocks._blocks.b2.next, null);
});

test('source.undo：没有快照时返回 E_NO_UNDO_SNAPSHOT', async () => {
    const {kernel} = setup();
    const result = await kernel.invoke('source.undo', {targetId: 'sprite-1'}, {baseRev: 0});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'E_NO_UNDO_SNAPSHOT');
});

test('工具循环：读脚本后写回，运行时自动注入 baseRev', async () => {
    const {kernel, fake} = setup();
    const requests = [];
    let callIndex = 0;
    const stack = createAgentStack({
        kernel,
        providers: [{
            id: 'test',
            type: 'openai-compatible',
            label: '测试',
            baseUrl: 'https://example.com/v1',
            apiKeyRef: 'key',
            models: [{id: 'm', contextWindow: 32000, maxOutput: 4096}]
        }],
        routing: {default: 'test/m'},
        fetchImpl: async (url, options) => {
            const body = JSON.parse(options.body);
            requests.push(body);
            callIndex += 1;
            if (callIndex === 1) {
                return sseResponse(toolCallSSE('source__readTarget', '{"targetId":"sprite-1"}', 'c1'));
            }
            if (callIndex === 2) {
                return sseResponse(toolCallSSE(
                    'source__writeTarget',
                    JSON.stringify({targetId: 'sprite-1', blocks: nextBlocks}),
                    'c2'
                ));
            }
            return sseResponse(textSSE('脚本已更新'));
        }
    });

    const nextBlocks = JSON.parse(JSON.stringify(fake.target.blocks._blocks));
    nextBlocks.b3 = {
        id: 'b3',
        opcode: 'looks_say',
        next: null,
        parent: 'b2',
        topLevel: false,
        shadow: false,
        inputs: {},
        fields: {}
    };
    nextBlocks.b2.next = 'b3';

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's1', text: '给角色加一个说话积木'})) {
        chunks.push(chunk);
    }

    const write = chunks.find(chunk => chunk.type === 'tool-result' && chunk.toolCall.name === 'source__writeTarget');
    assert.ok(write, '应当执行到 writeTarget');
    assert.equal(write.toolCall.ok, true);
    assert.equal(fake.target.blocks._blocks.b3.opcode, 'looks_say');
    // 写后 revision 由 0 → 1，且不需要模型自己传 baseRev
    assert.equal(write.toolCall.revision, 1);

    const done = chunks.filter(chunk => chunk.type === 'done').pop();
    assert.equal(done.limitReached, false);
});

test('工具循环：项目在本轮被外部改动时 writeTarget 返回 E_CONFLICT', async () => {
    const {kernel, fake, host} = setup();
    const stack = createAgentStack({
        kernel,
        providers: [{
            id: 'test',
            type: 'openai-compatible',
            label: '测试',
            baseUrl: 'https://example.com/v1',
            apiKeyRef: 'key',
            models: [{id: 'm', contextWindow: 32000, maxOutput: 4096}]
        }],
        routing: {default: 'test/m'},
        fetchImpl: async (url, options) => {
            callIndex += 1;
            if (callIndex === 1) {
                return sseResponse(toolCallSSE('source__readTarget', '{"targetId":"sprite-1"}', 'c1'));
            }
            if (callIndex === 2) {
                // 模拟用户同时在编辑器里改了脚本：revision 被外部推进
                kernel.revisionTracker.bump('external');
                return sseResponse(toolCallSSE(
                    'source__writeTarget',
                    JSON.stringify({targetId: 'sprite-1', blocks: fake.target.blocks._blocks}),
                    'c2'
                ));
            }
            return sseResponse(textSSE('检测到冲突'));
        }
    });
    let callIndex = 0;

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's2', text: '改脚本'})) {
        chunks.push(chunk);
    }
    const write = chunks.find(chunk => chunk.type === 'tool-result' && chunk.toolCall.name === 'source__writeTarget');
    assert.ok(write);
    assert.equal(write.toolCall.ok, false);
    assert.equal(write.result.error.code, 'E_CONFLICT');
    assert.equal(fake.runtime.updated, undefined, '冲突时不应写入 vm');
    assert.ok(host);
});
