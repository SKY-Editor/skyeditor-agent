/**
 * 编辑器 API 与功能卡片协议测试
 *   - project.* 通过 Host 读取真实项目信息（角色/舞台/变量/扩展）
 *   - editor.listActions / invoke / openSettings 能力
 *   - skycard Markdown 协议解析：多卡片、未闭合、非法 JSON、无数量限制
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {createEditorHost, createKernel, ERROR_CODES, buildSystemPrompt} from '../../src/v3/index.js';
import {parseSkyCard, extractSkyCardSegments, stripSkyCards, findSkyCardTerminalIndex, hasCompleteSkyCard, trimTextAfterSkyCard, clipSkyCardSegments} from '../../src/v3/ui/skyCardSyntax.js';

const makeVm = () => {
    const stage = {
        id: 'stage',
        isOriginal: true,
        isStage: true,
        name: 'Stage',
        getName: () => '舞台',
        visible: true,
        x: 0,
        y: 0,
        tempo: 60,
        volume: 100,
        currentCostume: 0,
        layerOrder: 0,
        variables: {
            v_global: {id: 'v_global', name: '分数', type: '', value: 10},
            l_global: {id: 'l_global', name: '名单', type: 'list', value: ['a', 'b']},
            b_msg: {id: 'b_msg', name: '消息1', type: 'broadcast_msg', value: '消息1'}
        },
        blocks: {_blocks: {top1: {topLevel: true}, top2: {topLevel: true}, sub: {}}},
        sprite: {
            costumes: [
                {name: '背景1', assetId: 'bg1', dataFormat: 'png'},
                {name: '背景2', assetId: 'bg2', dataFormat: 'jpg'}
            ],
            sounds: []
        }
    };
    const cat = {
        id: 'cat1',
        isOriginal: true,
        isStage: false,
        name: 'Cat',
        getName: () => '小猫',
        visible: true,
        x: 12.345,
        y: -30,
        size: 100,
        direction: 90,
        currentCostume: 1,
        layerOrder: 1,
        variables: {
            v_local: {id: 'v_local', name: '本地变量', type: '', value: 'hi'}
        },
        blocks: {_blocks: {start: {topLevel: true}, move: {}}},
        sprite: {
            costumes: [
                {name: '造型1', assetId: 'c1', dataFormat: 'svg', bitmapResolution: 1, rotationCenterX: 0, rotationCenterY: 0}
            ],
            sounds: [
                {name: '喵', assetId: 's1', dataFormat: 'wav', rate: 44100, sampleCount: 100}
            ]
        }
    };
    const clone = {...cat, id: 'cat1_clone', isOriginal: false, getName: () => '小猫克隆体'};
    return {
        runtime: {
            targets: [stage, cat, clone],
            editingTarget: 'cat1',
            stageWidth: 480,
            stageHeight: 360,
            threads: [{id: 't1'}],
            on: () => {},
            removeListener: () => {}
        },
        extensionManager: {
            _loadedExtensions: new Map([['pen', {}], ['music', {}]])
        }
    };
};

const makeEditorApi = () => {
    const calls = [];
    return {
        calls,
        api: {
            listActions: ({query, category} = {}) => {
                calls.push(['listActions', query, category]);
                return {
                    actions: [
                        {
                            id: 'settings.theme.accent',
                            title: '主题色',
                            control: 'options',
                            options: [{value: 'sky-editor', label: 'SKYEditor'}],
                            value: 'sky-editor',
                            settings: {tab: 'theme', anchor: 'theme-accent'}
                        }
                    ],
                    total: 1
                };
            },
            getAction: id => ({id, title: '主题色', settings: {tab: 'theme', anchor: 'theme-accent'}}),
            invoke: async (id, params) => {
                calls.push(['invoke', id, params]);
                if (id === 'missing.action') return {ok: false, error: '未注册的编辑器动作：missing.action'};
                return {ok: true, value: params.value, message: '已应用', action: {id}};
            },
            openSettings: ({tab, anchor}) => {
                calls.push(['openSettings', tab, anchor]);
                return {ok: true, tab, anchor, message: '已打开设置'};
            }
        }
    };
};

test('project.*：通过编辑器 Host 读取角色、目标详情、变量、舞台与扩展', async () => {
    const vm = makeVm();
    const host = createEditorHost({vm, getProjectTitle: () => '测试作品', editor: makeEditorApi().api});
    const kernel = createKernel({host});

    const list = await kernel.invoke('project.listTargets', {});
    assert.equal(list.ok, true);
    assert.equal(list.data.available, true);
    assert.equal(list.data.editingTargetId, 'cat1');
    assert.equal(list.data.targets.length, 2);
    const cat = list.data.targets.find(item => item.id === 'cat1');
    assert.equal(cat.name, '小猫');
    assert.equal(cat.isStage, false);
    assert.equal(cat.blockCount, 2);
    assert.equal(cat.scriptCount, 1);
    assert.equal(cat.costumeCount, 1);
    assert.equal(cat.soundCount, 1);
    assert.equal(cat.variableCount, 1);
    assert.equal(list.data.targets.find(item => item.id === 'stage').listCount, 1);

    const detail = await kernel.invoke('project.getTarget', {});
    assert.equal(detail.ok, true);
    assert.equal(detail.data.found, true);
    assert.equal(detail.data.id, 'cat1');
    assert.equal(detail.data.costumes[0].name, '造型1');
    assert.equal(detail.data.sounds[0].name, '喵');
    // 默认读取当前编辑目标：包含全局 + 局部
    assert.deepEqual(detail.data.variables.map(item => [item.name, item.scope, item.value]), [
        ['分数', 'global', 10],
        ['本地变量', 'local', 'hi']
    ]);
    assert.deepEqual(detail.data.lists.map(item => item.name), ['名单']);

    const stageDetail = await kernel.invoke('project.getTarget', {targetId: 'stage'});
    assert.equal(stageDetail.data.isStage, true);
    assert.equal(stageDetail.data.currentBackdrop.name, '背景1');

    const vars = await kernel.invoke('project.getVariables', {targetId: 'cat1'});
    assert.equal(vars.ok, true);
    assert.equal(vars.data.variables.length, 2);
    assert.equal(vars.data.lists.length, 1);
    const localOnly = await kernel.invoke('project.getVariables', {targetId: 'cat1', includeGlobals: false});
    assert.deepEqual(localOnly.data.variables.map(item => item.id), ['v_local']);

    const stage = await kernel.invoke('project.getStage', {});
    assert.equal(stage.ok, true);
    assert.equal(stage.data.width, 480);
    assert.equal(stage.data.running, true);
    assert.equal(stage.data.spriteCount, 1);
    assert.equal(stage.data.backdropCount, 2);
    assert.equal(stage.data.tempo, 60);

    const extensions = await kernel.invoke('project.getExtensions', {});
    assert.equal(extensions.ok, true);
    assert.deepEqual(extensions.data.extensions.map(item => item.id).sort(), ['music', 'pen']);

    host.dispose();
});

test('project.*：宿主没有新接口时返回 E_HOST_UNAVAILABLE，不伪造数据', async () => {
    const host = {
        project: {
            getOverview: () => ({available: false, name: '', targetCount: 0, blockCount: 0}),
            getRevision: () => 0
        },
        runtime: {getFps: () => 0},
        workspace: {getTree: () => ({id: 'w', name: 'w', children: []})}
    };
    const kernel = createKernel({host});
    const list = await kernel.invoke('project.listTargets', {});
    assert.equal(list.ok, false);
    assert.equal(list.error.code, ERROR_CODES.HOST_UNAVAILABLE);
    const vars = await kernel.invoke('project.getVariables', {});
    assert.equal(vars.ok, false);
    assert.equal(vars.error.code, ERROR_CODES.HOST_UNAVAILABLE);
});

test('editor.*：查询动作、执行写动作（校验 baseRev）与打开设置定位', async () => {
    const {api, calls} = makeEditorApi();
    const host = createEditorHost({vm: makeVm(), editor: api});
    const kernel = createKernel({host});

    const listed = await kernel.invoke('editor.listActions', {query: '主题色', category: '外观 / 主题'});
    assert.equal(listed.ok, true);
    assert.equal(listed.data.total, 1);
    assert.equal(listed.data.actions[0].id, 'settings.theme.accent');
    assert.deepEqual(calls[0], ['listActions', '主题色', '外观 / 主题']);

    const invoked = await kernel.invoke(
        'editor.invoke',
        {actionId: 'settings.theme.accent', params: {value: 'o2engine'}},
        {baseRev: kernel.getRevision()}
    );
    assert.equal(invoked.ok, true);
    assert.equal(invoked.data.ok, true);
    assert.equal(invoked.data.value, 'o2engine');
    assert.equal(invoked.data.message, '已应用');
    assert.equal(kernel.getRevision(), 1);
    assert.deepEqual(calls[1], ['invoke', 'settings.theme.accent', {value: 'o2engine'}]);

    // 缺 baseRev 的写调用被冲突保护拦下
    const noBase = await kernel.invoke('editor.invoke', {
        actionId: 'settings.theme.accent',
        params: {value: 'red'}
    });
    assert.equal(noBase.ok, false);
    assert.equal(noBase.error.code, ERROR_CODES.CONFLICT);
    assert.equal(calls.length, 2);

    const missing = await kernel.invoke(
        'editor.invoke',
        {actionId: 'missing.action'},
        {baseRev: kernel.getRevision()}
    );
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, ERROR_CODES.EDITOR_ACTION_NOT_FOUND);

    const opened = await kernel.invoke('editor.openSettings', {tab: 'theme', anchor: 'theme-accent'});
    assert.equal(opened.ok, true);
    assert.deepEqual(calls[calls.length - 1], ['openSettings', 'theme', 'theme-accent']);

    host.dispose();
});

test('skycard 协议：单卡片解析、多卡片切分、非法与未闭合处理', () => {
    const single = parseSkyCard(JSON.stringify({
        title: '切换主题色',
        description: '选一个喜欢的主题色',
        items: [
            {type: 'options', label: '主题色', action: 'settings.theme.accent', value: 'sky-editor', options: ['sky-editor', 'red']},
            {type: 'button', label: '打开设置', action: 'editor.openSettings', openInSettings: false}
        ]
    }));
    assert.equal(single.ok, true);
    assert.equal(single.card.title, '切换主题色');
    assert.equal(single.card.items.length, 2);

    // 任意数量：3 张卡片 + 每张 40 个按钮
    const manyItems = Array.from({length: 40}, (_, i) => ({
        type: 'button', label: `按钮${i}`, action: 'project.start'
    }));
    const text = [
        '先看说明',
        '```skycard\n' + JSON.stringify({title: '卡片1', items: manyItems}) + '\n```',
        '中间文字',
        '```sky-card\n' + JSON.stringify({title: '卡片2', items: [{type: 'toggle', label: '开关', action: 'x.y'}]}) + '\n```',
        '```skycard\n' + JSON.stringify({title: '卡片3', items: [{label: '仅按钮', action: 'project.stop'}]}) + '\n```',
        '结束'
    ].join('\n');
    const {segments, pendingCard} = extractSkyCardSegments(text);
    assert.equal(pendingCard, false);
    const cards = segments.filter(segment => segment.type === 'card');
    assert.equal(cards.length, 3);
    assert.equal(cards[0].card.items.length, 40);
    assert.equal(cards[1].card.items[0].type, 'toggle');
    assert.equal(cards[2].card.items[0].type, undefined);
    assert.equal(segments.filter(segment => segment.type === 'text').length, 3);
    assert.equal(stripSkyCards(text).includes('skycard'), false);

    // 非法 JSON：返回错误卡片而不是抛异常
    const broken = extractSkyCardSegments('前言\n```skycard\n{not json}\n```\n后记');
    assert.equal(broken.pendingCard, false);
    assert.equal(broken.segments[1].type, 'card');
    assert.equal(broken.segments[1].card, null);
    assert.match(broken.segments[1].error, /JSON 解析失败/);

    // 流式输出中未闭合：标记 pendingCard，保留卡片前文本
    const pending = extractSkyCardSegments('马上给你卡片\n```skycard\n{"title":"生成中"');
    assert.equal(pending.pendingCard, true);
    assert.equal(pending.segments.length, 1);
    assert.equal(pending.segments[0].type, 'text');

    // 兼容围栏内多写一行 json
    const withJsonTag = parseSkyCard('json\n{"title":"T","items":[]}');
    assert.equal(withJsonTag.ok, true);
    assert.equal(withJsonTag.card.title, 'T');

    // 非对象 / items 非数组
    assert.equal(parseSkyCard('[1,2]').ok, false);
    assert.equal(parseSkyCard('{"items":"bad"}').ok, false);
    assert.equal(parseSkyCard('').ok, false);
});

test('skycard R21 新协议：AI 只输出 cardId + features，多余样式字段被忽略', () => {
    const parsed = parseSkyCard(JSON.stringify({
        cardId: 'feature-card',
        title: 'AI 伪造标题',
        description: 'AI 伪造描述',
        style: {color: 'red'},
        features: ['settings.theme.accent', ' settings.theme.guiMode ', 'settings.theme.accent', 42, '']
    }));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.card.kind, 'feature');
    assert.equal(parsed.card.cardId, 'feature-card');
    assert.deepEqual(parsed.card.features, ['settings.theme.accent', 'settings.theme.guiMode']);
    assert.equal(parsed.card.title, undefined);
    assert.equal(parsed.card.items, undefined);

    // cardId 缺省默认 feature-card；兼容 features 别名 featureIds
    const alias = parseSkyCard('{"featureIds":["editor.openSettings"]}');
    assert.equal(alias.ok, true);
    assert.equal(alias.card.cardId, 'feature-card');
    assert.deepEqual(alias.card.features, ['editor.openSettings']);

    // 空 features / 非数组 / 非字符串 cardId 拒绝
    assert.equal(parseSkyCard('{"cardId":"feature-card","features":[]}').ok, false);
    assert.equal(parseSkyCard('{"cardId":"feature-card","features":"bad"}').ok, false);
    assert.equal(parseSkyCard('{"cardId":"","features":["a"]}').ok, false);

    // 围栏提取
    const extracted = extractSkyCardSegments(
        '看这个\n```skycard\n{"cardId":"feature-card","features":["settings.theme.accent"]}\n```\n完成'
    );
    assert.equal(extracted.pendingCard, false);
    assert.equal(extracted.segments.length, 3);
    assert.equal(extracted.segments[1].card.kind, 'feature');
});

test('系统提示词：带 project__/editor__ 工具时追加项目信息与功能卡片规则', () => {
    const without = buildSystemPrompt({tools: [{name: 'file__read'}]});
    assert.equal(without.includes('功能卡片（skycard）'), false);
    assert.equal(without.includes('项目信息与新建项目（project.*）'), false);

    const withEditor = buildSystemPrompt({
        tools: [{name: 'project__listTargets'}, {name: 'editor__listActions'}, {name: 'editor__invoke'}]
    });
    assert.equal(withEditor.includes('由 SKY Studio 为 SKYEditor 开发的 Scratch Code Agent'), true);
    assert.equal(withEditor.includes('## 项目信息与新建项目（project.*）'), true);
    assert.equal(withEditor.includes('## 功能卡片（skycard）'), true);
    assert.equal(withEditor.includes('editor.listActions'), true);
    // R39：单一目标默认原则 + 找不到时禁止猜测多候选卡片
    assert.equal(withEditor.includes('单一目标默认原则'), true);
    assert.equal(withEditor.includes('features 数组必须且只能包含 1 个 action id'), true);
    assert.equal(withEditor.includes('严禁因为搜索结果多于 1 条'), true);
    assert.equal(withEditor.includes('不要输出任何猜测性 skycard'), true);
    // R40：卡片即最终输出 + 精简回答（禁止卡片后废话/追问/继续思考）
    assert.equal(withEditor.includes('卡片即最终回答'), true);
    assert.equal(withEditor.includes('skycard 代码块结束后立即停止'), true);
    assert.equal(withEditor.includes('如果还有其他需要请告诉我'), true);
    assert.equal(withEditor.includes('回答精简'), true);
    assert.equal(withEditor.includes('输出功能卡片后立即停止'), true);
});

test('R40 skycard 终态：完整卡片后尾随文本被截断，未闭合卡片不受影响', () => {
    const card = '```skycard\n{"cardId":"feature-card","features":["settings.theme.accent"]}\n```';
    const text = `已找到：\n${card}\n我已找到功能，如果还有其他需要请告诉我。`;
    assert.equal(hasCompleteSkyCard(text), true);
    assert.equal(hasCompleteSkyCard('```skycard\n{"cardId":'), false);
    assert.equal(hasCompleteSkyCard('普通文本'), false);
    assert.ok(findSkyCardTerminalIndex(text) > 0);

    const trimmed = trimTextAfterSkyCard(text);
    assert.equal(trimmed, `已找到：\n${card}`);
    assert.equal(trimmed.includes('还有什么'), false);
    assert.equal(trimmed.includes('我已找到功能'), false);

    // 仅未闭合时原样返回
    const partial = '说明\n```skycard\n{"cardId":"feature-card"';
    assert.equal(trimTextAfterSkyCard(partial), partial);

    // 渲染段只保留到最后一张完整卡片，丢弃尾随文本段
    const extracted = extractSkyCardSegments(text);
    assert.equal(extracted.segments.length, 3);
    const clipped = clipSkyCardSegments(extracted.segments);
    assert.equal(clipped.length, 2);
    assert.equal(clipped[0].type, 'text');
    assert.equal(clipped[1].type, 'card');
});