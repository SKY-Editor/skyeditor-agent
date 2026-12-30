import test from 'node:test';
import assert from 'node:assert/strict';

import {createKernel} from '../../src/v3/core/kernel.js';
import {createStubHost} from '../../src/v3/host/hostContract.js';
import {createAgentStack} from '../../src/v3/runtime/createAgentStack.js';
import {stringToStream} from '../../src/v3/model/sse.js';

const sseResponse = text => new Response(stringToStream(text), {
    status: 200,
    headers: {'content-type': 'text/event-stream'}
});

const toolCallSSE = (name, args = '{}', id = 'call_1') => [
    `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"${id}","function":{"name":"${name}","arguments":"${args}"}}]}}]}\n\n`,
    'data: [DONE]\n\n'
].join('');

const textSSE = (text, usage = {prompt_tokens: 10, completion_tokens: 3}) => [
    `data: {"choices":[{"delta":{"content":"${text}"}}]}\n\n`,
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

const makeStack = fetchImpl => {
    const kernel = createKernel({host: createStubHost()});
    const stack = createAgentStack({
        kernel,
        providers: [provider],
        routing: {default: 'test/m'},
        fetchImpl
    });
    return {kernel, stack};
};

test('工具循环：模型调用能力 → 回填 tool 消息 → 继续生成', async () => {
    const requests = [];
    let callIndex = 0;
    const {kernel, stack} = makeStack(async (url, options) => {
        requests.push(JSON.parse(options.body));
        callIndex += 1;
        if (callIndex === 1) return sseResponse(toolCallSSE('project__getOverview', '{}', 'call_1'));
        return sseResponse(textSSE('项目已读取'));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's1', text: '看看项目'})) {
        chunks.push(chunk);
    }

    const toolStart = chunks.find(chunk => chunk.type === 'tool-start');
    const toolResult = chunks.find(chunk => chunk.type === 'tool-result');
    assert.equal(toolStart.capability, 'project.getOverview');
    assert.equal(toolResult.toolCall.ok, true);
    assert.equal(toolResult.result.ok, true);
    assert.equal(toolResult.result.data.available, false);

    const done = chunks.filter(chunk => chunk.type === 'done').pop();
    assert.equal(done.steps, 2);
    assert.equal(done.limitReached, false);

    // 第二次请求必须带上 assistant.tool_calls 与 role=tool 的结果
    const second = requests[1];
    const assistantWithTools = second.messages.find(message =>
        message.role === 'assistant' && Array.isArray(message.tool_calls)
    );
    const toolMessage = second.messages.find(message => message.role === 'tool');
    assert.ok(assistantWithTools);
    assert.equal(assistantWithTools.tool_calls[0].function.name, 'project__getOverview');
    assert.equal(toolMessage.tool_call_id, 'call_1');
    assert.ok(toolMessage.content.includes('"ok":true'));

    const session = kernel.getSession('s1');
    assert.equal(session.messages.filter(message => message.role === 'tool').length, 1);
    assert.equal(session.messages[session.messages.length - 1].content, '项目已读取');
    assert.equal(session.turns[0].status, 'completed');
    assert.equal(session.turns[0].toolCalls[0].capability, 'project.getOverview');
});

test('工具循环：同一调用超过 2 次被阻止，不重复执行', async () => {
    let callIndex = 0;
    const {stack} = makeStack(async () => {
        callIndex += 1;
        if (callIndex <= 3) return sseResponse(toolCallSSE('project__getOverview', '{}', `call_${callIndex}`));
        return sseResponse(textSSE('结束'));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's2', text: '反复调用'})) {
        chunks.push(chunk);
    }

    const results = chunks.filter(chunk => chunk.type === 'tool-result');
    assert.equal(results.length, 3);
    assert.equal(results[0].toolCall.ok, true);
    assert.equal(results[1].toolCall.ok, true);
    assert.equal(results[2].toolCall.ok, false);
    assert.equal(results[2].toolCall.error.code, 'E_TOOL_REPEAT');
});

test('R45 工具循环：maxToolRepeat 配置生效（1 次即拦截 / 3 次允许到第 3 次）', async () => {
    let callIndex = 0;
    const {stack} = makeStack(async () => {
        callIndex += 1;
        if (callIndex <= 3) return sseResponse(toolCallSSE('project__getOverview', '{}', `r45_${callIndex}`));
        return sseResponse(textSSE('结束'));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-r45-repeat-1', text: '配置重复上限', maxToolRepeat: 1})) {
        chunks.push(chunk);
    }
    const results = chunks.filter(chunk => chunk.type === 'tool-result');
    assert.equal(results.length, 3);
    assert.equal(results[0].toolCall.ok, true);
    assert.equal(results[1].toolCall.ok, false);
    assert.equal(results[1].toolCall.error.code, 'E_TOOL_REPEAT');
    assert.ok(results[1].toolCall.error.message.includes('连续执行 1 次'));
    assert.equal(results[2].toolCall.ok, false);

    let secondIndex = 0;
    const {stack: stack3} = makeStack(async () => {
        secondIndex += 1;
        if (secondIndex <= 4) return sseResponse(toolCallSSE('project__getOverview', '{}', `r45b_${secondIndex}`));
        return sseResponse(textSSE('结束'));
    });
    const chunks3 = [];
    for await (const chunk of stack3.runtime.chat({sessionId: 's-r45-repeat-3', text: '配置重复上限', maxToolRepeat: 3})) {
        chunks3.push(chunk);
    }
    const results3 = chunks3.filter(chunk => chunk.type === 'tool-result');
    assert.equal(results3.length, 4);
    assert.equal(results3[0].toolCall.ok, true);
    assert.equal(results3[1].toolCall.ok, true);
    assert.equal(results3[2].toolCall.ok, true);
    assert.equal(results3[3].toolCall.ok, false);
    assert.equal(results3[3].toolCall.error.code, 'E_TOOL_REPEAT');
});

test('R44 运行时统计：done.stats 与会话 stats 记录上下文构成与基础耗时字段', async () => {
    const {kernel, stack} = makeStack(async () => sseResponse(textSSE('完成', {
        prompt_tokens: 100,
        completion_tokens: 20
    })));

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-stats', text: '统计一下'})) {
        chunks.push(chunk);
    }

    const done = chunks.filter(chunk => chunk.type === 'done').pop();
    assert.ok(done.stats);
    assert.equal(done.stats.context.used, 100);
    assert.equal(done.stats.context.window, 128000);
    assert.equal(
        done.stats.context.system + done.stats.context.tools + done.stats.context.messages,
        100
    );
    assert.ok(done.stats.modelMs >= 0);
    assert.ok(done.stats.ttftMsTotal >= 0);
    assert.ok(done.stats.ttftCount >= 1);
    const session = kernel.getSession('s-stats');
    assert.deepEqual(session.stats, done.stats);
});

test('工具循环：达到步数上限停止并给出 notice', async () => {
    const {stack} = makeStack(async () => sseResponse(toolCallSSE('runtime__getFps', '{}')));

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's3', text: '一直调用', maxSteps: 2})) {
        chunks.push(chunk);
    }

    const notice = chunks.find(chunk => chunk.type === 'notice');
    assert.equal(notice.code, 'E_TOOL_LOOP_LIMIT');
    assert.ok(notice.message.includes('已保留'));

    const done = chunks.filter(chunk => chunk.type === 'done').pop();
    assert.equal(done.limitReached, true);
    assert.equal(done.steps, 2);
});

test('工具循环：默认上限为 64，超过 8 步的长工作流不会被提前终止', async () => {
    let callIndex = 0;
    const plan = [
        'project__getOverview', 'runtime__getFps',
        'project__getOverview', 'runtime__getFps',
        'project__getOverview', 'runtime__getFps',
        'project__getOverview', 'runtime__getFps',
        'project__getOverview', 'runtime__getFps',
        'project__getOverview', 'runtime__getFps'
    ];
    const {stack} = makeStack(async () => {
        callIndex += 1;
        if (callIndex <= plan.length) return sseResponse(toolCallSSE(plan[callIndex - 1], '{}', `call_${callIndex}`));
        return sseResponse(textSSE('长工作流完成'));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-long', text: '执行长工作流'})) {
        chunks.push(chunk);
    }

    const steps = chunks.filter(chunk => chunk.type === 'step-start').map(chunk => chunk.step);
    assert.deepEqual(steps, Array.from({length: 13}, (_, i) => i + 1));
    const results = chunks.filter(chunk => chunk.type === 'tool-result');
    assert.equal(results.length, 12);
    assert.ok(results.every(item => item.toolCall.ok));
    const notice = chunks.find(chunk => chunk.type === 'notice');
    assert.equal(notice, undefined);
    const done = chunks.filter(chunk => chunk.type === 'done').pop();
    assert.equal(done.limitReached, false);
    assert.equal(done.steps, 13);
});

test('工具循环：重复保护按连续调用计算，穿插其它工具后可再次读取', async () => {
    const plan = [
        'project__getOverview', 'runtime__getFps',
        'project__getOverview', 'runtime__getFps',
        'project__getOverview'
    ];
    let callIndex = 0;
    const {stack} = makeStack(async () => {
        callIndex += 1;
        if (callIndex <= plan.length) return sseResponse(toolCallSSE(plan[callIndex - 1], '{}', `call_${callIndex}`));
        return sseResponse(textSSE('交替读取完成'));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-interleave', text: '读改写再读取'})) {
        chunks.push(chunk);
    }

    const results = chunks.filter(chunk => chunk.type === 'tool-result');
    assert.equal(results.length, 5);
    assert.ok(results.every(item => item.toolCall.ok), '同一只读工具穿插其它步骤后不应被误判为重复');
});

test('工具循环：达到上限的最后一步仍执行工具，历史以 tool 结果收尾不留悬空调用', async () => {
    const plan = ['project__getOverview', 'runtime__getFps'];
    let callIndex = 0;
    const {kernel, stack} = makeStack(async () => {
        const name = plan[callIndex % plan.length];
        callIndex += 1;
        return sseResponse(toolCallSSE(name, '{}', `call_${callIndex}`));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-limit-history', text: '跑到上限', maxSteps: 2})) {
        chunks.push(chunk);
    }

    assert.equal(chunks.filter(chunk => chunk.type === 'tool-result').length, 2);
    const session = kernel.getSession('s-limit-history');
    assert.equal(session.messages[session.messages.length - 1].role, 'tool');
    const assistantCalls = session.messages
        .filter(message => message.role === 'assistant' && Array.isArray(message.toolCalls) && message.toolCalls.length > 0);
    const toolMessages = session.messages.filter(message => message.role === 'tool');
    const answeredIds = new Set(toolMessages.map(message => message.toolCallId));
    for (const message of assistantCalls) {
        for (const call of message.toolCalls) {
            assert.ok(answeredIds.has(call.id), `悬空的工具调用没有结果：${call.id}`);
        }
    }
});

test('Token 预算：每次新的用户任务重置 task，旧版本累计超限后仍可继续对话', async () => {
    let calls = 0;
    const {stack} = makeStack(async () => {
        calls += 1;
        return sseResponse(textSSE('收到'));
    });

    // 模拟旧版本把 task 当作终身累计：已到 205491 / 200000，当前状态确实会被本地预算阻断
    stack.meter.record({model: 'm', inputTokens: 150000, outputTokens: 55491});
    assert.equal(stack.meter.getTaskUsage().totalTokens, 205491);
    const blocked = stack.meter.check({contextWindow: 32000, estimatedInput: 100, maxOutput: 100});
    assert.equal(blocked.ok, false);
    assert.equal(blocked.scope, 'task');

    // 新的用户任务开始：task 归零后正常请求，仅累计本次任务用量
    const firstChunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-budget', text: '第一条新任务'})) {
        firstChunks.push(chunk);
    }
    assert.equal(firstChunks.some(chunk => chunk.type === 'error'), false);
    assert.equal(calls, 1);
    assert.equal(stack.meter.getTaskUsage().totalTokens, 13);
    // 会话 / 今日累计保持连续，不会被一起清零
    assert.equal(stack.meter.getSessionUsage().totalTokens, 205504);
    assert.equal(stack.meter.getDayUsage().totalTokens, 205504);

    // 下一轮用户消息再次重置 task，但 session / day 继续累加
    stack.meter.record({model: 'm', inputTokens: 50000, outputTokens: 10000});
    assert.equal(stack.meter.getTaskUsage().totalTokens, 60013);
    const secondChunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-budget', text: '继续下一条任务'})) {
        secondChunks.push(chunk);
    }
    assert.equal(secondChunks.some(chunk => chunk.type === 'error'), false);
    assert.equal(calls, 2);
    assert.equal(stack.meter.getTaskUsage().totalTokens, 13);
    assert.equal(stack.meter.getSessionUsage().totalTokens, 265517);
    assert.equal(stack.meter.getDayUsage().totalTokens, 265517);
});

const eventSSE = events => `${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`;
const contentDelta = content => ({choices: [{delta: {content}}]});
const reasoningDelta = content => ({choices: [{delta: {reasoning_content: content}}]});
const toolCallDelta = (name, argsObj, id) => ({
    choices: [{
        delta: {
            tool_calls: [{
                index: 0,
                id,
                function: {name, arguments: JSON.stringify(argsObj || {})}
            }]
        }
    }]
});

test('R40：完整 skycard 即终态，截断尾随废话且不再继续请求/执行工具', async () => {
    let calls = 0;
    const {kernel, stack} = makeStack(async () => {
        calls += 1;
        return sseResponse(eventSSE([
            reasoningDelta('先找主题色'),
            contentDelta('看这个：\n```skycard\n{"cardId":"feature-card",'),
            contentDelta('"features":["settings.theme.accent"]}\n```\n我已找到功能，如果还有其他需要请告诉我。'),
            toolCallDelta('runtime__getFps', {}, 'late_call')
        ]));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-card-terminal', text: '改主题色'})) {
        chunks.push(chunk);
    }

    const textChunks = chunks.filter(chunk => chunk.type === 'text').map(chunk => chunk.delta).join('');
    assert.equal(calls, 1, '卡片闭合后不应再发下一次模型请求');
    assert.ok(textChunks.includes('看这个：'));
    assert.ok(textChunks.endsWith('```'), '流式输出应停在卡片闭合围栏');
    assert.equal(textChunks.includes('我已找到'), false);
    assert.equal(chunks.some(chunk => chunk.type === 'tool-start'), false, '卡片后的工具调用不应执行');
    const done = chunks.filter(chunk => chunk.type === 'done').pop();
    assert.equal(done.steps, 1);

    const session = kernel.getSession('s-card-terminal');
    const assistant = session.messages.filter(message => message.role === 'assistant').pop();
    assert.ok(assistant.content.includes('settings.theme.accent'));
    assert.equal(assistant.content.includes('我已找到'), false);
    assert.equal(assistant.content.includes('还有什么'), false);
    assert.equal(assistant.toolCalls, undefined);
    assert.ok(assistant.reasoning.includes('先找主题色'));
    assert.ok(assistant.thinkMs >= 1, '思考耗时应持久化供历史恢复展示');
});

test('R40：多步骤思考分别持久化 thinkMs，最终卡片保留前文说明且截断卡片后文本', async () => {
    let calls = 0;
    const {kernel, stack} = makeStack(async () => {
        calls += 1;
        if (calls === 1) {
            return sseResponse(eventSSE([
                reasoningDelta('先看看当前项目'),
                toolCallDelta('project__getOverview', {}, 'call_1')
            ]));
        }
        return sseResponse(eventSSE([
            reasoningDelta('再输出卡片'),
            contentDelta('已为你准备好：\n```skycard\n{"cardId":"feature-card","features":["settings.theme.accent"]}\n```\n搞定，还有其他需要吗？')
        ]));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-multi-think', text: '主题色设置'})) {
        chunks.push(chunk);
    }

    assert.equal(calls, 2);
    const session = kernel.getSession('s-multi-think');
    const assistants = session.messages.filter(message => message.role === 'assistant');
    assert.equal(assistants.length, 2);
    assert.ok(assistants[0].reasoning.includes('先看看当前项目'));
    assert.ok(assistants[0].thinkMs >= 1);
    assert.ok(assistants[1].reasoning.includes('再输出卡片'));
    assert.ok(assistants[1].thinkMs >= 1);
    assert.ok(assistants[1].content.startsWith('已为你准备好：'));
    assert.equal(assistants[1].content.includes('还有其他需要'), false);
    assert.ok(chunks.some(chunk => chunk.type === 'tool-start'));
});

test('R40：feature-card 经 ui.render 输出后同样视为终态，不再进入下一步思考', async () => {
    let calls = 0;
    const {stack} = makeStack(async () => {
        calls += 1;
        return sseResponse(eventSSE([
            toolCallDelta('ui__render', {
                type: 'feature-card',
                props: {cardId: 'feature-card', features: ['settings.theme.accent']}
            }, 'call_ui')
        ]));
    });

    const chunks = [];
    for await (const chunk of stack.runtime.chat({sessionId: 's-ui-card-terminal', text: '主题色'})) {
        chunks.push(chunk);
    }

    assert.equal(calls, 1);
    assert.equal(chunks.filter(chunk => chunk.type === 'ui' && chunk.ui.type === 'feature-card').length, 1);
    const done = chunks.filter(chunk => chunk.type === 'done').pop();
    assert.equal(done.steps, 1);
});
