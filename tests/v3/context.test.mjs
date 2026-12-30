import test from 'node:test';
import assert from 'node:assert/strict';

import {
    estimateTextTokens,
    estimateMessagesTokens
} from '../../src/v3/context/tokenEstimator.js';
import {createTokenBudget} from '../../src/v3/context/tokenBudget.js';
import {ContextManager} from '../../src/v3/context/contextManager.js';
import {createDefaultContextProviders} from '../../src/v3/context/providers/index.js';
import {
    summarizeMessages,
    extractAnchors,
    shouldCompact,
    splitForCompaction
} from '../../src/v3/context/compaction.js';
import {buildSystemPrompt} from '../../src/v3/context/systemPrompt.js';

const makeKernel = () => ({
    getRevision: () => 7,
    listTools: () => [
        {name: 'project__getOverview', description: '读取项目概览'},
        {name: 'runtime__getFps', description: '读取帧率'}
    ],
    invoke: async (capability) => {
        if (capability === 'project.getOverview') {
            return {
                ok: true,
                data: {
                    available: true,
                    name: '测试项目',
                    targetCount: 2,
                    spriteCount: 1,
                    stageCount: 1,
                    blockCount: 5,
                    assetCount: 2
                }
            };
        }
        if (capability === 'file.getWorkspace') {
            return {
                ok: true,
                data: {
                    id: '/',
                    name: '测试项目',
                    kind: 'folder',
                    children: [
                        {id: '/角色1.sprite3', name: '角色1.sprite3', kind: 'folder', children: []}
                    ]
                }
            };
        }
        return {ok: false, error: {code: 'E_CAPABILITY_NOT_FOUND', message: '未知能力'}};
    }
});

test('token 估算：中文、英文、空文本', () => {
    assert.equal(estimateTextTokens(''), 0);
    assert.ok(estimateTextTokens('你好世界') >= 4);
    const english = estimateTextTokens('hello world');
    assert.ok(english >= 2 && english <= 5);
    const messages = [
        {role: 'user', content: '你好'},
        {role: 'assistant', content: 'hello'}
    ];
    assert.ok(estimateMessagesTokens(messages) > estimateTextTokens('你好'));
});

test('TokenBudget：输入预算与 L3 裁剪（保留 pinned）', () => {
    const budget = createTokenBudget({contextWindow: 1000, maxOutput: 100, reserveRatio: 0});
    assert.equal(budget.inputBudget, 900);
    assert.ok(budget.layerBudgets.L3 > 0);

    const items = [
        {id: 'old', layer: 'L3', tokens: 200, content: 'old'},
        {id: 'middle', layer: 'L3', tokens: 200, content: 'middle'},
        {id: 'latest', layer: 'L3', tokens: 200, content: 'latest', pinned: true}
    ];
    const plan = budget.plan(items);
    const acceptedIds = plan.accepted.map(item => item.id);
    assert.ok(acceptedIds.includes('latest'));
    assert.ok(!acceptedIds.includes('old'));
    assert.equal(plan.dropped.length, 2);
});

test('TokenBudget：总预算超限时报告 overBudget', () => {
    const budget = createTokenBudget({contextWindow: 1000, maxOutput: 100, reserveRatio: 0});
    const plan = budget.plan([
        {id: 'l0', layer: 'L0', tokens: 800, content: 'x', pinned: true},
        {id: 'l3', layer: 'L3', tokens: 800, content: 'y', pinned: true}
    ]);
    assert.equal(plan.overBudget, true);
    assert.equal(plan.accepted.length, 2);
});

test('ContextManager：拼 system、还原 L3 消息、报告分层', async () => {
    const kernel = makeKernel();
    const manager = new ContextManager({
        kernel,
        providers: createDefaultContextProviders({kernel}),
        budget: {contextWindow: 8000, maxOutput: 1000}
    });
    const bundle = await manager.build({
        goal: '看看项目',
        messages: [
            {role: 'user', content: '第一问'},
            {role: 'assistant', content: '第一答'},
            {role: 'user', content: '当前问题'}
        ]
    });

    assert.match(bundle.system, /SKYEditor/);
    assert.match(bundle.system, /测试项目/);
    assert.match(bundle.system, /角色1\.sprite3/);
    assert.equal(bundle.messages.length, 3);
    assert.equal(bundle.messages[2].content, '当前问题');
    assert.equal(bundle.revision, 7);
    assert.equal(bundle.report.byLayer.L0.accepted, 1);
    assert.equal(bundle.report.byLayer.L1.accepted, 1);
    assert.equal(bundle.report.byLayer.L3.accepted, 3);
});

test('ContextManager：Provider 抛错不阻断，记录为 L1 警告', async () => {
    const kernel = makeKernel();
    const manager = new ContextManager({
        kernel,
        providers: [
            {
                id: 'broken',
                priority: 1,
                collect: async () => {
                    throw new Error('provider 崩了');
                }
            }
        ],
        budget: {contextWindow: 4000, maxOutput: 500}
    });
    const bundle = await manager.build({messages: [{role: 'user', content: 'hi'}]});
    assert.match(bundle.system, /SKY Studio 为 SKYEditor 开发的 Scratch Code Agent/); // 没有 L0 时兜底系统提示
    const warning = bundle.items.find(item => item.source === 'provider:broken');
    assert.ok(warning);
    assert.equal(warning.content.available, false);
});

test('压缩摘要：保留目标与锚点', () => {
    const messages = [
        {role: 'user', content: '把「角色1」的移动改成 10 步，并检查 project.getOverview'},
        {role: 'assistant', content: '好的，先读取项目结构。', toolCalls: [{id: '1', name: 'project.getOverview', arguments: '{}'}]},
        {role: 'tool', content: '项目有 2 个角色'}
    ];
    const summary = summarizeMessages(messages);
    assert.match(summary, /会话摘要/);
    assert.match(summary, /角色1/);
    assert.match(summary, /project\.getOverview/);
    assert.ok(summary.length <= 1600);
    assert.equal(shouldCompact({usedTokens: 900, budgetTokens: 1000}), true);
    assert.equal(shouldCompact({usedTokens: 500, budgetTokens: 1000}), false);
    const split = splitForCompaction(new Array(10).fill({role: 'user', content: 'x'}), 4);
    assert.equal(split.older.length, 6);
    assert.equal(split.recent.length, 4);
    assert.ok(extractAnchors(messages).some(item => item.includes('角色1')));
});

test('系统提示包含工具清单与用户偏好', () => {
    const prompt = buildSystemPrompt({
        tools: [{name: 'project__getOverview', description: '读取项目概览'}],
        projectName: '测试项目',
        preferences: ['UI 用中性色']
    });
    assert.match(prompt, /project__getOverview/);
    assert.match(prompt, /SKY Studio 为 SKYEditor 开发的 Scratch Code Agent/);
    assert.match(prompt, /测试项目/);
    assert.match(prompt, /中性色/);
});
