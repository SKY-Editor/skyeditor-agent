import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import SnapshotStore from '../src/bridge/SnapshotStore.js';
import EditorBridge from '../src/bridge/EditorBridge.js';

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
    getName: () => name,
    x: 0,
    y: 0,
    direction: 90,
    size: 100,
    visible: true,
    currentCostume: 0,
    blocks: { _blocks: dict },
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
