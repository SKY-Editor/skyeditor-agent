import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import SnapshotStore from '../src/bridge/SnapshotStore.js';
import EditorBridge from '../src/bridge/EditorBridge.js';

function makeContainer(dict) {
  return {
    _blocks: dict,
    getBlock: id => dict[id] || null,
    createBlock: data => {
      dict[data.id] = data;
    },
    deleteBlock: id => {
      delete dict[id];
    },
    resetCache: () => {}
  };
}

function makeTarget(id, name, { isStage = false, scripts = 5, blocksPerScript = 4, vars = 0, costumes = 2, sounds = 1 } = {}) {
  const dict = {};
  for (let s = 0; s < scripts; s += 1) {
    const rootId = `${id}-s${s}`;
    dict[rootId] = { id: rootId, opcode: 'event_whenflagclicked', topLevel: true, next: null };
    for (let b = 1; b < blocksPerScript; b += 1) {
      const bid = `${id}-s${s}-b${b}`;
      dict[bid] = { id: bid, opcode: 'motion_movesteps', topLevel: false, next: null, parent: rootId };
    }
  }
  const variables = {};
  for (let v = 0; v < vars; v += 1) {
    variables[`${id}-v${v}`] = { id: `${id}-v${v}`, name: `变量${v}`, type: '', value: v };
  }
  return {
    id,
    name,
    isStage,
    getName() {
      return this.name;
    },
    setName(n) {
      this.name = n;
    },
    setXY(x, y) {
      this.x = x;
      this.y = y;
    },
    setDirection(d) {
      this.direction = d;
    },
    setSize(s) {
      this.size = s;
    },
    setVisible(v) {
      this.visible = v;
    },
    setRotationStyle(r) {
      this.rotationStyle = r;
    },
    setDraggable(v) {
      this.draggable = v;
    },
    goToFront() {
      this._front = true;
    },
    goForwardLayers(n) {
      this._layerDelta = n;
    },
    x: 0,
    y: 0,
    direction: 90,
    size: 100,
    visible: true,
    currentCostume: 0,
    blocks: makeContainer(dict),
    variables,
    sprite: {
      costumes: Array.from({ length: costumes }, (_, i) => ({ name: `c${i}`, assetId: `a${i}`, dataFormat: 'svg' })),
      sounds: Array.from({ length: sounds }, (_, i) => ({ name: `s${i}`, assetId: `sa${i}`, dataFormat: 'wav' }))
    }
  };
}

function makeVm(targets) {
  let saveCount = 0;
  const loaded = [];
  const runtime = Object.assign(new EventEmitter(), {
    targets,
    extensionManager: { _loadedExtensions: new Map([['music', {}], ['pen', {}]]) },
    threads: [],
    _shouldThrow: false,
    getBlocksJSON: () => ([
      {
        info: { opcode: 'music_playDrumForBeats' },
        json: {
          type: 'music_playDrumForBeats',
          args0: [
            { type: 'input_value', name: 'DRUM' },
            { type: 'input_value', name: 'BEATS' }
          ]
        }
      }
    ]),
    _step: () => {
      if (runtime._shouldThrow) throw new Error('boom');
    }
  });
  return {
    runtime,
    editingTarget: targets[0] || null,
    workspace: null,
    emitWorkspaceUpdate: () => {},
    emitTargetsUpdate: () => {},
    greenFlag: () => {
      runtime.threads = [{ id: 't1' }, { id: 't2' }];
      runtime.emit('PROJECT_START');
    },
    stopAll: () => {
      runtime.threads = [];
      runtime.emit('PROJECT_STOP_ALL');
    },
    saveProjectSb3: async () => {
      saveCount += 1;
      return new Blob([`project-${saveCount}`], { type: 'application/x.scratch.sb3' });
    },
    loadProject: async blob => {
      loaded.push(await blob.text());
    },
    _loaded: loaded
  };
}

test('SnapshotStore：创建/读取/LRU/删除', () => {
  const store = new SnapshotStore({ max: 3 });
  const a = store.create(new Blob(['aaa']), { label: 'A', source: 'manual' });
  const b = store.create(new Blob(['bbbb']), { label: 'B', source: 'auto' });
  assert.ok(a.snapshotId.startsWith('snap-'));
  assert.equal(a.bytes, 3);
  assert.equal(a.label, 'A');
  assert.equal(store.size, 2);
  assert.equal(store.get(a.snapshotId) !== null, true);
  assert.ok(!('blob' in store.list()[0]));

  store.get(a.snapshotId);
  store.create(new Blob(['c']), { label: 'C' });
  store.create(new Blob(['d']), { label: 'D' });
  assert.equal(store.size, 3);
  assert.equal(store.has(b.snapshotId), false);
  assert.equal(store.has(a.snapshotId), true);

  assert.equal(store.delete(a.snapshotId), true);
  assert.equal(store.has(a.snapshotId), false);
  store.clear();
  assert.equal(store.size, 0);
});

test('EditorBridge：快照返回可序列化的 snapshotId', async () => {
  const vm = makeVm([makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0, vars: 0, costumes: 1, sounds: 0 })]);
  const bridge = new EditorBridge(vm);
  const snap = await bridge.createSnapshot('添加跳跃前');
  assert.equal(snap.ok, true);
  assert.ok(snap.snapshotId.startsWith('snap-'));
  assert.equal(snap.stats.sprites, 0);
  const json = JSON.parse(JSON.stringify(snap));
  assert.equal(json.snapshotId, snap.snapshotId);
  assert.equal(json.bytes, snap.bytes);
});

test('EditorBridge：restoreSnapshot(snapshotId) 真实回滚', async () => {
  const vm = makeVm([makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 })]);
  const bridge = new EditorBridge(vm);
  const snap = await bridge.createSnapshot('测试');
  const res = await bridge.restoreSnapshot(snap.snapshotId);
  assert.equal(res.ok, true);
  assert.equal(vm._loaded[0], 'project-1');
  await assert.rejects(() => bridge.restoreSnapshot('snap-not-exist'), /找不到快照/);
});

test('EditorBridge：listSnapshots / deleteSnapshot / exportSnapshot', async () => {
  const vm = makeVm([makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 })]);
  const bridge = new EditorBridge(vm);
  const s1 = await bridge.createSnapshot('一');
  assert.equal(bridge.listSnapshots().count, 1);
  const info = bridge.exportSnapshot(s1.snapshotId);
  assert.ok(info.fileName.endsWith('.sb3'));
  assert.equal(bridge.deleteSnapshot(s1.snapshotId).ok, true);
  assert.equal(bridge.listSnapshots().count, 0);
});

test('EditorBridge：captureProjectContent 返回摘要而非全量', () => {
  const stage = makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0, costumes: 1, sounds: 0 });
  stage.variables.g1 = { id: 'g1', name: '得分', type: '', value: 0 };
  stage.variables.b1 = { id: 'b1', name: '开始游戏', type: 'broadcast_msg', value: '开始游戏' };
  const sprites = Array.from({ length: 30 }, (_, i) => makeTarget(`t${i}`, `角色${i}`));
  const vm = makeVm([stage, ...sprites]);
  const bridge = new EditorBridge(vm);
  const summary = bridge.captureProjectContent();
  assert.equal(summary.ok, true);
  assert.equal(summary.project.sprites, 30);
  assert.equal(summary.project.scripts, 150);
  assert.equal(summary.project.blocks, 600);
  assert.deepEqual(summary.stage.globalVariables.map(v => v.name), ['得分']);
  assert.deepEqual(summary.broadcasts.map(b => b.name), ['开始游戏']);
  assert.deepEqual(summary.extensions, ['music', 'pen']);
  assert.equal(summary.sprites.length, 30);
  assert.equal(summary.sprites[0].scripts, 5);
  assert.equal(typeof summary.sprites[0].blocks, 'number');

  const bytes = Buffer.byteLength(JSON.stringify(summary), 'utf8');
  assert.ok(bytes <= 4096, `摘要 ${bytes} B 应 ≤4KB`);
  // 完整字典仍在缓存
  assert.equal(bridge.getProjectContent().targets.length, 31);
});

test('EditorBridge：getProjectStats 返回统计', () => {
  const vm = makeVm([makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 })]);
  const bridge = new EditorBridge(vm);
  const stats = bridge.getProjectStats();
  assert.equal(stats.ok, true);
  assert.equal(stats.sprites, 0);
  assert.deepEqual(stats.extensions, ['music', 'pen']);
});

test('EditorBridge：getBlockDefinition 静态表与动态扩展', () => {
  const vm = makeVm([makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 })]);
  const bridge = new EditorBridge(vm);
  const mv = bridge.getBlockDefinition('motion_movesteps');
  assert.equal(mv.found, true);
  assert.ok(mv.zh.includes('移动'));
  assert.ok(mv.inputs.some(i => i.name === 'STEPS'));

  const dyn = bridge.getBlockDefinition('music_playDrumForBeats');
  assert.equal(dyn.found, true);
  assert.deepEqual(dyn.inputs.map(i => i.name).sort(), ['BEATS', 'DRUM']);

  const miss = bridge.getBlockDefinition('motion_movestep');
  assert.equal(miss.found, false);
  assert.ok(miss.suggestions.includes('motion_movesteps'));
});

test('EditorBridge：searchBlocks 支持中文与 opcode', () => {
  const vm = makeVm([makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 })]);
  const bridge = new EditorBridge(vm);
  const zh = bridge.searchBlocks('移动', 5);
  assert.ok(zh.count > 0);
  assert.ok(zh.results.some(r => r.opcode.startsWith('motion_')));
  const en = bridge.searchBlocks('say', 5);
  assert.ok(en.results.some(r => r.opcode.includes('say')));
  assert.throws(() => bridge.searchBlocks('   '), /需要关键词/);
});

test('EditorBridge：assertVariable 变量与列表断言', () => {
  const stage = makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0, vars: 0 });
  stage.variables.score = { id: 'score', name: '分数', type: '', value: 10 };
  stage.variables.items = { id: 'items', name: '背包', type: 'list', value: ['剑', '盾'] };
  const vm = makeVm([stage]);
  const bridge = new EditorBridge(vm);

  assert.equal(bridge.assertVariable('stage', '分数', '==', 10).pass, true);
  assert.equal(bridge.assertVariable('stage', '分数', '>', 9).pass, true);
  assert.equal(bridge.assertVariable('stage', '分数', '==', 11).pass, false);
  assert.equal(bridge.assertVariable('stage', '背包', 'contains', '剑').pass, true);
  assert.equal(bridge.assertVariable('stage', '背包', 'length==', 2).pass, true);
  assert.throws(() => bridge.assertVariable('stage', '不存在', '==', 1), /找不到变量/);
  assert.throws(() => bridge.assertVariable('stage', '分数', '≈', 1), /不支持的比较符/);
});

test('EditorBridge：运行控制与运行时错误采集', async () => {
  const vm = makeVm([makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 })]);
  const bridge = new EditorBridge(vm);

  const started = bridge.startProject();
  assert.equal(started.running, true);
  assert.equal(started.threads, 2);

  const quiet = await bridge.waitRuntime(30, { untilIdle: true });
  assert.equal(quiet.waited >= 0, true);
  assert.equal(quiet.threads, 2);

  vm.stopAll();
  const idle = await bridge.waitRuntime(50, { untilIdle: true });
  assert.equal(idle.running, false);

  // 编译错误事件
  vm.runtime.emit('COMPILE_ERROR', vm.runtime.targets[0], new Error('编译失败'));
  // 线程异常事件
  vm.runtime.emit('STOP_FOR_TARGET', vm.runtime.targets[0], new Error('线程崩了'));
  // _step 未捕获异常
  vm.runtime._shouldThrow = true;
  assert.throws(() => vm.runtime._step(), /boom/);

  const res = bridge.getRuntimeErrors();
  assert.equal(res.ok, true);
  assert.equal(res.count, 3);
  assert.deepEqual(res.errors.map(e => e.type), ['step', 'thread', 'compile']);
  assert.ok(res.errors[0].message.includes('boom'));
});

test('EditorBridge：duplicateBlocks 深拷贝子树并重生 id', () => {
  const stage = makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 });
  const dict = stage.blocks._blocks;
  dict.root = { id: 'root', opcode: 'event_whenflagclicked', topLevel: true, next: 'say', parent: null, x: 100, y: 200, inputs: {}, fields: {} };
  dict.say = { id: 'say', opcode: 'looks_say', topLevel: false, next: null, parent: 'root', inputs: { MESSAGE: { name: 'MESSAGE', block: null, shadow: 'msg' } }, fields: {} };
  dict.msg = { id: 'msg', opcode: 'text', topLevel: false, next: null, parent: 'say', inputs: {}, fields: { TEXT: { name: 'TEXT', value: '你好' } }, shadow: true };
  const vm = makeVm([stage]);
  const bridge = new EditorBridge(vm);
  const res = bridge.duplicateBlocks('stage', ['root']);
  assert.equal(res.ok, true);
  assert.equal(res.blockCount, 3);
  assert.equal(res.newBlockIds.length, 1);
  const newRootId = res.newBlockIds[0];
  const newRoot = dict[newRootId];
  assert.equal(newRoot.topLevel, true);
  assert.equal(newRoot.x, 140);
  assert.equal(newRoot.y, 240);
  assert.notEqual(newRoot.next, 'say');
  const newSay = dict[newRoot.next];
  assert.equal(newSay.opcode, 'looks_say');
  assert.equal(newSay.parent, newRootId);
  const newMsg = dict[newSay.inputs.MESSAGE.shadow];
  assert.equal(newMsg.opcode, 'text');
  assert.equal(newMsg.fields.TEXT.value, '你好');
  assert.equal(dict.root.next, 'say');
  assert.equal(dict.say.parent, 'root');
});

test('EditorBridge：moveBlocks 跨角色移动与局部变量保护', () => {
  const stage = makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 });
  const a = makeTarget('a', '角色A', { scripts: 0, blocksPerScript: 0 });
  const b = makeTarget('b', '角色B', { scripts: 0, blocksPerScript: 0 });
  a.blocks._blocks.root = { id: 'root', opcode: 'event_whenflagclicked', topLevel: true, next: 'say', parent: null, x: 0, y: 0, inputs: {}, fields: {} };
  a.blocks._blocks.say = { id: 'say', opcode: 'looks_say', topLevel: false, next: null, parent: 'root', inputs: {}, fields: {} };
  const vm = makeVm([stage, a, b]);
  const bridge = new EditorBridge(vm);
  const res = bridge.moveBlocks('a', ['root'], 'b');
  assert.equal(res.ok, true);
  assert.equal(res.movedBlocks, 2);
  assert.equal(a.blocks._blocks.root, undefined);
  assert.equal(Object.keys(b.blocks._blocks).length, 2);
  assert.equal(b.blocks._blocks[res.newBlockIds[0]].topLevel, true);

  const c = makeTarget('c', '角色C', { scripts: 0, blocksPerScript: 0 });
  c.variables.v1 = { id: 'v1', name: '分数', type: '', value: 0 };
  c.blocks._blocks.root2 = { id: 'root2', opcode: 'data_setvariableto', topLevel: true, next: null, parent: null, x: 0, y: 0, inputs: {}, fields: { VARIABLE: { name: 'VARIABLE', value: '分数', id: 'v1' } } };
  const vm2 = makeVm([stage, c, b]);
  const bridge2 = new EditorBridge(vm2);
  assert.throws(() => bridge2.moveBlocks('c', ['root2'], 'b'), /局部变量/);
  assert.ok(c.blocks._blocks.root2);
});

test('EditorBridge：getWorkspaceLayout 与 scrollToBlock', () => {
  const stage = makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 });
  const dict = stage.blocks._blocks;
  dict.s2 = { id: 's2', opcode: 'event_whenkeypressed', topLevel: true, next: null, parent: null, x: 400, y: 300, inputs: {}, fields: {} };
  dict.s1 = { id: 's1', opcode: 'event_whenflagclicked', topLevel: true, next: 's1b', parent: null, x: 100, y: 50, inputs: {}, fields: {} };
  dict.s1b = { id: 's1b', opcode: 'motion_movesteps', topLevel: false, next: null, parent: 's1', inputs: {}, fields: {} };
  stage.comments = { c1: { id: 'c1', blockId: 's1', text: '入口', x: 90, y: 40, minimized: false } };
  const vm = makeVm([stage]);
  const bridge = new EditorBridge(vm);
  const layout = bridge.getWorkspaceLayout('stage');
  assert.equal(layout.scriptCount, 2);
  assert.deepEqual(layout.scripts.map(s => s.blockId), ['s1', 's2']);
  assert.equal(layout.scripts[0].blocks, 2);
  assert.equal(layout.comments.length, 1);
  assert.equal(layout.comments[0].text, '入口');

  let centered = null;
  vm.workspace = {
    getBlockById: id => (id === 's1' ? { getRelativeToSurfaceXY: () => ({ x: 100, y: 50 }), select: () => {} } : null),
    centerOnBlock: id => { centered = id; }
  };
  const scrolled = bridge.scrollToBlock('stage', 's1');
  assert.equal(scrolled.ok, true);
  assert.equal(centered, 's1');
  assert.throws(() => bridge.scrollToBlock('stage', 'missing'), /找不到积木/);
});

test('EditorBridge：renameVariable / makeVariableGlobal', () => {
  const stage = makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 });
  const a = makeTarget('a', '角色A', { scripts: 0, blocksPerScript: 0 });
  a.variables.v1 = { id: 'v1', name: '分数', type: '', value: 0 };
  stage.variables.g1 = { id: 'g1', name: '得分', type: '', value: 0 };
  const vm = makeVm([stage, a]);
  const bridge = new EditorBridge(vm);

  const renamed = bridge.renameVariable('a', '分数', '总分');
  assert.equal(renamed.id, 'v1');
  assert.equal(a.variables.v1.name, '总分');
  assert.throws(() => bridge.renameVariable('a', '总分', ''), /不能为空/);

  const global = bridge.makeVariableGlobal('a', '总分');
  assert.equal(global.ok, true);
  assert.equal(a.variables.v1, undefined);
  assert.equal(stage.variables.v1.name, '总分');
  assert.throws(() => bridge.makeVariableGlobal('stage', '得分'), /本来就是全局/);

  stage.variables.dup = { id: 'dup', name: '总分', type: '', value: 0 };
  const b = makeTarget('b', '角色B', { scripts: 0, blocksPerScript: 0 });
  b.variables.v2 = { id: 'v2', name: '总分', type: '', value: 0 };
  const bridge2 = new EditorBridge(makeVm([stage, b]));
  assert.throws(() => bridge2.makeVariableGlobal('b', '总分'), /已存在同名/);
});

test('EditorBridge：广播管理与引用清理', () => {
  const stage = makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 });
  stage.lookupOrCreateVariable = (name, type) => {
    const v = { id: 'b1', name, type: type || '', value: name };
    stage.variables.b1 = v;
    return v;
  };
  stage.deleteVariable = id => {
    delete stage.variables[id];
  };
  const a = makeTarget('a', '角色A', { scripts: 0, blocksPerScript: 0 });
  a.blocks._blocks.say = {
    id: 'say', opcode: 'event_whenbroadcastreceived', topLevel: true, next: null, parent: null,
    inputs: {}, fields: { BROADCAST_OPTION: { name: 'BROADCAST_OPTION', value: '开始', id: 'b1' } }
  };
  const bridge = new EditorBridge(makeVm([stage, a]));

  assert.equal(bridge.listBroadcasts().count, 0);
  const created = bridge.createBroadcast('开始');
  assert.equal(created.id, 'b1');
  assert.equal(bridge.listBroadcasts().count, 1);
  assert.throws(() => bridge.createBroadcast('开始'), /已存在/);

  const renamed = bridge.renameBroadcast('开始', '游戏开始');
  assert.equal(renamed.id, 'b1');
  assert.equal(a.blocks._blocks.say.fields.BROADCAST_OPTION.value, '开始');

  const del = bridge.deleteBroadcast('游戏开始');
  assert.equal(del.ok, true);
  assert.equal(del.clearedRefs, 1);
  assert.equal(a.blocks._blocks.say.fields.BROADCAST_OPTION.id, null);
  assert.equal(bridge.listBroadcasts().count, 0);
});

test('EditorBridge：列表项增删改清', () => {
  const stage = makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 });
  stage.variables.items = { id: 'items', name: '背包', type: 'list', value: ['剑'] };
  const bridge = new EditorBridge(makeVm([stage]));

  assert.deepEqual(bridge.listAddItem('stage', '背包', '盾').value, ['剑', '盾']);
  assert.deepEqual(bridge.listAddItem('stage', '背包', '药', 1).value, ['药', '剑', '盾']);
  assert.equal(bridge.listDeleteItem('stage', '背包', 2).removed, '剑');
  assert.equal(bridge.listReplaceItem('stage', '背包', 1, '大药').value[0], '大药');
  assert.equal(bridge.listClear('stage', '背包').cleared, 2);
  assert.deepEqual(stage.variables.items.value, []);
  assert.throws(() => bridge.listDeleteItem('stage', '背包', 1), /越界/);
  assert.throws(() => bridge.listAddItem('stage', '不存在', 'x'), /找不到列表/);
});

test('EditorBridge：setSpriteProps / renameSprite', () => {
  const stage = makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 });
  const a = makeTarget('a', '角色A', { scripts: 0, blocksPerScript: 0 });
  const b = makeTarget('b', '角色B', { scripts: 0, blocksPerScript: 0 });
  const bridge = new EditorBridge(makeVm([stage, a, b]));

  const res = bridge.setSpriteProps('a', {
    x: 10,
    y: 20,
    size: 150,
    visible: false,
    rotationStyle: 'left-right',
    draggable: true,
    layerOrder: 'front'
  });
  assert.equal(res.ok, true);
  assert.equal(a.x, 10);
  assert.equal(a.y, 20);
  assert.equal(a.size, 150);
  assert.equal(a.visible, false);
  assert.equal(a.rotationStyle, 'left-right');
  assert.equal(a.draggable, true);
  assert.equal(a._front, true);
  assert.equal(bridge.setSpriteProps('a', { layerOrder: 'backward' }).changed.layerOrder, 'backward');
  assert.equal(a._layerDelta, -1);

  assert.throws(() => bridge.setSpriteProps('stage', { x: 1 }), /舞台/);
  assert.throws(() => bridge.setSpriteProps('a', { size: 0 }), /size/);
  assert.throws(() => bridge.setSpriteProps('a', {}), /至少需要/);

  assert.equal(bridge.renameSprite('b', '新名字').name, '新名字');
  assert.equal(b.name, '新名字');
  assert.throws(() => bridge.renameSprite('b', '角色A'), /已存在/);
  assert.throws(() => bridge.renameSprite('stage', 'x'), /不能重命名舞台/);
});

test('EditorBridge：exportSb3 返回文件信息并清理非法字符', async () => {
  const vm = makeVm([makeTarget('stage', 'Stage', { isStage: true, scripts: 0, blocksPerScript: 0 })]);
  const bridge = new EditorBridge(vm);
  const res = await bridge.exportSb3('我的项目');
  assert.equal(res.fileName, '我的项目.sb3');
  assert.equal(res.bytes, 9);
  assert.equal(res.downloaded, false);
  const res2 = await bridge.exportSb3('a/b:c.sb3');
  assert.equal(res2.fileName, 'a_b_c.sb3');
});
