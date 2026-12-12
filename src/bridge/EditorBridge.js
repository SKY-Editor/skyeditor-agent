/**
 * EditorBridge：封装 scratch-vm，向 AI 提供对 Scratch 项目的原生读取 / 快照能力。
 * 铁律：真实实现，禁止面向结果编程。
 *
 * 数据来源均为 scratch-vm 运行时原生结构：
 * - 积木树：target.blocks（BlockContainer 扁平字典，id -> block）
 * - 变量/列表：target.variables（Variable 含 type/value/isCloud）
 * - 造型/声音：target.sprite.costumes / target.sprite.sounds
 * - 舞台截图：vm.renderer.requestSnapshot
 * - 快照：vm.saveProjectSb3 / vm.loadProject
 */
import { BLOCK_SCHEMA, getZh } from './blockSchema.js';

// 输入槽提升排除集：这些输入槽虽在 schema.inputs 中，但其 shadow 必须是专用菜单块（menu），
// 禁止提升为 math_number/text。
// 注意：MESSAGE 是 looks_say/looks_think 等积木的文本输入槽（input_value），并非菜单，
// 必须允许提升为 text shadow，因此不在此集合中。
const MENU_INPUT_NAMES = new Set(['TO', 'TOWARDS', 'BROADCAST_INPUT', 'BROADCAST_OPTION', 'COSTUME', 'BACKDROP']);

// 通用内容槽兜底集：LLM 常把文本/数值内容写成 fields.TEXT / fields.MESSAGE 等"通用槽名"，
// 而标准积木（如 looks_say）的真实输入槽是 MESSAGE（input_value）。
// 当这些名字既不在积木 fields 也不在 inputs 时，若积木存在唯一候选输入槽，自动提升挂入；
// 保证空项目下标准积木也能用，避免「合法字段: []」误拒。
const GENERIC_CONTENT_NAMES = new Set(['TEXT', 'MESSAGE', 'NUM', 'VALUE', 'ITEM', 'QUESTION', 'ANSWER', 'SECS', 'STEPS', 'TIMES']);

import SnapshotStore from './SnapshotStore.js';

export default class EditorBridge {
  constructor(vm) {
    if (!vm) throw new Error('EditorBridge: vm 实例必传');
    this.vm = vm;
    // 项目内容缓存：captureProjectContent 写入完整序列化快照，
    // 读取类工具优先查缓存；任何写操作后通过 invalidateProjectCache 失效。
    this.projectCache = null;
    // 项目快照仓库（内存 LRU）：对外只暴露 snapshotId，快照本体不进模型上下文。
    this.snapshots = new SnapshotStore({ max: 10 });
  }

  /**
   * 完整获取当前项目内容（真实序列化 vm 运行时数据）并存入项目缓存。
   * 覆盖：全部角色/舞台的基本信息、完整积木字典、变量/列表/广播、造型、声音、扩展加载状态。
   * 供 LLM 工作流第一步调用，后续读取类工具直接查缓存。
   * @returns {object} 项目内容快照
   */
  captureProjectContent() {
    const runtime = this.getRuntime();
    const targets = runtime.targets || [];
    const extMgr = runtime.extensionManager || {};
    const loadedExts = [];
    if (extMgr._loadedExtensions instanceof Map) {
      for (const [id] of extMgr._loadedExtensions.entries()) loadedExts.push(id);
    } else if (extMgr._loadedExtensions) {
      loadedExts.push(...Object.keys(extMgr._loadedExtensions));
    }
    const snapshot = {
      capturedAt: Date.now(),
      source: 'runtime',
      extensionState: {
        loaded: loadedExts,
        builtin: Object.keys(extMgr.builtinExtensions || {})
      },
      targets: targets.map(t => this._serializeTarget(t))
    };
    this.projectCache = snapshot;
    // M0-04：返回摘要而不是全量序列化。
    // 完整积木字典只留在 projectCache（内存），避免数 MB JSON 进入模型上下文后被截断。
    return this._buildProjectSummary(snapshot, loadedExts);
  }

  /**
   * 由完整快照生成 ≤2KB 的项目摘要（M0-04）。
   * 只含：规模统计、角色清单、全局变量/列表、广播、扩展。
   * 积木细节一律不在此返回，由 getTargetScripts 按需读取。
   */
  _buildProjectSummary(snapshot, loadedExts) {
    const targets = snapshot.targets || [];
    const stage = targets.find(t => t.isStage) || null;
    const sprites = targets.filter(t => !t.isStage);
    const scriptCount = t => Object.values(t.blocks || {}).filter(b => b && b.topLevel).length;
    const variablesOf = t => (t.variables || []).filter(v => v.type !== 'list' && v.type !== 'broadcast_msg');
    const listsOf = t => (t.variables || []).filter(v => v.type === 'list');
    const broadcasts = stage
      ? (stage.variables || []).filter(v => v.type === 'broadcast_msg').map(v => ({ id: v.id, name: v.name }))
      : [];
    return {
      ok: true,
      capturedAt: snapshot.capturedAt,
      capturedAtText: new Date(snapshot.capturedAt).toLocaleString('zh-CN', { hour12: false }),
      project: {
        targets: targets.length,
        sprites: sprites.length,
        scripts: targets.reduce((n, t) => n + scriptCount(t), 0),
        blocks: targets.reduce((n, t) => n + (t.blocksCount || 0), 0),
        variables: targets.reduce((n, t) => n + variablesOf(t).length, 0),
        lists: targets.reduce((n, t) => n + listsOf(t).length, 0),
        costumes: targets.reduce((n, t) => n + (t.costumes || []).length, 0),
        sounds: targets.reduce((n, t) => n + (t.sounds || []).length, 0)
      },
      extensions: loadedExts,
      stage: stage
        ? {
            id: stage.id,
            name: stage.name,
            scripts: scriptCount(stage),
            blocks: stage.blocksCount,
            globalVariables: variablesOf(stage).map(v => ({ id: v.id, name: v.name, value: v.value })),
            globalLists: listsOf(stage).map(v => ({
              id: v.id,
              name: v.name,
              length: Array.isArray(v.value) ? v.value.length : 0
            })),
            costumes: (stage.costumes || []).length,
            sounds: (stage.sounds || []).length
          }
        : null,
      sprites: sprites.map(t => {
        // 角色多时只保留最小识别信息，坐标/造型/声音数量交给 getProjectOverview
        const item = {
          id: t.id,
          name: t.name,
          scripts: scriptCount(t),
          blocks: t.blocksCount || 0
        };
        if (sprites.length <= 20) item.localVariables = variablesOf(t).length;
        return item;
      }),
      broadcasts,
      note:
        '这是项目摘要：完整积木字典已存入项目缓存，不进入上下文。需要脚本细节用 getTargetScripts(targetId)；角色坐标/造型/声音清单用 getProjectOverview；变量用 getVariables；规模统计用 getProjectStats。'
    };
  }

  /** 项目规模统计（不含积木细节，M0-04）。 */
  getProjectStats() {
    const runtime = this.getRuntime();
    const extMgr = runtime.extensionManager || {};
    const extensions = [];
    if (extMgr._loadedExtensions instanceof Map) {
      for (const [id] of extMgr._loadedExtensions.entries()) extensions.push(id);
    } else if (extMgr._loadedExtensions) {
      extensions.push(...Object.keys(extMgr._loadedExtensions));
    }
    return { ok: true, ...this._projectStats(), extensions };
  }

  /** 返回项目内容缓存；缓存不存在时先即时捕获（惰性兜底）。 */
  getProjectContent() {
    if (!this.projectCache) {
      this.captureProjectContent();
    }
    return this.projectCache;
  }

  /** 写操作后调用：使项目内容缓存失效，下次读取自动重建。 */
  invalidateProjectCache() {
    this.projectCache = null;
  }

  /**
   * 序列化单个 target 为可安全 JSON 化的纯数据快照。
   * 积木字典做深拷贝，保证缓存与运行时对象互不影响。
   */
  _serializeTarget(target) {
    const blocks = target.blocks;
    let blocksDict = {};
    if (blocks && blocks._blocks) {
      try {
        blocksDict = JSON.parse(JSON.stringify(blocks._blocks));
      } catch (e) {
        blocksDict = {};
      }
    }
    return {
      id: target.id,
      name: target.getName ? target.getName() : (target.name || ''),
      isStage: !!target.isStage,
      x: target.x,
      y: target.y,
      direction: target.direction,
      size: target.size,
      visible: !!target.visible,
      currentCostume: target.currentCostume,
      blocks: blocksDict,
      blocksCount: blocks ? Object.keys(blocks._blocks || {}).length : 0,
      variables: Object.values(target.variables || {}).map(v => ({
        id: v.id,
        name: v.name,
        type: v.type,
        value: v.value,
        isCloud: !!v.isCloud
      })),
      costumes: ((target.sprite && target.sprite.costumes) || []).map(c => ({
        name: c.name,
        assetId: c.assetId,
        dataFormat: c.asset ? c.asset.dataFormat : null,
        bitmapResolution: c.bitmapResolution || 1,
        rotationCenterX: c.rotationCenterX,
        rotationCenterY: c.rotationCenterY
      })),
      sounds: ((target.sprite && target.sprite.sounds) || []).map(s => ({
        name: s.name,
        assetId: s.assetId,
        dataFormat: s.asset ? s.asset.dataFormat : null,
        rate: s.rate
      }))
    };
  }

  getRuntime() {
    return this.vm.runtime;
  }

  getTargetById(targetId) {
    const targets = this.getRuntime().targets || [];
    return targets.find(t => t.id === targetId) || null;
  }

  /**
   * 惰性包装 Blockly.Procedures.flyoutCategory：
   * 让自制积木分类每次重建调用块时，为参数槽注入参数名 shadow 文本
   * （官方默认只生成空 text shadow，视觉上不直观且部分魔改版渲染为 ???）。
   * 仅在 addCustomBlock/refreshToolbox 路径触发，避免页面加载期竞态。
   */
  ensureProcedureFlyoutPatch() {
    if (typeof Blockly === 'undefined' || !Blockly.Procedures ||
        !Blockly.Procedures.flyoutCategory || this._flyoutPatched) return;
    const orig = Blockly.Procedures.flyoutCategory;
    if (orig.__skypatched) {
      this._flyoutPatched = true;
      return;
    }
    const self = this;
    const patched = function (workspace) {
      const xmlList = orig.call(this, workspace);
      try {
        self.injectProcedureArgNames(xmlList, workspace);
      } catch (e) {
        // 注入失败不阻断 flyout 生成，保留官方空槽表现
      }
      return xmlList;
    };
    patched.__skypatched = true;
    Blockly.Procedures.flyoutCategory = patched;
    this._flyoutPatched = true;
  }

  /**
   * 给 flyoutCategory 产出的 procedures_call XML 注入参数名 shadow。
   * 对 %s 参数：text shadow + TEXT=参数名；对 %n 参数：math_number shadow + NUM=1；
   * %b 参数（布尔）无 shadow，保持空连接槽（与官方一致）。
   * 参数名来源优先 Blockly workspace 的 prototype 块（mutationToDom），
   * 回退到 vm 数据树（procedures_prototype.mutation）。
   */
  /**
   * 收集 proccode -> 参数列表（{id, name}[]）。
   * 来源优先 Blockly workspace 的 prototype 块（mutationToDom），
   * 回退到 vm 数据树（procedures_prototype.mutation）。
   */
  buildArgMap(workspace) {
    const argMap = {};
    if (workspace && typeof workspace.getAllBlocks === 'function') {
      for (const b of workspace.getAllBlocks()) {
        if (!b || b.type !== 'procedures_prototype') continue;
        let proc = null;
        if (typeof b.getProcCode === 'function') proc = b.getProcCode();
        if (!proc) continue;
        let names = [], ids = [];
        if (typeof b.mutationToDom === 'function') {
          try {
            const m = b.mutationToDom(false);
            if (m) {
              names = JSON.parse(m.getAttribute('argumentnames') || '[]');
              ids = JSON.parse(m.getAttribute('argumentids') || '[]');
            }
          } catch (e) { /* fallthrough */ }
        }
        if (!ids.length && Array.isArray(b.displayNames_)) {
          names = b.displayNames_;
        }
        argMap[proc] = ids.map((id, i) => ({ id, name: names[i] || '' }));
      }
    }
    if (Object.keys(argMap).length === 0 && this.vm && this.vm.runtime) {
      for (const t of (this.vm.runtime.targets || [])) {
        const dict = (t.blocks && t.blocks._blocks) || {};
        for (const blk of Object.values(dict)) {
          if (!blk || blk.opcode !== 'procedures_prototype') continue;
          const mut = blk.mutation || {};
          try {
            const ids = JSON.parse(mut.argumentids || '[]');
            const names = JSON.parse(mut.argumentnames || '[]');
            argMap[mut.proccode] = ids.map((id, i) => ({ id, name: names[i] || '' }));
          } catch (e) { /* skip */ }
        }
      }
    }
    return argMap;
  }

  injectProcedureArgNames(xmlList, workspace) {
    if (typeof document === 'undefined' || !xmlList || xmlList.length === 0) return;
    // 1) 收集 proccode -> args
    const argMap = this.buildArgMap(workspace);
    if (Object.keys(argMap).length === 0) return;
    // 2) 遍历 flyout XML 中的 procedures_call
    for (const blockEl of xmlList) {
      if (!blockEl || blockEl.tagName !== 'block') continue;
      if (blockEl.getAttribute('type') !== 'procedures_call') continue;
      let procCode = null;
      for (let i = 0; i < blockEl.childNodes.length; i++) {
        const child = blockEl.childNodes[i];
        if (child && child.tagName === 'mutation') {
          procCode = child.getAttribute('proccode');
          break;
        }
      }
      if (!procCode) continue;
      const args = argMap[procCode];
      if (!args || args.length === 0) continue;
      // 3) 按 proccode 占位顺序推断参数类型（%s/%n/%b）
      const types = [];
      const re = /%([nbs])/g;
      let m;
      while ((m = re.exec(procCode)) !== null) types.push(m[1]);
      args.forEach((arg, i) => {
        const t = types[i] || 's';
        if (t === 'b') return;
        const valueName = arg.id;
        // 官方 flyoutCategory 对 %s/%n 参数会预生成 <value name=argId><shadow><field/></shadow></value>（field 文本为空），
        // 若直接 appendChild 追加第二个同名 value，渲染时只认官方第一个，参数名依旧为空。
        // 因此先查找同名 value：存在则就地填充其 shadow 的 field 文本，不存在才新建。
        let existing = null;
        for (let j = 0; j < blockEl.childNodes.length; j++) {
          const nd = blockEl.childNodes[j];
          if (nd && nd.tagName === 'value' && nd.getAttribute('name') === valueName) {
            existing = nd;
            break;
          }
        }
        if (existing) {
          let shadow = null;
          for (let j = 0; j < existing.childNodes.length; j++) {
            const nd = existing.childNodes[j];
            if (nd && nd.tagName === 'shadow') { shadow = nd; break; }
          }
          if (!shadow) {
            shadow = document.createElement('shadow');
            shadow.setAttribute('type', t === 'n' ? 'math_number' : 'text');
            existing.appendChild(shadow);
          }
          const fieldName = t === 'n' ? 'NUM' : 'TEXT';
          let f = null;
          for (let j = 0; j < shadow.childNodes.length; j++) {
            const nd = shadow.childNodes[j];
            if (nd && nd.tagName === 'field' && nd.getAttribute('name') === fieldName) { f = nd; break; }
          }
          if (!f) {
            f = document.createElement('field');
            f.setAttribute('name', fieldName);
            shadow.appendChild(f);
          }
          f.textContent = t === 'n' ? '1' : arg.name;
          return;
        }
        const value = document.createElement('value');
        value.setAttribute('name', arg.id);
        const shadow = document.createElement('shadow');
        if (t === 'n') {
          shadow.setAttribute('type', 'math_number');
          const f = document.createElement('field');
          f.setAttribute('name', 'NUM');
          f.appendChild(document.createTextNode('1'));
          shadow.appendChild(f);
        } else {
          shadow.setAttribute('type', 'text');
          const f = document.createElement('field');
          f.setAttribute('name', 'TEXT');
          f.appendChild(document.createTextNode(arg.name));
          shadow.appendChild(f);
        }
        value.appendChild(shadow);
        blockEl.appendChild(value);
      });
    }
  }

  /**
   * 包装当前主工作区 flyout 对象的 show 方法（对象实例级，绕开全局命名空间/实例不确定问题）：
   * flyout 每次显示后，对已渲染的 procedures_call 块就地填充参数名 shadow 文本。
   */
  ensureFlyoutShowPatch() {
    let ws = (typeof window !== 'undefined') &&
      window.AddonHooks && window.AddonHooks.blocklyWorkspace;
    if (!ws && typeof Blockly !== 'undefined' && Blockly.getMainWorkspace) {
      ws = Blockly.getMainWorkspace();
    }
    if (!ws && typeof ScratchBlocks !== 'undefined' && ScratchBlocks.getMainWorkspace) {
      ws = ScratchBlocks.getMainWorkspace();
    }
    if (!ws || typeof ws.getFlyout !== 'function') return;
    const flyout = ws.getFlyout();
    if (!flyout || typeof flyout.show !== 'function' || flyout.__skyArgShowPatched) return;
    const self = this;
    const origShow = flyout.show.bind(flyout);
    flyout.show = function (...args) {
      const ret = origShow(...args);
      try { self.injectArgNamesIntoRenderedFlyout(ws); } catch (e) { /* 注入失败不影响显示 */ }
      return ret;
    };
    flyout.__skyArgShowPatched = true;
  }

  /**
   * 对 flyout 中已渲染的 procedures_call 块，按 argMap 就地填充参数名 shadow 文本
   * （setFieldValue 直接作用于已渲染块，不依赖 flyoutCategory/XML 生成路径）。
   */
  injectArgNamesIntoRenderedFlyout(ws) {
    if (!ws) return 0;
    const argMap = this.buildArgMap(ws);
    if (Object.keys(argMap).length === 0) return 0;
    const flyout = typeof ws.getFlyout === 'function' ? ws.getFlyout() : null;
    if (!flyout || typeof flyout.getWorkspace !== 'function') return 0;
    const fws = flyout.getWorkspace();
    const blocks = fws && typeof fws.getTopBlocks === 'function' ? fws.getTopBlocks(false) : [];
    let injected = 0;
    for (const b of blocks) {
      if (!b || b.type !== 'procedures_call') continue;
      let proc = null;
      if (typeof b.getProcCode === 'function') proc = b.getProcCode();
      if (!proc && typeof b.mutationToDom === 'function') {
        try {
          const m = b.mutationToDom(false);
          if (m) proc = m.getAttribute('proccode');
        } catch (e) { /* skip */ }
      }
      const args = proc ? argMap[proc] : null;
      if (!args || !args.length) continue;
      for (const arg of args) {
        if (!arg.id || typeof b.getInput !== 'function') continue;
        const input = b.getInput(arg.id);
        if (!input || !input.connection || typeof input.connection.targetBlock !== 'function') continue;
        const target = input.connection.targetBlock();
        if (!target || typeof target.getField !== 'function') continue;
        const f = target.getField('TEXT');
        const fn = target.getField('NUM');
        if (f) { f.setValue(arg.name); injected++; }
        else if (fn) { fn.setValue('1'); injected++; }
      }
    }
    return injected;
  }

  /**
   * 刷新 Blockly 动态分类（自制积木/变量/列表）。
   * vm 数据侧变更不会自动触发 Blockly toolbox 重建，
   * 官方入口是 Toolbox.refreshSelection() -> showAll_() -> 重新调用 categoryCallback。
   * workspace 优先取 addon 钩子，否则回退到 Blockly.getMainWorkspace()。
   */
  refreshToolbox() {
    this.ensureProcedureFlyoutPatch();
    this.ensureFlyoutShowPatch();
    try {
      let ws = (typeof window !== 'undefined') &&
        window.AddonHooks && window.AddonHooks.blocklyWorkspace;
      if (!ws && typeof Blockly !== 'undefined' && Blockly.getMainWorkspace) {
        ws = Blockly.getMainWorkspace();
      }
      if (ws && ws.toolbox_ && typeof ws.toolbox_.refreshSelection === 'function') {
        ws.toolbox_.refreshSelection();
      }
    } catch (e) {
      // 刷新失败不影响数据层结果，仅记录
    }
  }

  /**
   * 项目概览：舞台 + 全部角色 + 各自的脚本数/变量/列表/造型/声音清单。
   */
  getProjectOverview() {
    // 项目内容缓存优先：captureProjectContent 后读取类工具直接查缓存
    const editing = this.vm.editingTarget;
    const editingId = editing ? editing.id : null;
    if (this.projectCache) {
      const overview = {
        stage: null,
        sprites: [],
        totalBlocks: 0,
        fromCache: true,
        capturedAt: this.projectCache.capturedAt,
        currentEditingTargetId: editingId
      };
      for (const t of this.projectCache.targets) {
        const scripts = t.blocks ? this.buildScripts({ _blocks: t.blocks }) : [];
        const allVars = t.variables || [];
        const desc = {
          id: t.id,
          name: t.name,
          isStage: t.isStage,
          blocksCount: t.blocksCount,
          scriptCount: scripts.length,
          variables: allVars.filter(v => v.type !== 'list').map(v => ({ id: v.id, name: v.name, value: v.value, isCloud: !!v.isCloud })),
          lists: allVars.filter(v => v.type === 'list').map(v => ({ id: v.id, name: v.name, value: Array.isArray(v.value) ? v.value : [] })),
          costumes: t.costumes,
          sounds: t.sounds
        };
        overview.totalBlocks += desc.blocksCount;
        if (t.isStage) {
          overview.stage = desc;
        } else {
          overview.sprites.push(desc);
        }
      }
      return overview;
    }
    const targets = this.getRuntime().targets || [];
    const overview = {
      stage: null,
      sprites: [],
      totalBlocks: 0,
      currentEditingTargetId: editingId
    };
    for (const target of targets) {
      const desc = this.describeTarget(target);
      overview.totalBlocks += desc.blocksCount;
      if (target.isStage) {
        overview.stage = desc;
      } else {
        overview.sprites.push(desc);
      }
    }
    return overview;
  }

  describeTarget(target) {
    const blocks = target.blocks;
    const scripts = blocks ? this.buildScripts(blocks) : [];
    const allVars = Object.values(target.variables || {});
    const variables = allVars
      .filter(v => v.type !== 'list')
      .map(v => ({ id: v.id, name: v.name, value: v.value, isCloud: !!v.isCloud }));
    const lists = allVars
      .filter(v => v.type === 'list')
      .map(v => ({ id: v.id, name: v.name, value: Array.isArray(v.value) ? v.value : [] }));
    const costumes = ((target.sprite && target.sprite.costumes) || []).map(c => ({
      name: c.name,
      assetId: c.assetId,
      dataFormat: c.asset ? c.asset.dataFormat : null,
      bitmapResolution: c.bitmapResolution || 1
    }));
    const sounds = ((target.sprite && target.sprite.sounds) || []).map(s => ({
      name: s.name,
      assetId: s.assetId,
      dataFormat: s.asset ? s.asset.dataFormat : null,
      rate: s.rate
    }));
    return {
      id: target.id,
      name: target.getName ? target.getName() : (target.name || ''),
      isStage: !!target.isStage,
      blocksCount: blocks ? Object.keys(blocks._blocks || {}).length : 0,
      scriptCount: scripts.length,
      variables,
      lists,
      costumes,
      sounds
    };
  }

  /** 将 BlockContainer 组织成脚本树（topLevel 根 → next / inputs 链） */
  buildScripts(blocks) {
    const dict = blocks._blocks || {};
    const roots = Object.values(dict).filter(b => b.topLevel && !b.shadow);
    const scripts = [];
    for (const root of roots) {
      const chain = this.buildChain(dict, root.id, new Set());
      if (chain) scripts.push(chain);
    }
    return scripts;
  }

  buildChain(dict, id, seen) {
    if (!id || seen.has(id)) return null;
    const b = dict[id];
    if (!b) return null;
    seen.add(id);
    const node = {
      id,
      opcode: b.opcode,
      shadow: !!b.shadow
    };
    if (b.fields) {
      node.fields = {};
      for (const [k, v] of Object.entries(b.fields)) {
        node.fields[k] = Array.isArray(v) ? (v[0] !== undefined ? v[0] : '') : v;
      }
    }
    if (b.mutation) {
      node.mutation = typeof b.mutation === 'string'
        ? b.mutation
        : (b.mutation.toXML ? b.mutation.toXML() : JSON.stringify(b.mutation));
    }
    if (b.inputs) {
      node.inputs = {};
      for (const [name, inp] of Object.entries(b.inputs)) {
        if (inp && inp.block) {
          const child = this.buildChain(dict, inp.block, seen);
          if (child) node.inputs[name] = child;
        }
      }
    }
    if (b.next) {
      const nextNode = this.buildChain(dict, b.next, seen);
      if (nextNode) node.next = nextNode;
    }
    return node;
  }

  /**
   * 读取指定角色的积木脚本。
   * mode='overview'：只返回每个脚本的根 opcode 与积木数量（token 友好）
   * mode='full'：返回完整积木树
   */
  getTargetScripts(targetId, mode = 'overview') {
    // 缓存优先：用捕获时的完整积木字典构建脚本树
    if (this.projectCache) {
      const cached = this.projectCache.targets.find(t => t.id === targetId);
      if (cached) {
        const scripts = this.buildScripts({ _blocks: cached.blocks });
        if (mode === 'overview') {
          return scripts.map(s => ({ rootId: s.id, rootOpcode: s.opcode, blocks: countChain(s), fromCache: true }));
        }
        return { targetId, name: cached.name, fromCache: true, scripts };
      }
      throw new Error(`找不到角色: ${targetId}`);
    }
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    const scripts = this.buildScripts(target.blocks);
    if (mode === 'overview') {
      return scripts.map(s => ({ rootId: s.id, rootOpcode: s.opcode, blocks: countChain(s) }));
    }
    return scripts;
  }

  /** 变量/列表实时值（缓存存在时优先查缓存，写操作后缓存自动失效重建） */
  getVariables(targetId) {
    if (this.projectCache) {
      const cached = this.projectCache.targets.find(t => t.id === targetId);
      if (cached) {
        return cached.variables.map(v => ({
          id: v.id,
          name: v.name,
          type: v.type,
          value: v.value,
          isCloud: !!v.isCloud,
          fromCache: true
        }));
      }
      throw new Error(`找不到角色: ${targetId}`);
    }
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    return Object.values(target.variables || {}).map(v => ({
      id: v.id,
      name: v.name,
      type: v.type,
      value: v.value,
      isCloud: !!v.isCloud
    }));
  }

  /** 造型清单（缓存存在时优先查缓存） */
  getCostumes(targetId) {
    if (this.projectCache) {
      const cached = this.projectCache.targets.find(t => t.id === targetId);
      if (cached) {
        return cached.costumes.map(c => ({
          name: c.name,
          assetId: c.assetId,
          dataFormat: c.dataFormat,
          bitmapResolution: c.bitmapResolution || 1,
          rotationCenterX: c.rotationCenterX,
          rotationCenterY: c.rotationCenterY,
          fromCache: true
        }));
      }
      throw new Error(`找不到角色: ${targetId}`);
    }
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    return ((target.sprite && target.sprite.costumes) || []).map(c => ({
      name: c.name,
      assetId: c.assetId,
      dataFormat: c.asset ? c.asset.dataFormat : null,
      bitmapResolution: c.bitmapResolution || 1,
      rotationCenterX: c.rotationCenterX,
      rotationCenterY: c.rotationCenterY
    }));
  }

  /** 读取角色声音资源清单（名称/格式/采样率等）。 */
  getSounds(targetId) {
    if (this.projectCache) {
      const cached = this.projectCache.targets.find(t => t.id === targetId);
      if (cached) {
        return cached.sounds.map(s => ({
          name: s.name,
          assetId: s.assetId,
          dataFormat: s.dataFormat,
          rate: s.rate,
          fromCache: true
        }));
      }
      throw new Error(`找不到角色: ${targetId}`);
    }
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    return ((target.sprite && target.sprite.sounds) || []).map(s => ({
      name: s.name,
      assetId: s.assetId,
      dataFormat: s.asset ? s.asset.dataFormat : null,
      rate: s.rate
    }));
  }

  /** 舞台实时截图（PNG dataURL） */
  captureStage() {
    return new Promise((resolve, reject) => {
      const renderer = this.vm.renderer;
      if (!renderer || typeof renderer.requestSnapshot !== 'function') {
        reject(new Error('renderer.requestSnapshot 不可用'));
        return;
      }
      renderer.requestSnapshot(dataURL => resolve(dataURL));
    });
  }

  /**
   * 创建项目快照（M0-03 修复）。
   * 旧实现直接返回 Blob，经工具层 JSON.stringify 后变成 "{}"，导致回滚必然失败。
   * 现在快照本体存入 SnapshotStore，只返回可安全进上下文的元信息。
   * @param {string} [label] 快照名称（便于用户识别）
   * @param {string} [source] 'manual'（默认）/ 'auto'（写操作前自动创建）
   * @returns {Promise<object>} { ok, snapshotId, bytes, label, createdAt, createdAtText, stats }
   */
  async createSnapshot(label, source = 'manual') {
    const stats = this._projectStats();
    let blob;
    try {
      blob = await this.vm.saveProjectSb3();
    } catch (e) {
      throw new Error(`创建快照失败：${(e && e.message) || e}`);
    }
    const defaultLabel = `快照 ${new Date().toLocaleString('zh-CN', { hour12: false })}`;
    return {
      ok: true,
      ...this.snapshots.create(blob, {
        label: label || defaultLabel,
        source,
        stats
      })
    };
  }

  /**
   * 回滚快照（M0-03 修复）。
   * @param {string} snapshotId 来自 createSnapshot / listSnapshots
   * 兼容：旧调用可能直接传 Blob（内部迁移期），但模型侧只允许传 id。
   */
  async restoreSnapshot(snapshotId) {
    let blob = null;
    let restoredFrom = '';
    if (typeof snapshotId === 'string' && snapshotId) {
      blob = this.snapshots.get(snapshotId);
      if (!blob) {
        throw new Error(
          `找不到快照：${snapshotId}（可能已被 LRU 淘汰或页面刷新后失效，可用 listSnapshots 查看当前可用快照）`
        );
      }
      restoredFrom = snapshotId;
    } else if (snapshotId && typeof snapshotId === 'object') {
      // 兼容旧版本：直接给 Blob
      blob = snapshotId;
      restoredFrom = 'inline-blob';
    }
    if (!blob) throw new Error('restoreSnapshot 需要 snapshotId（来自 createSnapshot / listSnapshots）');

    let backup = null;
    try {
      backup = await this.vm.saveProjectSb3();
    } catch (e) {
      // 备份失败，继续尝试直接回滚
    }
    try {
      await this.vm.loadProject(blob);
      this.invalidateProjectCache();
      return { ok: true, restoredFrom };
    } catch (e) {
      if (backup) {
        try {
          await this.vm.loadProject(backup);
        } catch (e2) {
          // 恢复失败：保持当前状态，向上抛错让工具层如实转述
        }
      }
      this.invalidateProjectCache();
      throw new Error(`回滚失败：${(e && e.message) || e}`);
    }
  }

  /** 列出当前可用快照（仅元信息）。 */
  listSnapshots() {
    return {
      ok: true,
      count: this.snapshots.size,
      max: this.snapshots.max,
      snapshots: this.snapshots.list()
    };
  }

  /** 删除指定快照。 */
  deleteSnapshot(snapshotId) {
    const ok = this.snapshots.delete(snapshotId);
    if (!ok) throw new Error(`找不到快照：${snapshotId}`);
    return { ok: true, snapshotId, count: this.snapshots.size };
  }

  /** 导出快照元信息（真正下载由 UI 调 downloadSnapshot，避免模型误触发浏览器下载）。 */
  exportSnapshot(snapshotId) {
    const blob = this.snapshots.get(snapshotId);
    if (!blob) throw new Error(`找不到快照：${snapshotId}`);
    return {
      ok: true,
      snapshotId,
      bytes: typeof blob.size === 'number' ? blob.size : 0,
      mimeType: blob.type || 'application/x.scratch.sb3',
      fileName: `sky-project-${snapshotId}.sb3`,
      hint: '已准备导出信息；用户可在快照列表中点击下载'
    };
  }

  /** UI 专用：触发浏览器下载快照（不暴露给模型工具）。 */
  downloadSnapshot(snapshotId) {
    const blob = this.snapshots.get(snapshotId);
    if (!blob) throw new Error(`找不到快照：${snapshotId}`);
    if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      throw new Error('当前环境不支持下载');
    }
    const fileName = `sky-project-${snapshotId}.sb3`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { ok: true, snapshotId, fileName, bytes: blob.size };
  }

  /**
   * 导出当前项目为 .sb3 并触发浏览器下载（M1-24）。
   * 无 document 环境（单测/Node）只返回文件信息，downloaded=false。
   */
  async exportSb3(fileName = 'sky-project') {
    if (!this.vm || typeof this.vm.saveProjectSb3 !== 'function') {
      throw new Error('当前 vm 不支持 saveProjectSb3');
    }
    const blob = await this.vm.saveProjectSb3();
    const safe = String(fileName || 'sky-project').replace(/[\\/:*?"<>|]/g, '_').trim() || 'sky-project';
    const finalName = safe.toLowerCase().endsWith('.sb3') ? safe : `${safe}.sb3`;
    let downloaded = false;
    if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = finalName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      downloaded = true;
    }
    return { ok: true, fileName: finalName, bytes: blob.size, downloaded };
  }

  /** 项目规模统计（快照元信息与项目摘要共用）。 */
  _projectStats() {
    const targets = this.getRuntime().targets || [];
    let scripts = 0;
    let blocks = 0;
    let variables = 0;
    let costumes = 0;
    let sounds = 0;
    targets.forEach(t => {
      const dict = (t.blocks && t.blocks._blocks) || {};
      const ids = Object.keys(dict);
      blocks += ids.length;
      scripts += ids.filter(id => dict[id] && dict[id].topLevel).length;
      variables += Object.keys(t.variables || {}).length;
      costumes += ((t.sprite && t.sprite.costumes) || []).length;
      sounds += ((t.sprite && t.sprite.sounds) || []).length;
    });
    return {
      targets: targets.length,
      sprites: Math.max(0, targets.length - 1),
      scripts,
      blocks,
      variables,
      costumes,
      sounds
    };
  }

  // ============================================================
  // M1-B：运行验证闭环（绿旗 / 停止 / 等待 / 运行时错误 / 变量断言）
  // 铁律：只调用 scratch-vm 官方接口，不改动执行引擎行为。
  // ============================================================

  /** 挂载运行时错误采集（幂等）。 */
  _ensureRuntimeErrorHooks() {
    const runtime = this.getRuntime();
    if (!runtime) return;
    if (!Array.isArray(this._runtimeErrors)) this._runtimeErrors = [];
    if (runtime.__skyErrorHooked) return;
    runtime.__skyErrorHooked = true;
    const push = (type, error, target) => {
      const message = error && (error.message || String(error));
      this._runtimeErrors.push({
        type,
        message: message || '未知错误',
        stack: error && error.stack ? String(error.stack).slice(0, 1200) : '',
        targetId: target && target.id ? target.id : null,
        targetName: target && typeof target.getName === 'function' ? target.getName() : null,
        at: Date.now(),
        atText: new Date().toLocaleTimeString('zh-CN', { hour12: false })
      });
      if (this._runtimeErrors.length > 20) this._runtimeErrors.shift();
    };
    if (typeof runtime.on === 'function') {
      runtime.on('COMPILE_ERROR', (target, error) => push('compile', error, target));
      runtime.on('STOP_FOR_TARGET', (target, exception) => {
        if (exception) push('thread', exception, target);
      });
    }
    // 兜底：包装 _step 捕获未被事件透出的异常（保持原异常继续抛出，不吞错）
    if (typeof runtime._step === 'function') {
      const orig = runtime._step.bind(runtime);
      runtime._step = (...args) => {
        try {
          return orig(...args);
        } catch (e) {
          push('step', e, null);
          throw e;
        }
      };
    }
  }

  /** 启动项目（绿旗）。 */
  startProject() {
    this._ensureRuntimeErrorHooks();
    if (!this.vm || typeof this.vm.greenFlag !== 'function') {
      throw new Error('当前 vm 不支持 greenFlag');
    }
    this.vm.greenFlag();
    const runtime = this.getRuntime();
    return {
      ok: true,
      running: true,
      threads: (runtime.threads || []).length,
      startedAt: Date.now()
    };
  }

  /** 停止项目（停止全部）。 */
  stopProject() {
    const runtime = this.getRuntime();
    if (this.vm && typeof this.vm.stopAll === 'function') {
      this.vm.stopAll();
    } else if (runtime && typeof runtime.stopAll === 'function') {
      runtime.stopAll();
    } else {
      throw new Error('当前 vm 不支持 stopAll');
    }
    return { ok: true, running: false, threads: (runtime.threads || []).length };
  }

  /**
   * 等待运行时。
   * @param {number} ms 最长等待毫秒（默认 1000，上限 10000）
   * @param {object} [options] { untilIdle: true 时等到没有活跃线程或超时 }
   */
  async waitRuntime(ms = 1000, options = {}) {
    const total = Math.min(10000, Math.max(0, Number(ms) || 0));
    const untilIdle = !!options.untilIdle;
    const start = Date.now();
    if (!untilIdle) {
      await new Promise(resolve => setTimeout(resolve, total));
    } else {
      const deadline = start + total;
      while (Date.now() < deadline) {
        if (((this.getRuntime().threads) || []).length === 0) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    const waited = Date.now() - start;
    const threads = (this.getRuntime().threads || []).length;
    return { ok: true, waited, threads, running: threads > 0 };
  }

  /** 读取最近运行时错误（环形缓冲，最多 20 条，返回最近 10 条）。 */
  getRuntimeErrors() {
    this._ensureRuntimeErrorHooks();
    return {
      ok: true,
      count: this._runtimeErrors.length,
      errors: this._runtimeErrors.slice(-10).reverse(),
      running: ((this.getRuntime().threads) || []).length > 0
    };
  }

  /**
   * 断言变量/列表的实时值（M1-09）。
   * @param {string} targetId 角色 id（舞台用舞台 id）
   * @param {string} name 变量/列表名
   * @param {'=='|'!='|'>'|'<'|'>='|'<='|'contains'|'length=='} op
   * @param {*} expected
   */
  assertVariable(targetId, name, op = '==', expected) {
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色：${targetId}`);
    const variables = Object.values(target.variables || {});
    const variable = variables.find(v => v.name === String(name));
    if (!variable) {
      const names = variables.map(v => v.name).slice(0, 20);
      throw new Error(`角色「${target.getName()}」上找不到变量/列表：${name}（现有：${names.join('、') || '无'}）`);
    }
    const actual = variable.value;
    const isList = Array.isArray(actual);
    const aText = String(actual);
    const eText = String(expected);
    const aNum = Number(actual);
    const eNum = Number(expected);
    const numeric =
      aText.trim() !== '' && eText.trim() !== '' && !Number.isNaN(aNum) && !Number.isNaN(eNum);
    let pass = false;
    switch (op) {
      case '==':
        pass = numeric ? aNum === eNum : aText === eText;
        break;
      case '!=':
        pass = numeric ? aNum !== eNum : aText !== eText;
        break;
      case '>':
        pass = numeric && aNum > eNum;
        break;
      case '<':
        pass = numeric && aNum < eNum;
        break;
      case '>=':
        pass = numeric && aNum >= eNum;
        break;
      case '<=':
        pass = numeric && aNum <= eNum;
        break;
      case 'contains':
        pass = isList ? actual.map(String).includes(eText) : aText.includes(eText);
        break;
      case 'length==':
        pass = isList && actual.length === Number(expected);
        break;
      default:
        throw new Error(`不支持的比较符：${op}（可用 ==、!=、>、<、>=、<=、contains、length==）`);
    }
    return {
      ok: true,
      pass,
      targetId: target.id,
      targetName: target.getName ? target.getName() : target.name,
      variable: { id: variable.id, name: variable.name, type: variable.type || '' },
      op,
      expected,
      actual,
      ...(isList ? { length: actual.length } : {})
    };
  }

  // ============================================================
  // M2：完整底层能力（真实写操作 + 舞台识别 + 扩展管理）
  // 铁律：全部走 scratch-vm 原生结构，修改后通过官方事件刷新 UI。
  // ============================================================

  /**
   * 舞台实时状态（用于 AI 真正"看见"舞台）：
   * 返回舞台与全部角色的变量/列表实时值、角色可见性/坐标等运行时信息。
   * 舞台截图请单独调用 captureStage（dataURL 体积大，避免污染文本上下文）。
   */
  getStageState() {
    const runtime = this.getRuntime();
    const targets = runtime.targets || [];
    const state = {
      stage: null,
      sprites: [],
      tickCount: runtime.tickCount || 0,
      frameLoop: runtime.frameLoop ? 'active' : 'stopped'
    };
    for (const target of targets) {
      const s = {
        id: target.id,
        name: target.getName ? target.getName() : (target.name || ''),
        isStage: !!target.isStage,
        visible: !!target.visible,
        x: target.x,
        y: target.y,
        direction: target.direction,
        size: target.size,
        costume: target.currentCostume,
        costumeCount: ((target.sprite && target.sprite.costumes) || []).length,
        variables: [],
        lists: []
      };
      const allVars = Object.values(target.variables || {});
      for (const v of allVars) {
        if (v.type === 'list') {
          s.lists.push({ id: v.id, name: v.name, value: Array.isArray(v.value) ? v.value : [] });
        } else {
          s.variables.push({ id: v.id, name: v.name, value: v.value, isCloud: !!v.isCloud });
        }
      }
      if (target.isStage) {
        state.stage = s;
      } else {
        state.sprites.push(s);
      }
    }
    return state;
  }

  /**
   * 修改积木字段值（如"说 Hello"的 TEXT、"将 x 设为 10"的 VALUE、下拉菜单项）。
   * fieldId 可选：VARIABLE/LIST/BROADCAST_OPTION 等带 id 的字段需要同时写 id。
   * 修改后触发 workspaceUpdate，Blockly 工作区自动刷新。
   */
  setBlockField(targetId, blockId, fieldName, value, fieldId) {
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    const block = target.blocks._blocks[blockId];
    if (!block) throw new Error(`找不到积木: ${blockId}`);
    if (!block.fields || !block.fields[fieldName]) {
      throw new Error(`积木 ${block.opcode} 没有字段 ${fieldName}`);
    }
    target.blocks.changeBlock({
      id: blockId,
      element: 'field',
      name: fieldName,
      value,
      ...(fieldId !== undefined ? { id: fieldId } : {})
    });
    // 字段变化会改变 proccode/参数等，重置缓存保持分类与读取一致
    target.blocks.resetCache();
    this.vm.emitWorkspaceUpdate();
    this.refreshToolbox();
    this.invalidateProjectCache();
    return { ok: true, opcode: block.opcode, field: fieldName, value };
  }

  /**
   * 修改积木 mutation（如切换自定义积木 warp / 返回类型 / 参数结构）。
   * patch 为要合并进 mutation 的键值（proccode/argumentids/argumentnames/argumentdefaults/warp/returnType 等）。
   */
  setBlockMutation(targetId, blockId, patch) {
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    const block = target.blocks._blocks[blockId];
    if (!block) throw new Error(`找不到积木: ${blockId}`);
    if (!block.mutation) block.mutation = { tagName: 'mutation', children: [] };
    const merged = Object.assign({}, block.mutation, patch);
    merged.tagName = 'mutation';
    if (!merged.children) merged.children = [];
    target.blocks.changeBlock({
      id: blockId,
      element: 'mutation',
      value: merged
    });
    this.vm.emitWorkspaceUpdate();
    this.invalidateProjectCache();
    return { ok: true, opcode: block.opcode, mutation: merged };
  }

  /**
   * 批量创建积木（写积木核心能力）。
   * blocks: [{ id?, opcode, topLevel?, shadow?, parent?, next?, inputs?, fields?, mutation? }]
   * - id 可随意命名，工具内部统一映射为唯一 id 并重写 parent/next/inputs[].block 引用；
   * - topLevel 缺省 false；inputs 格式 { 名称: { name, block: <id或null>, shadow: <id或null> } }；
   * - 支持任意扩展 opcode（即插即用，无需维护翻译规则）。
   */
  // ============================================================
  // 积木校验（addBlocks 写入前的真实数据校验，防红色异常块与坏数据）
  // 数据来源：
  //  - 官方静态白名单 src/bridge/blockSchema.js（提取自 scratch-blocks 源码定义）
  //  - vm.runtime.getBlocksJSON()（已加载扩展的动态块定义）
  //  - 当前 target 真实存在的变量/列表/广播/造型/角色清单
  // ============================================================

  /**
   * 构建 opcode -> { inputs:Set, fields:Map(name->定义) } 校验表。
   * 静态白名单覆盖核心积木；动态表补充已加载扩展。
   */
  _buildBlockSchemaMap() {
    const map = new Map();
    for (const [opcode, def] of Object.entries(BLOCK_SCHEMA)) {
      map.set(opcode, {
        inputs: new Set(def.inputs || []),
        fields: new Map((def.fields || []).map(f => [f.name, f]))
      });
    }
    try {
      const runtime = this.getRuntime();
      const raw = runtime && typeof runtime.getBlocksJSON === 'function'
        ? runtime.getBlocksJSON()
        : null;
      // scratch-vm 的 getBlocksJSON() 返回数组（每个元素 { info, json, xml }）；
      // 兼容旧版 { category: { blocks: [...] } } 对象结构。
      const list = Array.isArray(raw)
        ? raw
        : (raw && typeof raw === 'object'
          ? Object.values(raw).flatMap(c => (c && Array.isArray(c.blocks) ? c.blocks : []))
          : []);
      for (const item of list) {
        if (!item) continue;
        const info = item.info || item;
        const jsonInit = item.json || info.json || {};
        const op = info.opcode || jsonInit.type || '';
        if (!op) continue;
        if (!map.has(op)) map.set(op, { inputs: new Set(), fields: new Map() });
        const entry = map.get(op);
        // 扩展积木：arguments 是权威输入/菜单定义
        const args = (info && info.arguments) || {};
        for (const [name, arg] of Object.entries(args)) {
          const t = String((arg && arg.type) || '');
          if (/field|menu/i.test(t)) {
            if (!entry.fields.has(name)) entry.fields.set(name, { name, type: t, options: null });
          } else {
            entry.inputs.add(name);
          }
        }
        // scratch-blocks JSON：args0/args1... 中的 input_* / field_*
        for (const key of Object.keys(jsonInit)) {
          if (!/^args\d+$/.test(key)) continue;
          const arr = jsonInit[key];
          if (!Array.isArray(arr)) continue;
          for (const a of arr) {
            if (!a || !a.name) continue;
            const t = String(a.type || '');
            if (t.startsWith('input_')) {
              entry.inputs.add(a.name);
            } else if (t.startsWith('field_')) {
              if (!entry.fields.has(a.name)) {
                entry.fields.set(a.name, { name: a.name, type: t, options: a.options || null });
              }
            }
          }
        }
        // 旧结构兼容：json.inputs / json.fields 键值表
        if (jsonInit.inputs && typeof jsonInit.inputs === 'object' && !Array.isArray(jsonInit.inputs)) {
          for (const name of Object.keys(jsonInit.inputs)) entry.inputs.add(name);
        }
        if (jsonInit.fields && typeof jsonInit.fields === 'object') {
          for (const [name, fd] of Object.entries(jsonInit.fields)) {
            if (!entry.fields.has(name)) {
              entry.fields.set(name, { name, type: (fd && fd.type) || '', options: (fd && fd.options) || null });
            }
          }
        }
      }
    } catch (e) {
      // 动态表不可用时静态白名单兜底
    }
    return map;
  }

  /** 积木校验表缓存（含已加载扩展的动态定义）。loadExtension 后需 invalidateBlockSchema。 */
  _getBlockSchemaMap() {
    if (!this._blockSchemaCache) {
      this._blockSchemaCache = this._buildBlockSchemaMap();
    }
    return this._blockSchemaCache;
  }

  /** 扩展加载/卸载后调用，下一次查询重建积木表。 */
  invalidateBlockSchema() {
    this._blockSchemaCache = null;
  }

  /**
   * 查询单个积木的完整定义（M1-01）。
   * 数据源：静态 BLOCK_SCHEMA + runtime.getBlocksJSON()（已加载扩展）。
   * @param {string} opcode
   * @returns {object} { ok, found, opcode, zh, category, inputs, fields, mutationNote, suggestions }
   */
  getBlockDefinition(opcode) {
    const op = String(opcode || '').trim();
    if (!op) throw new Error('getBlockDefinition 需要 opcode');
    const map = this._getBlockSchemaMap();
    const entry = map.get(op);
    const zh = getZh(op);
    const category = op.split('_')[0] || '';
    if (!entry) {
      const suggestions = [...map.keys()]
        .filter(k => k.includes(op) || op.includes(k))
        .slice(0, 5);
      return {
        ok: false,
        found: false,
        opcode: op,
        zh,
        category,
        error: `未找到积木：${op}`,
        suggestions
      };
    }
    const mutationNote = op.startsWith('procedures_')
      ? '自定义积木相关。创建自定义积木请用 addCustomBlock（自动生成 mutation），不要手工拼 mutation。'
      : op === 'control_stop'
        ? 'control_stop 需要 mutation（hasnext），建议直接用 setBlockMutation 或 addBlocks 的 mutation 字段。'
        : '';
    return {
      ok: true,
      found: true,
      opcode: op,
      zh,
      category,
      inputs: [...entry.inputs].map(name => ({ name })),
      fields: [...entry.fields.values()].map(f => ({
        name: f.name,
        type: f.type || '',
        options: f.options || null
      })),
      mutationNote
    };
  }

  /**
   * 按关键词搜索积木（M1-02）。匹配 opcode 与中文名。
   * @param {string} keyword
   * @param {number} [limit=10]
   */
  searchBlocks(keyword, limit = 10) {
    const raw = String(keyword || '').trim();
    if (!raw) throw new Error('searchBlocks 需要关键词');
    const kw = raw.toLowerCase();
    const n = Math.min(30, Math.max(1, Number(limit) || 10));
    const map = this._getBlockSchemaMap();
    const scored = [];
    for (const op of map.keys()) {
      const zh = getZh(op);
      const hay = `${op} ${zh}`.toLowerCase();
      if (!hay.includes(kw)) continue;
      let score = 40;
      if (op === kw) score = 100;
      else if (zh === raw) score = 90;
      else if (op.startsWith(kw)) score = 80;
      else if (zh.toLowerCase().startsWith(kw)) score = 70;
      else if (zh.toLowerCase().includes(kw)) score = 60;
      scored.push({ opcode: op, zh, category: op.split('_')[0] || '', score });
    }
    scored.sort((a, b) => b.score - a.score || a.opcode.localeCompare(b.opcode));
    return {
      ok: true,
      keyword: raw,
      count: scored.length,
      results: scored.slice(0, n).map(({ score, ...rest }) => rest)
    };
  }

  /** 取字段实际值（兼容 {name,value} 对象 / 嵌套 value / 数组 / 原始值等格式，递归提取首个标量） */
  _fieldValue(fv) {
    if (fv === null || fv === undefined) return '';
    if (Array.isArray(fv)) {
      // 数组（如 [值, 影子id] 或 [ {value:'x'}, 'shadow' ]）：递归取首个可提取的标量
      for (const item of fv) {
        const v = this._fieldValue(item);
        if (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) return v;
      }
      return '';
    }
    if (typeof fv === 'object') {
      // {name,value} / {value:...} / {value:{value:...}} 均可递归提取；引用对象（仅 id/name/variableType）无 value 返回 ''
      if ('value' in fv) return this._fieldValue(fv.value);
      return '';
    }
    return fv;
  }

  /**
   * 校验引用类字段：变量/列表/广播/造型/背景/角色/按键的引用 id 或名称必须真实存在。
   * 返回 null 表示通过，否则返回中文错误说明。
   */
  _validateReferenceField(block, fieldName, fieldDef, fieldValue, target) {
    const v = String(this._fieldValue(fieldValue));
    const type = (fieldDef && fieldDef.type) || '';
    const lower = fieldName.toUpperCase();
    const varList = Object.values(target.variables || {});
    const runtime = this.getRuntime();
    const allTargets = (runtime && runtime.targets) || [];
    const spriteNames = allTargets.map(t => (t.getName ? t.getName() : (t.name || '')));

    if (type === 'field_variable' || type === 'field_variable_getter') {
      if (lower === 'LIST') {
        if (!varList.some(x => x.type === 'list' && x.id === v)) {
          return `字段 ${fieldName} 引用的列表 id "${v}" 在当前角色中不存在（现有列表: ${varList.filter(x => x.type === 'list').map(x => x.name).join(', ') || '无'}）`;
        }
      } else {
        if (!varList.some(x => x.type !== 'list' && x.id === v)) {
          return `字段 ${fieldName} 引用的变量 id "${v}" 在当前角色中不存在（现有变量: ${varList.filter(x => x.type !== 'list').map(x => x.name).join(', ') || '无'}）`;
        }
      }
      return null;
    }

    if (lower === 'BROADCAST_OPTION' || lower === 'BROADCAST_INPUT') {
      if (!varList.some(x => x.type === 'broadcast_msg' && x.id === v)) {
        return `广播消息 "${v}" 不存在（广播消息以舞台变量存储，可用 getStageState 查看现有广播 id；尚未创建时需先在编辑器中通过广播下拉新建消息）`;
      }
      return null;
    }

    if (lower === 'COSTUME' || lower === 'COSTUME_NUMBER_NAME' || lower === 'BACKDROP' || lower === 'BACKDROP_NUMBER_NAME') {
      const stage = allTargets.find(t => t.isStage) || target;
      const costumeNames = ((target.sprite && target.sprite.costumes) || []).map(c => c.name);
      const backdropNames = ((stage.sprite && stage.sprite.costumes) || []).map(c => c.name);
      const pool = lower.startsWith('BACKDROP') ? backdropNames : costumeNames;
      if (v !== '' && !pool.includes(v)) {
        return `字段 ${fieldName} 引用 "${v}" 不存在（可用: ${pool.join(', ') || '无'}）`;
      }
      return null;
    }

    if (lower === 'TOUCHINGOBJECTMENU' || lower === 'TOWARDS') {
      if (v === '_mouse_' || v === '_edge_') return null;
      if (!spriteNames.includes(v)) {
        return `字段 ${fieldName} 引用角色/目标 "${v}" 不存在（现有: ${spriteNames.join(', ') || '无'}）`;
      }
      return null;
    }

    if (lower === 'KEY_OPTION') {
      const keys = ['space', 'up arrow', 'down arrow', 'right arrow', 'left arrow', 'any',
        'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p',
        'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
      if (!keys.includes(v)) {
        return `按键 "${v}" 非法（可用: ${keys.join(', ')}）`;
      }
      return null;
    }

    // 固定枚举下拉（STYLE/STOP_OPTION/WHENGREATERTHANMENU/EFFECT 等）：官方定义为固定选项时校验值在选项中；动态下拉（options 为空）跳过。
    if (type === 'field_dropdown' && fieldDef && Array.isArray(fieldDef.options) && fieldDef.options.length > 0) {
      const allowed = fieldDef.options.map(o => (Array.isArray(o) ? ((o[1] !== undefined && o[1] !== null) ? o[1] : o[0]) : o));
      if (!allowed.includes(v)) {
        return `字段 ${fieldName} 的值 "${v}" 不在可选范围内（可用: ${allowed.join(', ')}）`;
      }
      return null;
    }
    return null;
  }

  /**
   * 校验 mutation 结构完整性（procedures 系列重点校验）。
   * 返回 null 表示通过，否则返回中文错误说明。
   */
  _validateMutation(block) {
    const mut = block.mutation;
    if (mut === undefined || mut === null) return null;
    if (typeof mut === 'string') {
      if (!mut.trim()) return 'mutation 为空字符串';
      return null;
    }
    if (typeof mut !== 'object') return 'mutation 必须是对象或字符串';
    const op = block.opcode;
    if (op === 'procedures_definition' || op === 'procedures_prototype') {
      const proc = mut.proccode;
      if (typeof proc !== 'string' || !proc.trim()) return 'mutation 缺少 proccode';
      let ids = [];
      let names = [];
      let defaults = [];
      try { ids = JSON.parse(mut.argumentids || '[]'); } catch (e) { return 'argumentids 不是合法 JSON 数组'; }
      try { names = JSON.parse(mut.argumentnames || '[]'); } catch (e) { return 'argumentnames 不是合法 JSON 数组'; }
      try { defaults = JSON.parse(mut.argumentdefaults || '[]'); } catch (e) { return 'argumentdefaults 不是合法 JSON 数组'; }
      if (!Array.isArray(ids) || !Array.isArray(names) || !Array.isArray(defaults)) return 'mutation 参数必须为 JSON 数组';
      if (ids.length !== names.length || ids.length !== defaults.length) return 'mutation 参数 id/name/默认值数量不一致';
      const placeholders = (proc.match(/%[snb]/g) || []).length;
      if (ids.length !== placeholders) return `proccode 参数占位(${placeholders}个) 与 argumentids(${ids.length}个) 数量不一致`;
      if (mut.warp !== undefined && mut.warp !== 'true' && mut.warp !== 'false') return 'warp 必须是 "true" 或 "false"';
      if (mut.returnType !== undefined && !['void', 'BOOLEAN', 'NUMBER', 'TEXT'].includes(mut.returnType)) return `returnType 非法: ${mut.returnType}`;
      if (op === 'procedures_prototype' && mut.generateshadows !== undefined &&
          mut.generateshadows !== 'true' && mut.generateshadows !== 'false') return 'generateshadows 必须是 "true" 或 "false"';
    } else if (op === 'procedures_call') {
      if (typeof mut.proccode !== 'string' || !mut.proccode.trim()) return 'procedures_call 的 mutation 缺少 proccode';
      if (mut.argumentids !== undefined) {
        try {
          const arr = JSON.parse(mut.argumentids);
          if (!Array.isArray(arr)) return 'argumentids 不是数组';
        } catch (e) { return 'argumentids 不是合法 JSON'; }
      }
    } else if (op.indexOf('argument_reporter') === 0) {
      if (!mut.argumentid) return 'argument_reporter 的 mutation 缺少 argumentid';
    }
    return null;
  }

  /**
   * addBlocks 写入前的完整校验（核心红线）：
   * 1) opcode 必须存在于「官方静态白名单 ∪ 运行时已加载扩展定义」；
   * 2) inputs 输入槽名 / fields 字段名必须与块定义匹配；
   * 3) 变量/列表/广播/造型/背景/角色/按键等引用类字段必须真实存在；
   * 4) mutation 结构完整性；
   * 5) parent/next/inputs 引用必须指向本批积木或角色已有积木（skipRefCheck 时跳过）。
   * 任一失败抛中文错误，不写入任何数据。
   */
  validateBlocksForTarget(blocks, target, options) {
    const opts = options || {};
    if (!Array.isArray(blocks) || blocks.length === 0) {
      throw new Error('blocks 不能为空');
    }
    const schemaMap = this._buildBlockSchemaMap();
    const dict = target.blocks._blocks || {};
    const batchKeys = new Set();
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (!b || typeof b !== 'object') throw new Error(`第 ${i + 1} 个积木不是对象`);
      const key = b.id !== undefined && b.id !== null ? String(b.id) : `__auto_${i}`;
      if (batchKeys.has(key)) throw new Error(`积木 id 重复: ${key}`);
      batchKeys.add(key);
    }
    const validIds = new Set([...Object.keys(dict), ...batchKeys]);
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const ctx = i + 1;
      if (typeof b.opcode !== 'string' || !b.opcode.trim()) {
        throw new Error(`第 ${ctx} 个积木缺少 opcode`);
      }
      const op = b.opcode;
      const schema = schemaMap.get(op);
      if (!schema) {
        throw new Error(`第 ${ctx} 个积木 opcode "${op}" 不在当前 VM 已加载的积木定义中（未加载对应扩展或 opcode 拼写错误）。可用 listExtensions 查看扩展，需要时先 loadExtension 再添加。`);
      }
      if (b.inputs !== undefined && b.inputs !== null) {
        if (typeof b.inputs !== 'object' || Array.isArray(b.inputs)) {
          throw new Error(`第 ${ctx} 个积木（${op}）inputs 必须是对象`);
        }
        for (const name of Object.keys(b.inputs)) {
          if (!schema.inputs.has(name)) {
            throw new Error(`第 ${ctx} 个积木 opcode "${op}" 的输入槽 "${name}" 不在该积木定义中（合法输入槽: [${[...schema.inputs].join(', ')}]）`);
          }
        }
      }
      if (b.fields !== undefined && b.fields !== null) {
        if (typeof b.fields !== 'object' || Array.isArray(b.fields)) {
          throw new Error(`第 ${ctx} 个积木（${op}）fields 必须是对象`);
        }
        const usedInputs = new Set(b.inputs ? Object.keys(b.inputs) : []);
        // fields 中属于输入槽的键也会被构建阶段提升为 inputs 占槽，一并计入已占用输入槽
        for (const fn of Object.keys(b.fields || {})) {
          if (schema.inputs.has(fn) && !MENU_INPUT_NAMES.has(fn)) usedInputs.add(fn);
        }
        for (const name of Object.keys(b.fields)) {
          const fd = schema.fields.get(name);
          if (!fd) {
            // 兼容 LLM 把数值/文本输入槽误写进 fields：该名字实际是输入槽且值为标量时可自动提升为 shadow 块
            if (schema.inputs.has(name) && !MENU_INPUT_NAMES.has(name) && this._isLiftableFieldValue(b.fields[name])) {
              // 放行，构建阶段会提升为 inputs 的 shadow 输入
            } else {
              // 通用内容槽兜底：字段名属于 GENERIC_CONTENT_NAMES（TEXT/MESSAGE/NUM/SECS 等）且值为可提升标量时，
              // 只要积木还有未占用的非菜单输入槽即放行（构建阶段优先同名槽、否则挂入第一个），
              // 保证空项目下带文本槽的标准积木（looks_say/looks_sayforsecs/looks_think 等）必可用
              const genCandidates = [...schema.inputs].filter(n => !MENU_INPUT_NAMES.has(n) && !usedInputs.has(n));
              const liftableGeneric = GENERIC_CONTENT_NAMES.has(name) && this._isLiftableFieldValue(b.fields[name]);
              if (liftableGeneric && genCandidates.length >= 1) {
                // 放行，构建阶段提升挂入（同名槽优先，否则第一个未占用非菜单输入槽）
              } else if (liftableGeneric && genCandidates.length === 0) {
                throw new Error(`第 ${ctx} 个积木 opcode "${op}" 的字段 "${name}" 无法自动提升（该积木输入槽 [${[...schema.inputs].join(', ')}] 均已被占用）。请把内容直接写入 inputs 或省略多余字段`);
              } else {
                throw new Error(`第 ${ctx} 个积木 opcode "${op}" 的字段 "${name}" 不在该积木定义中（合法字段: [${[...schema.fields.keys()].join(', ')}]，输入槽: [${[...schema.inputs].join(', ')}]）`);
              }
            }
          } else {
            const refErr = this._validateReferenceField(b, name, fd, b.fields[name], target);
            if (refErr) throw new Error(`第 ${ctx} 个积木 opcode "${op}"：${refErr}`);
          }
        }
      }
      const mutErr = this._validateMutation(b);
      if (mutErr) throw new Error(`第 ${ctx} 个积木 opcode "${op}"：${mutErr}`);
      if (!opts.skipRefCheck) {
        if (b.parent !== undefined && b.parent !== null) {
          if (typeof b.parent !== 'string' && typeof b.parent !== 'number') {
            throw new Error(`第 ${ctx} 个积木（${op}）parent 引用必须是积木 id 字符串，收到 ${JSON.stringify(b.parent)}，禁止传对象/数组；无需父块时省略该字段`);
          }
          if (!validIds.has(String(b.parent))) {
            throw new Error(`第 ${ctx} 个积木（${op}）parent 引用 "${b.parent}" 不存在（需指向本批积木或角色已有积木的 id）`);
          }
        }
        if (b.next !== undefined && b.next !== null) {
          if (typeof b.next !== 'string' && typeof b.next !== 'number') {
            throw new Error(`第 ${ctx} 个积木（${op}）next 引用必须是积木 id 字符串，收到 ${JSON.stringify(b.next)}，禁止传对象/数组；无需串联后续积木时省略该字段`);
          }
          if (!validIds.has(String(b.next))) {
            throw new Error(`第 ${ctx} 个积木（${op}）next 引用 "${b.next}" 不存在（需指向本批积木或角色已有积木的 id）`);
          }
        }
        if (b.inputs) {
          for (const [inpName, inp] of Object.entries(b.inputs)) {
            if (!inp) continue;
            if (inp.block != null && typeof inp.block !== 'string' && typeof inp.block !== 'number') {
              throw new Error(`第 ${ctx} 个积木（${op}）inputs.${inpName}.block 必须是积木 id 字符串，收到 ${JSON.stringify(inp.block)}，禁止传对象`);
            }
            if (inp.shadow != null && typeof inp.shadow !== 'string' && typeof inp.shadow !== 'number') {
              throw new Error(`第 ${ctx} 个积木（${op}）inputs.${inpName}.shadow 必须是积木 id 字符串，收到 ${JSON.stringify(inp.shadow)}，禁止传对象`);
            }
            if (inp.block != null && !validIds.has(String(inp.block))) {
              throw new Error(`第 ${ctx} 个积木（${op}）inputs.${inpName}.block 引用 "${inp.block}" 不存在`);
            }
            if (inp.shadow != null && !validIds.has(String(inp.shadow))) {
              throw new Error(`第 ${ctx} 个积木（${op}）inputs.${inpName}.shadow 引用 "${inp.shadow}" 不存在`);
            }
          }
        }
      }
    }
    return true;
  }

  /** 值是否为可提升的标量（数字 / 非空字符串 / {value} 标量对象；数组与引用对象不可提升） */
  _isLiftableFieldValue(fv) {
    const v = this._fieldValue(fv);
    return typeof v === 'number' || (typeof v === 'string' && v.trim() !== '');
  }

  /**
   * 输入槽提升：把 fields 中属于输入槽（schema.inputs）且值为标量的项，
   * 自动转换为 inputs 的 shadow 块引用（数字→math_number，字符串→text），
   * 并从 fields 中移除。返回 { blocks, shadows }。
   * idPrefix 用于生成唯一 shadow 块 id，如 'm2s_<ts>'。
   */
  _liftInputFields(blocks, schemaMap, idPrefix) {
    const shadows = [];
    const out = blocks.map((b, idx) => {
      if (!b || !b.fields) return b;
      const schema = b.opcode ? schemaMap.get(b.opcode) : undefined;
      const nb = { ...b, fields: { ...b.fields }, inputs: b.inputs ? { ...b.inputs } : {} };
      const removed = [];
      for (const name of Object.keys(nb.fields)) {
        if (!schema || !schema.inputs.has(name) || MENU_INPUT_NAMES.has(name)) continue;
        if (!this._isLiftableFieldValue(nb.fields[name])) continue;
        const value = this._fieldValue(nb.fields[name]);
        const sid = `${idPrefix}_${idx}_${name}`;
        if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && isFinite(Number(value)))) {
          shadows.push({ id: sid, opcode: 'math_number', shadow: true, parent: null, next: null, inputs: {}, fields: { NUM: { name: 'NUM', value: Number(value) } } });
        } else {
          shadows.push({ id: sid, opcode: 'text', shadow: true, parent: null, next: null, inputs: {}, fields: { TEXT: { name: 'TEXT', value } } });
        }
        nb.inputs[name] = { name, block: sid, shadow: sid };
        removed.push(name);
      }
      removed.forEach(n => { delete nb.fields[n]; });
      return nb;
    });
    return { blocks: out, shadows };
  }

  /**
   * 通用内容槽提升：LLM 把文本/数值内容写成 fields.TEXT / fields.MESSAGE 等通用槽名，
   * 而积木真实输入槽是 MESSAGE/SECS 等（input_value）时，把该值提升为 shadow 块挂入
   * 未占用的非菜单候选输入槽（优先同名槽，否则第一个；与 validateBlocksForTarget 的
   * GENERIC_CONTENT_NAMES 放行规则一致）。
   * 返回 { blocks, shadows }，idPrefix 用于生成唯一 shadow 块 id。
   */
  _liftGenericContentFields(blocks, schemaMap, idPrefix) {
    const shadows = [];
    const out = blocks.map((b, idx) => {
      if (!b || !b.fields) return b;
      const schema = b.opcode ? schemaMap.get(b.opcode) : undefined;
      const nb = { ...b, fields: { ...b.fields }, inputs: b.inputs ? { ...b.inputs } : {} };
      const usedInputs = new Set(Object.keys(nb.inputs || {}));
      const removed = [];
      for (const name of Object.keys(nb.fields)) {
        // 积木定义已有该字段或输入槽：不在此处理（fields 字段走原样，inputs 槽走 _liftInputFields）
        if (!schema || schema.fields.has(name) || schema.inputs.has(name)) continue;
        if (!GENERIC_CONTENT_NAMES.has(name)) continue;
        if (!this._isLiftableFieldValue(nb.fields[name])) continue;
        const candidates = [...schema.inputs].filter(n => !MENU_INPUT_NAMES.has(n) && !usedInputs.has(n));
        if (candidates.length === 0) continue;
        // 同名槽优先（如 looks_sayforsecs 的 SECS），否则挂入第一个未占用非菜单输入槽
        const target = candidates.includes(name) ? name : candidates[0];
        const value = this._fieldValue(nb.fields[name]);
        const sid = `${idPrefix}_${idx}_${name}`;
        if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && isFinite(Number(value)))) {
          shadows.push({ id: sid, opcode: 'math_number', shadow: true, parent: null, next: null, inputs: {}, fields: { NUM: { name: 'NUM', value: Number(value) } } });
        } else {
          shadows.push({ id: sid, opcode: 'text', shadow: true, parent: null, next: null, inputs: {}, fields: { TEXT: { name: 'TEXT', value } } });
        }
        nb.inputs[target] = { name: target, block: sid, shadow: sid };
        usedInputs.add(target);
        removed.push(name);
      }
      removed.forEach(n => { delete nb.fields[n]; });
      return nb;
    });
    return { blocks: out, shadows };
  }

  /**
   * 防御性规范化 LLM 传入的积木数组（addBlocks / addCustomBlock body 共用）：
   * - parent / next / inputs.block / inputs.shadow 若为数组（模型常见错误写法，如 next:['id1','id2']），
   *   自动提取第一个标量字符串/数字，避免整串脚本被拒；
   * - shadow:true 但缺 opcode 的块（模型误手传 shadow）：fields 含 TEXT 补 opcode='text'，
   *   fields 含 NUM 补 opcode='math_number'；无法推断则保持缺省，由 validate 报缺 opcode。
   * 仅做无损降级，不改变语义；真实错误（对象引用、空数组、无内容 shadow）仍由校验层拦截。
   */
  _normalizeBlockRefs(blocks) {
    const pick = (v) => (Array.isArray(v) ? (v[0] !== undefined && v[0] !== null ? v[0] : v) : v);
    return (blocks || []).map(b => {
      if (!b || typeof b !== 'object') return b;
      const nb = { ...b };
      if (nb.parent !== undefined) nb.parent = pick(nb.parent);
      if (nb.next !== undefined) nb.next = pick(nb.next);
      if (nb.shadow === true && (typeof nb.opcode !== 'string' || !nb.opcode.trim())) {
        const tf = nb.fields && nb.fields.TEXT ? this._fieldValue(nb.fields.TEXT) : '';
        const nf = nb.fields && nb.fields.NUM ? this._fieldValue(nb.fields.NUM) : '';
        if (typeof tf === 'string' && tf.trim() !== '') nb.opcode = 'text';
        else if (typeof nf === 'number' || (typeof nf === 'string' && nf.trim() !== '')) nb.opcode = 'math_number';
      }
      if (nb.inputs && typeof nb.inputs === 'object' && !Array.isArray(nb.inputs)) {
        const inputs = {};
        for (const [k, inp] of Object.entries(nb.inputs)) {
          if (!inp || typeof inp !== 'object' || Array.isArray(inp)) { inputs[k] = inp; continue; }
          inputs[k] = {
            ...inp,
            block: inp.block != null ? pick(inp.block) : null,
            shadow: inp.shadow != null ? pick(inp.shadow) : null
          };
        }
        nb.inputs = inputs;
      }
      return nb;
    });
  }

  /** fields 规范化：兼容 { 名: 值 } / { 名: [值,名] } / { 名: {name,value,id,variableType} }，统一为 blockToXML 需要的 {name,value} 对象 */
  normalizeFields(rawFields) {
    const out = {};
    for (const [name, fv] of Object.entries(rawFields || {})) {
      if (fv !== null && typeof fv === 'object' && !Array.isArray(fv) && 'value' in fv) {
        out[name] = {
          name,
          value: fv.value,
          ...(fv.id !== undefined ? { id: fv.id } : {}),
          ...(fv.variableType !== undefined ? { variableType: fv.variableType } : {})
        };
      } else if (Array.isArray(fv)) {
        out[name] = { name, value: fv[0] === undefined ? '' : fv[0], ...(fv[1] !== undefined ? { id: fv[1] } : {}) };
      } else {
        out[name] = { name, value: fv === undefined || fv === null ? '' : fv };
      }
    }
    return out;
  }

  addBlocks(targetId, blocks, position = 'new', anchor) {
    if (!Array.isArray(blocks) || blocks.length === 0) {
      throw new Error('blocks 不能为空');
    }
    const resolvedTargetId = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolvedTargetId);
    if (!target) {
      const list = (this.getRuntime().targets || [])
        .map(t => `${t.id}(${t.isStage ? '舞台' : (t.getName ? t.getName() : t.name)})`)
        .join('、');
      throw new Error(`找不到角色: ${resolvedTargetId}。当前项目可用角色 id：${list}。targetId 必须使用 getProjectOverview 返回的 id 字段，禁止臆造或沿用旧 id`);
    }
    const container = target.blocks;
    // 0) 防御性规范化（数组引用/缺 opcode shadow 自动降级），再进入真实校验
    blocks = this._normalizeBlockRefs(blocks);
    // 0) 写入前真实校验：opcode/inputs/fields/mutation/引用必须合法，失败即抛错且不写入
    this.validateBlocksForTarget(blocks, target);
    // 0.5) 输入槽提升：兼容 LLM 把数值/文本写进 fields 的写法（如 {STEPS:100}、{MESSAGE:'你好'}），
    // 自动生成 shadow 块挂入对应输入槽（先处理真实槽名，避免与下方通用名竞争同一槽位）
    const lifted = this._liftInputFields(blocks, this._buildBlockSchemaMap(), `m2s_${Date.now()}`);
    let liftedBlocks = lifted.blocks;
    let liftShadows = lifted.shadows;
    // 0.5b) 通用内容槽提升：兼容 LLM 把文本/数值内容写成 fields.TEXT 等通用槽名的写法
    // （如 fields:{TEXT:'你好'} 自动挂入 looks_say 剩余未占用的 MESSAGE 输入槽）
    const genericLift = this._liftGenericContentFields(liftedBlocks, this._buildBlockSchemaMap(), `m2g_${Date.now()}`);
    liftedBlocks = genericLift.blocks;
    liftShadows = liftShadows.concat(genericLift.shadows);
    // 1) 分配唯一 id 并建立映射
    const idMap = {};
    const ts = Date.now();
    liftedBlocks.forEach((b, idx) => {
      const key = b.id !== undefined && b.id !== null ? String(b.id) : `__auto_${idx}`;
      if (idMap[key]) throw new Error(`积木 id 重复: ${key}`);
      idMap[key] = `m2b_${ts}_${idx}`;
    });
    // shadow 块 id 是提升时生成的（m2s_...），自映射后父块 inputs 引用可直接成立
    liftShadows.forEach(sh => { idMap[sh.id] = sh.id; });
    // 2) 构造完整 block 对象（fields 统一规范化为 blockToXML 需要的 {name,value} 对象）
    const built = liftedBlocks.map((b, idx) => {
      const newId = idMap[String(b.id !== undefined && b.id !== null ? b.id : `__auto_${idx}`)];
      const block = {
        id: newId,
        opcode: b.opcode,
        next: b.next != null ? idMap[String(b.next)] : null,
        parent: b.parent != null ? idMap[String(b.parent)] : null,
        inputs: {},
        fields: this.normalizeFields(b.fields),
        shadow: !!b.shadow,
        topLevel: !!b.topLevel
      };
      if (b.inputs) {
        for (const [name, inp] of Object.entries(b.inputs)) {
          if (!inp) continue;
          block.inputs[name] = {
            name,
            block: inp.block != null ? idMap[String(inp.block)] : null,
            shadow: inp.shadow != null ? idMap[String(inp.shadow)] : null
          };
        }
      }
      if (b.mutation) {
        block.mutation = typeof b.mutation === 'string'
          ? b.mutation
          : Object.assign({ tagName: 'mutation', children: [] }, b.mutation);
      }
      return block;
    });
    // 2.5) 追加输入槽提升生成的 shadow 块（shadow 块直接用生成 id，不入 idMap 重映射）
    for (const sh of liftShadows) {
      built.push({
        id: sh.id,
        opcode: sh.opcode,
        next: null,
        parent: null,
        inputs: {},
        fields: { ...sh.fields },
        shadow: true,
        topLevel: false
      });
    }
    // 2.6) 位置参数校验（A11）：position=new 生成单独脚本；after/before 需 anchor 锚点积木
    let anchorBlock = null;
    if (position === 'after' || position === 'before') {
      if (!anchor) throw new Error(`position=${position} 时必须提供 anchor 锚点积木 id`);
      anchorBlock = container._blocks[anchor];
      if (!anchorBlock) throw new Error(`找不到锚点积木: ${anchor}（必须是角色内已有积木 id，来自 getTargetScripts）`);
      if (position === 'after' && anchorBlock.next) {
        throw new Error('position=after 时 anchor 必须是链尾积木（next 为空），请在链尾追加或改用新脚本');
      }
      if (position === 'before' && anchorBlock.parent) {
        throw new Error('position=before 时 anchor 必须是脚本根积木（parent 为空）');
      }
    }
    // 3) 逐个写入 BlockContainer（topLevel 自动注册脚本）
    const added = [];
    for (const block of built) {
      container.createBlock(block);
      added.push(block.id);
    }
    // 3.5) 位置挂接（A11）：after=接在 anchor 之后；before=插到脚本根 anchor 之前
    const firstId = built.length > 0 ? built[0].id : null;
    if (position === 'after' && anchorBlock && firstId) {
      const first = container._blocks[firstId];
      first.parent = anchorBlock.id;
      first.topLevel = false;
      anchorBlock.next = firstId;
    } else if (position === 'before' && anchorBlock && firstId) {
      const first = container._blocks[firstId];
      const innerNext = first.next;
      first.parent = null;
      first.topLevel = true;
      first.next = anchorBlock.id;
      anchorBlock.parent = firstId;
      anchorBlock.topLevel = false;
      // 批内第二块（若存在）接到 anchor 之后，保持整批顺序 A -> anchor -> B
      if (innerNext && container._blocks[innerNext]) {
        const innerBlock = container._blocks[innerNext];
        innerBlock.parent = anchorBlock.id;
        innerBlock.next = anchorBlock.next || null;
        anchorBlock.next = innerNext;
      }
    }
    // 4) 刷新 vm 过程缓存（proceduresPopulated 惰性标志会阻止分类回调识别新增积木）
    container.resetCache();
    // 5) 刷新 Blockly 工作区（官方 workspaceUpdate 全量同步）
    this.vm.emitWorkspaceUpdate();
    // 5.5) A12：每新增一个独立脚本（topLevel=true 或 position=new）自动触发一次整理积木，
    // 对齐 Scratch 的 cleanUpBlocks 行为，重新排布工作区布局避免脚本堆叠。
    // 整理失败不阻断积木写入结果（仅布局问题，不影响脚本逻辑）。
    const hasNewScript = built.some(b => b.topLevel) || position === 'new';
    if (hasNewScript && this.vm.workspace && typeof this.vm.workspace.cleanUp === 'function') {
      try {
        this.vm.workspace.cleanUp();
      } catch (e) {
        /* 布局整理失败可忽略，脚本已写入 */
      }
    }
    // 6) 刷新动态分类（自制积木等）
    this.refreshToolbox();
    // 7) 返回校验后的真实写入结果（UI 积木卡片展示用）
    this.invalidateProjectCache();
    const detailed = built.map(b => ({
      id: b.id,
      opcode: b.opcode,
      zh: getZh(b.opcode),
      topLevel: !!b.topLevel,
      shadow: !!b.shadow
    }));
    return { ok: true, added, detailed };
  }

  /**
   * 删除积木（递归删除子树；非顶层块会同步清理父块引用）。
   * blockIds 传脚本根 id 即可连带删除整串。
   */
  deleteBlocks(targetId, blockIds) {
    if (!Array.isArray(blockIds) || blockIds.length === 0) {
      throw new Error('blockIds 不能为空');
    }
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    const container = target.blocks;
    const deleted = [];
    for (const id of blockIds) {
      const b = container._blocks[id];
      if (!b) {
        deleted.push({ id, deleted: false, reason: '不存在' });
        continue;
      }
      // 清理父块引用：parent.next 或 parent.inputs[].block 指向该 id 时置空
      if (b.parent) {
        const parent = container._blocks[b.parent];
        if (parent) {
          if (parent.next === id) parent.next = null;
          for (const key of Object.keys(parent.inputs || {})) {
            if (parent.inputs[key] && parent.inputs[key].block === id) {
              parent.inputs[key].block = null;
            }
          }
        }
      }
      container.deleteBlock(id);
      deleted.push({ id, deleted: true });
    }
    // 刷新 vm 过程缓存，确保分类回调/读取侧不再拿到已删除的积木
    container.resetCache();
    this.vm.emitWorkspaceUpdate();
    this.refreshToolbox();
    this.invalidateProjectCache();
    return { ok: true, deleted };
  }

  // ============================================================
  // M1-A：脚本编辑能力（复制子树 / 跨角色移动）
  // ============================================================

  /** 收集积木子树（含 next 链与 inputs 内嵌块、shadow），返回先父后子的顺序。 */
  _collectSubtree(target, rootIds) {
    const container = target.blocks;
    const list = [];
    const seen = new Set();
    const walk = id => {
      if (!id || seen.has(id)) return;
      const b = container.getBlock(id);
      if (!b) throw new Error(`找不到积木：${id}`);
      seen.add(id);
      list.push(b);
      for (const inp of Object.values(b.inputs || {})) {
        if (inp && inp.block) walk(inp.block);
        if (inp && inp.shadow) walk(inp.shadow);
      }
      if (b.next) walk(b.next);
    };
    rootIds.forEach(walk);
    return { list, idSet: seen };
  }

  /** 递归收集字段里引用的变量/列表 id。 */
  _collectFieldRefs(fields, out = new Set()) {
    if (!fields || typeof fields !== 'object') return out;
    if (Array.isArray(fields)) {
      fields.forEach(item => this._collectFieldRefs(item, out));
      return out;
    }
    if (typeof fields.id === 'string' && fields.id) out.add(fields.id);
    if (fields.value && typeof fields.value === 'object') this._collectFieldRefs(fields.value, out);
    for (const v of Object.values(fields)) {
      if (v && typeof v === 'object') this._collectFieldRefs(v, out);
    }
    return out;
  }

  /** 跨角色复制前校验：脚本引用的源角色局部变量必须在目标角色中存在。 */
  _assertNoLocalRefs(sourceTarget, destTarget, list) {
    const localVars = new Map();
    for (const v of Object.values(sourceTarget.variables || {})) {
      if (v && v.type !== 'broadcast_msg') localVars.set(v.id, v);
    }
    if (localVars.size === 0) return;
    const destVarIds = new Set(Object.keys(destTarget.variables || {}));
    const hits = [];
    for (const b of list) {
      const refs = this._collectFieldRefs(b.fields, new Set());
      for (const refId of refs) {
        if (localVars.has(refId) && !destVarIds.has(refId)) {
          hits.push({ blockId: b.id, opcode: b.opcode, variable: localVars.get(refId).name });
        }
      }
    }
    if (hits.length > 0) {
      const names = [...new Set(hits.map(h => h.variable))].join('、');
      throw new Error(`跨角色移动被拒绝：脚本引用了源角色局部变量「${names}」，目标角色没有这些变量。请先把变量设为全局或改用全局变量后再移动。`);
    }
  }

  /** 把源角色指定子树复制到目标角色，返回新 id 映射。 */
  _cloneSubtreeToTarget(sourceTarget, destTarget, rootIds, options = {}) {
    const { list } = this._collectSubtree(sourceTarget, rootIds);
    const idMap = new Map();
    const ts = Date.now();
    list.forEach((b, i) => idMap.set(b.id, `m3b_${ts}_${i}`));
    const rootSet = new Set(rootIds);
    const offset = Number(options.offset) || 0;
    const roots = [];
    for (const b of list) {
      const newId = idMap.get(b.id);
      const isRoot = rootSet.has(b.id);
      const data = {
        id: newId,
        opcode: b.opcode,
        next: b.next && idMap.has(b.next) ? idMap.get(b.next) : null,
        parent: b.parent && idMap.has(b.parent) ? idMap.get(b.parent) : null,
        inputs: {},
        fields: JSON.parse(JSON.stringify(b.fields || {})),
        shadow: !!b.shadow,
        topLevel: !!isRoot
      };
      if (isRoot) {
        data.x = (Number(b.x) || 0) + offset;
        data.y = (Number(b.y) || 0) + offset;
      }
      if (b.mutation) data.mutation = JSON.parse(JSON.stringify(b.mutation));
      for (const [name, inp] of Object.entries(b.inputs || {})) {
        if (!inp) continue;
        data.inputs[name] = {
          name,
          block: inp.block && idMap.has(inp.block) ? idMap.get(inp.block) : null,
          shadow: inp.shadow && idMap.has(inp.shadow) ? idMap.get(inp.shadow) : null
        };
      }
      destTarget.blocks.createBlock(data);
      if (isRoot) roots.push(newId);
    }
    destTarget.blocks.resetCache();
    return { roots, newIds: list.map(b => idMap.get(b.id)), count: list.length };
  }

  /**
   * 深拷贝积木子树（M1-04），复制为同角色内的独立脚本。
   * @param {string} targetId
   * @param {string|string[]} blockIds 要复制的根积木 id（可多个）
   * @param {object} [options] { offset: 新脚本相对原位置的偏移，默认 40 }
   */
  duplicateBlocks(targetId, blockIds, options = {}) {
    const resolved = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolved);
    if (!target) throw new Error(`找不到角色: ${resolved}`);
    const ids = (Array.isArray(blockIds) ? blockIds : [blockIds]).filter(Boolean);
    if (ids.length === 0) throw new Error('duplicateBlocks 需要 blockIds（至少一个积木 id）');
    const cloned = this._cloneSubtreeToTarget(target, target, ids, {
      offset: options.offset === undefined ? 40 : Number(options.offset)
    });
    this.vm.emitWorkspaceUpdate();
    this.invalidateProjectCache();
    return {
      ok: true,
      targetId: target.id,
      duplicatedFrom: ids,
      newBlockIds: cloned.roots,
      blockCount: cloned.count
    };
  }

  /**
   * 跨角色移动脚本（M1-03）：复制子树到目标角色后删除源块。
   * 目标角色缺源角色局部变量时拒绝，避免产生无效引用。
   */
  moveBlocks(targetId, blockIds, toTargetId) {
    const srcId = this.resolveTargetId(targetId);
    const src = this.getTargetById(srcId);
    if (!src) throw new Error(`找不到源角色: ${srcId}`);
    if (!toTargetId) throw new Error('moveBlocks 需要 toTargetId（目标角色 id）');
    const dest = this.getTargetById(toTargetId);
    if (!dest) throw new Error(`找不到目标角色: ${toTargetId}`);
    if (dest.id === src.id) {
      throw new Error('moveBlocks 用于跨角色移动；同角色内请用 duplicateBlocks 或 cleanUpBlocks');
    }
    const ids = (Array.isArray(blockIds) ? blockIds : [blockIds]).filter(Boolean);
    if (ids.length === 0) throw new Error('moveBlocks 需要 blockIds（至少一个积木 id）');
    const { list } = this._collectSubtree(src, ids);
    this._assertNoLocalRefs(src, dest, list);
    const cloned = this._cloneSubtreeToTarget(src, dest, ids, { offset: 0 });
    const del = this.deleteBlocks(src.id, list.map(b => b.id));
    this.vm.emitWorkspaceUpdate();
    if (typeof this.vm.emitTargetsUpdate === 'function') this.vm.emitTargetsUpdate();
    this.invalidateProjectCache();
    return {
      ok: true,
      from: src.id,
      to: dest.id,
      newBlockIds: cloned.roots,
      movedBlocks: cloned.count,
      deleted: del.deleted.filter(d => d.deleted).length
    };
  }

  /**
   * 读取工作区布局（M1-05）：顶层脚本坐标/规模 + 注释。
   * 用于判断脚本是否堆叠、向用户描述改动位置。
   */
  getWorkspaceLayout(targetId) {
    const target = this.getTargetById(this.resolveTargetId(targetId));
    const dict = (target.blocks && target.blocks._blocks) || {};
    const scripts = [];
    for (const b of Object.values(dict)) {
      if (!b || !b.topLevel) continue;
      let count = 0;
      const walk = id => {
        const cur = dict[id];
        if (!cur) return;
        count += 1;
        for (const inp of Object.values(cur.inputs || {})) {
          if (inp && inp.block) walk(inp.block);
          if (inp && inp.shadow) walk(inp.shadow);
        }
        if (cur.next) walk(cur.next);
      };
      walk(b.id);
      scripts.push({
        blockId: b.id,
        opcode: b.opcode,
        zh: getZh(b.opcode),
        x: Number(b.x) || 0,
        y: Number(b.y) || 0,
        blocks: count
      });
    }
    scripts.sort((a, b) => a.y - b.y || a.x - b.x);
    const comments = Object.values(target.comments || {}).map(c => ({
      id: c.id,
      blockId: c.blockId || null,
      text: c.text || '',
      x: c.x,
      y: c.y,
      minimized: !!c.minimized
    }));
    return {
      ok: true,
      targetId: target.id,
      targetName: target.getName ? target.getName() : target.name,
      scriptCount: scripts.length,
      scripts,
      comments
    };
  }

  /**
   * 滚动定位到指定积木（M1-05），让用户看见 AI 正在改的脚本。
   * 依赖 Blockly 工作区；积木不在当前编辑角色时返回明确错误。
   */
  scrollToBlock(targetId, blockId) {
    if (!blockId) throw new Error('scrollToBlock 需要 blockId');
    const target = this.getTargetById(this.resolveTargetId(targetId));
    const editing = this.vm.editingTarget;
    if (editing && target && editing.id !== target.id) {
      throw new Error(`积木 ${blockId} 不在当前编辑角色「${editing.getName ? editing.getName() : editing.name}」中，请先 switchTarget 切换角色`);
    }
    const ws = this.vm.workspace ||
      (typeof Blockly !== 'undefined' && Blockly.getMainWorkspace ? Blockly.getMainWorkspace() : null);
    if (!ws) throw new Error('Blockly 工作区不可用，无法滚动定位');
    const block = typeof ws.getBlockById === 'function' ? ws.getBlockById(blockId) : null;
    if (!block) throw new Error(`工作区中找不到积木 ${blockId}（可能已被删除或不在当前角色）`);
    if (typeof ws.centerOnBlock === 'function') {
      ws.centerOnBlock(blockId);
    } else if (typeof block.getRelativeToSurfaceXY === 'function' && typeof ws.scrollCenter === 'function') {
      const xy = block.getRelativeToSurfaceXY();
      ws.scrollCenter(xy.x, xy.y);
    }
    if (typeof block.select === 'function') block.select();
    const xy = typeof block.getRelativeToSurfaceXY === 'function' ? block.getRelativeToSurfaceXY() : null;
    return { ok: true, blockId, x: xy ? xy.x : null, y: xy ? xy.y : null };
  }

  /**
   * 列出角色内已定义的自定义积木（procedures）。
   * mode='overview' 返回名称/参数/warp 摘要；mode='full' 额外返回 definition/prototype 完整 block JSON 供 AI 参考复制。
   */
  getCustomBlocks(targetId, mode = 'overview') {
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    const dict = target.blocks._blocks || {};
    const defs = [];
    for (const block of Object.values(dict)) {
      if (block.opcode !== 'procedures_definition') continue;
      // 官方结构：definition.inputs.custom_block.block 直接指向 procedures_prototype
      const linked = block.inputs && block.inputs.custom_block && block.inputs.custom_block.block
        ? dict[block.inputs.custom_block.block]
        : null;
      const proto = linked && linked.opcode === 'procedures_prototype'
        ? linked
        : (Object.values(dict).find(x => x.opcode === 'procedures_prototype' && x.parent === block.id) || null);
      const mut = (proto && proto.mutation) || block.mutation || {};
      let args = [];
      try {
        const ids = JSON.parse(mut.argumentids || '[]');
        const names = JSON.parse(mut.argumentnames || '[]');
        const defaults = JSON.parse(mut.argumentdefaults || '[]');
        args = ids.map((id, i) => ({ id, name: names[i] || '', defaultValue: defaults[i] !== undefined ? defaults[i] : '' }));
      } catch (e) {
        args = [];
      }
      const item = {
        blockId: block.id,
        proccode: mut.proccode || '',
        warp: mut.warp === 'true',
        returnType: mut.returnType || 'void',
        args
      };
      if (mode === 'full') {
        item.definition = block;
        item.prototype = proto || null;
      }
      defs.push(item);
    }
    return defs;
  }

  /**
   * 新建自定义积木（含 warp=true 运行时无刷新）：
   * spec = {
   *   proccode: '我的积木 %s',           // %s 表示一个参数占位
   *   args?: [{ name, defaultValue? }], // 参数列表，顺序对应 proccode 占位
   *   warp?: boolean,                   // true=运行时无刷新（默认 false）
   *   returnType?: 'void'|'BOOLEAN'|'NUMBER'|'TEXT'|'STRING',
   *   body?: blocks[]                   // 定义体内的积木（addBlocks 同格式），可选
   * }
   * 自动构造 procedures_definition + procedures_prototype + 参数 reporter（shadow）。
   * 注意：不创建 procedures_call——调用块由 Blockly flyout 基于 prototype 的
   * allProcedureMutations 动态生成，写入数据树反而破坏定义-原型链。
   */
  addCustomBlock(targetId, spec) {
    if (!spec || !spec.proccode) throw new Error('addCustomBlock 需要 proccode');
    const target = this.getTargetById(targetId);
    if (!target) {
      const list = (this.getRuntime().targets || [])
        .map(t => `${t.id}(${t.isStage ? '舞台' : (t.getName ? t.getName() : t.name)})`)
        .join('、');
      throw new Error(`找不到角色: ${targetId}。当前项目可用角色 id：${list}。targetId 必须使用 getProjectOverview 返回的 id 字段，禁止臆造或沿用旧 id`);
    }
    const container = target.blocks;
    const ts = Date.now();
    const defId = `m2def_${ts}`;
    const protoId = `m2proto_${ts}`;
    const args = Array.isArray(spec.args) ? spec.args : [];
    const argIds = args.map((_, i) => `m2argid_${ts}_${i}`);
    const argNames = args.map(a => a.name || '');
    const argDefaults = args.map(a => (a.defaultValue !== undefined ? a.defaultValue : ''));
    const warp = spec.warp ? 'true' : 'false';
    let returnType = spec.returnType || 'void';
    if (returnType === 'STRING') returnType = 'TEXT';
    const mutationBase = {
      tagName: 'mutation',
      children: [],
      proccode: spec.proccode,
      argumentids: JSON.stringify(argIds),
      argumentnames: JSON.stringify(argNames),
      argumentdefaults: JSON.stringify(argDefaults),
      warp,
      returnType,
      // 必须为 'true'：procedures_call 的 callerDomToMutation 用
      // JSON.parse(getAttribute('generateshadows')) 决定是否为参数槽生成
      // shadow（text/math_number），缺此属性会直接抛错导致调用块参数显示异常。
      generateshadows: 'true'
    };
    // 参数 reporter 块（shadow=true，与官方 sb3 一致：argument_reporter 是 shadow 块）
    const argRepBlocks = argIds.map((argId, i) => {
      const repId = `m2argrep_${ts}_${i}`;
      return {
        id: repId,
        opcode: 'argument_reporter_string_number',
        parent: protoId,
        inputs: {},
        // VALUE 字段承载参数显示名（field_label_serializable），
        // 空值会导致主画布 prototype 内嵌 reporter 与 flyout 参数槽显示空白。
        fields: { VALUE: { name: 'VALUE', value: argNames[i] } },
        shadow: true,
        topLevel: false,
        mutation: { tagName: 'mutation', children: [], argumentname: argNames[i], argumentid: argId }
      };
    });
    // prototype（shadow，挂参数 reporter，持有完整 mutation）
    const protoInputs = {};
    argIds.forEach((argId, i) => {
      protoInputs[argId] = { name: argId, block: argRepBlocks[i].id, shadow: argRepBlocks[i].id };
    });
    // 按父级顺序写入：reporter -> prototype -> definition
    for (const rep of argRepBlocks) container.createBlock(rep);
    container.createBlock({
      id: protoId,
      opcode: 'procedures_prototype',
      parent: defId,
      next: null,
      inputs: protoInputs,
      fields: {},
      shadow: true,
      topLevel: false,
      mutation: mutationBase
    });
    let bodyHead = null;
    if (Array.isArray(spec.body) && spec.body.length > 0) {
      // 防御性规范化 body（数组引用/缺 opcode shadow 自动降级）
      const bodyInput = this._normalizeBlockRefs(spec.body);
      // 写入前真实校验 body（opcode/inputs/fields/mutation；引用检查跳过，因首块 parent 指向 defId）
      this.validateBlocksForTarget(bodyInput, target, { skipRefCheck: true });
      // 输入槽提升：body 路径同样受益，兼容 LLM 把数值/文本写进 fields 的写法
      const liftedBody = this._liftInputFields(bodyInput, this._buildBlockSchemaMap(), `m2s_${Date.now()}`);
      const genericBody = this._liftGenericContentFields(liftedBody.blocks, this._buildBlockSchemaMap(), `m2g_${Date.now()}`);
      const bodyBlocks = genericBody.blocks;
      const bodyShadows = liftedBody.shadows.concat(genericBody.shadows);
      // 复用 addBlocks 的映射逻辑构造 body
      const idMap = {};
      bodyBlocks.forEach((b, idx) => {
        const key = b.id !== undefined && b.id !== null ? String(b.id) : `__auto_${idx}`;
        idMap[key] = `m2body_${ts}_${idx}`;
      });
      // body shadow 块 id 自映射，保证 inputs 引用成立
      bodyShadows.forEach(sh => { idMap[sh.id] = sh.id; });
      const built = bodyBlocks.map((b, idx) => {
        const key = b.id !== undefined && b.id !== null ? String(b.id) : `__auto_${idx}`;
        const blk = {
          id: idMap[key],
          opcode: b.opcode,
          next: b.next != null ? idMap[String(b.next)] : null,
          parent: b.parent != null ? idMap[String(b.parent)] : (idx === 0 ? defId : null),
          inputs: {},
          fields: this.normalizeFields(b.fields),
          shadow: !!b.shadow,
          topLevel: false
        };
        if (b.inputs) {
          for (const [name, inp] of Object.entries(b.inputs)) {
            if (!inp) continue;
            blk.inputs[name] = {
              name,
              block: inp.block != null ? idMap[String(inp.block)] : null,
              shadow: inp.shadow != null ? idMap[String(inp.shadow)] : null
            };
          }
        }
        if (b.mutation) {
          blk.mutation = typeof b.mutation === 'string'
            ? b.mutation
            : Object.assign({ tagName: 'mutation', children: [] }, b.mutation);
        }
        return blk;
      });
      // 先写提升生成的 shadow 块，再写 body 主块
      for (const sh of bodyShadows) {
        container.createBlock({
          id: sh.id,
          opcode: sh.opcode,
          next: null,
          parent: null,
          inputs: {},
          fields: { ...sh.fields },
          shadow: true,
          topLevel: false
        });
      }
      // 连接 body 链：每个块 next 指向后续
      for (let i = 0; i < built.length; i++) {
        if (i < built.length - 1 && built[i].next == null) built[i].next = built[i + 1].id;
        container.createBlock(built[i]);
      }
      bodyHead = built[0].id;
    }
    container.createBlock({
      id: defId,
      opcode: 'procedures_definition',
      parent: null,
      next: bodyHead,
      inputs: { custom_block: { name: 'custom_block', block: protoId, shadow: protoId } },
      fields: {},
      shadow: false,
      topLevel: true,
      mutation: mutationBase
    });
    // 刷新 vm 过程缓存：proceduresPopulated 惰性标志会阻止 flyout 分类识别新积木
    container.resetCache();
    this.vm.emitWorkspaceUpdate();
    this.refreshToolbox();
    this.invalidateProjectCache();
    return {
      ok: true,
      definitionId: defId,
      prototypeId: protoId,
      proccode: spec.proccode,
      warp,
      returnType,
      args: argIds.map((id, i) => ({ id, name: argNames[i] }))
    };
  }

  /**
   * 修改变量/列表值（真实修改 target.variables）。
   * variableName 支持按名称匹配；value 传标量（变量）或数组（列表）。
   * 修改后触发 targetsUpdate 刷新监视器与变量区。
   */
  setVariableValue(targetId, variableName, value) {
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    const vars = Object.values(target.variables || {});
    const v = vars.find(x => x.name === variableName);
    if (!v) throw new Error(`找不到变量/列表: ${variableName}`);
    if (v.type === 'list') {
      if (!Array.isArray(value)) throw new Error(`列表 ${variableName} 需要传入数组值`);
      v.value.length = 0;
      v.value.push(...value.map(String));
    } else {
      if (Array.isArray(value)) throw new Error(`变量 ${variableName} 不能赋数组值`);
      v.value = value;
    }
    this.vm.emitTargetsUpdate();
    this.invalidateProjectCache();
    return { ok: true, name: v.name, type: v.type === 'list' ? 'list' : 'variable', value: v.value };
  }

  /**
   * 新增 SVG 造型（真实走 vm.addCostume + storage asset）。
   * svg 为完整 SVG 字符串；rotationCenterX/Y 可选（默认 0,0）。
   */
  async addCostumeFromSvg(targetId, svg, name, rotationCenterX = 0, rotationCenterY = 0) {
    const runtime = this.getRuntime();
    if (!runtime.storage || typeof runtime.storage.createAsset !== 'function') {
      throw new Error('runtime.storage.createAsset 不可用');
    }
    const asset = runtime.storage.createAsset(runtime.storage.DataFormat.SVG, 'svg', svg, 'image/svg+xml');
    const costumeObject = {
      name,
      asset,
      assetId: asset.assetId,
      md5: `${asset.assetId}.svg`,
      dataFormat: 'svg',
      rotationCenterX,
      rotationCenterY,
      bitmapResolution: 1
    };
    await this.vm.addCostume(`${asset.assetId}.svg`, costumeObject, targetId);
    this.invalidateProjectCache();
    return { ok: true, name, assetId: asset.assetId, dataFormat: 'svg' };
  }

  /**
   * 更新已有造型的 SVG 内容（真实走 vm.updateSvg）。
   * costumeIndex 为造型序号（从 0 开始，见 getCostumes 顺序）。
   * 操作期间临时切到目标角色，结束后恢复原选中角色。
   */
  updateCostumeSvg(targetId, costumeIndex, svg, rotationCenterX, rotationCenterY) {
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    const costumes = (target.sprite && target.sprite.costumes) || [];
    if (costumeIndex < 0 || costumeIndex >= costumes.length) {
      throw new Error(`造型序号越界: ${costumeIndex}（共 ${costumes.length} 个）`);
    }
    const prevTarget = this.vm.editingTarget;
    const needSwitch = prevTarget !== target;
    if (needSwitch) this.vm.setEditingTarget(targetId);
    try {
      this.vm.updateSvg(costumeIndex, svg, rotationCenterX, rotationCenterY);
    } finally {
      if (needSwitch && prevTarget) this.vm.setEditingTarget(prevTarget.id);
    }
    this.invalidateProjectCache();
    return { ok: true, name: costumes[costumeIndex].name, costumeIndex, dataFormat: 'svg' };
  }

  /** 列出当前已加载与可加载的内置扩展 */
  listExtensions() {
    const extMgr = this.vm.extensionManager || {};
    const loaded = [];
    if (extMgr._loadedExtensions instanceof Map) {
      for (const [id] of extMgr._loadedExtensions.entries()) loaded.push(id);
    } else if (extMgr._loadedExtensions) {
      loaded.push(...Object.keys(extMgr._loadedExtensions));
    }
    const builtin = Object.keys(extMgr.builtinExtensions || {});
    return { loaded, builtin };
  }

  /** 加载内置扩展（真实调 extensionManager.loadExtensionIdSync） */
  loadExtension(extensionId) {
    const extMgr = this.vm.extensionManager;
    if (!extMgr || typeof extMgr.loadExtensionIdSync !== 'function') {
      throw new Error('extensionManager.loadExtensionIdSync 不可用');
    }
    if (extMgr.isExtensionLoaded && extMgr.isExtensionLoaded(extensionId)) {
      return { ok: true, alreadyLoaded: true, extensionId };
    }
    extMgr.loadExtensionIdSync(extensionId);
    this.invalidateProjectCache();
    // 扩展会带来新积木定义，重建积木查询表（M1-01）
    this.invalidateBlockSchema();
    return { ok: true, alreadyLoaded: false, extensionId };
  }

  // ==================== A9-A13 新增能力 ====================

  /** targetId 缺省时回退到当前选中角色（含舞台），实现多角色切换编辑的基础感知。 */
  resolveTargetId(targetId) {
    if (targetId) return targetId;
    const editing = this.vm.editingTarget;
    if (editing) return editing.id;
    const targets = this.getRuntime().targets || [];
    const stage = targets.find(t => t.isStage);
    if (stage) return stage.id;
    if (targets.length > 0) return targets[0].id;
    throw new Error('当前没有可用的角色');
  }

  /** 返回当前选中角色 id（供工具/提示词感知，A13）。 */
  getCurrentTargetId() {
    const editing = this.vm.editingTarget;
    return editing ? editing.id : null;
  }

  /** 切换当前编辑角色（含舞台），后续 targetId 缺省的工具作用于新选中角色（A13）。 */
  switchTarget(targetId) {
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    this.vm.setEditingTarget(targetId);
    this.invalidateProjectCache();
    return {
      ok: true,
      targetId,
      name: target.getName ? target.getName() : target.name,
      isStage: !!target.isStage
    };
  }

  /**
   * 批量设置角色属性（M1-12）：x/y/direction/size/visible/rotationStyle/draggable/layerOrder。
   * 全部走 RenderedTarget 官方 setter，改完请求重绘并刷新属性面板。
   */
  setSpriteProps(targetId, props = {}) {
    const target = this.getTargetById(this.resolveTargetId(targetId));
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    if (target.isStage) throw new Error('舞台不支持角色属性修改；背景请用背景管理工具');
    const changed = {};
    if (props.x !== undefined || props.y !== undefined) {
      const x = props.x !== undefined ? Number(props.x) : Number(target.x);
      const y = props.y !== undefined ? Number(props.y) : Number(target.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('x/y 必须是数字');
      target.setXY(x, y);
      changed.x = x;
      changed.y = y;
    }
    if (props.direction !== undefined) {
      const d = Number(props.direction);
      if (!Number.isFinite(d)) throw new Error('direction 必须是数字');
      target.setDirection(d);
      changed.direction = d;
    }
    if (props.size !== undefined) {
      const s = Number(props.size);
      if (!Number.isFinite(s) || s <= 0) throw new Error('size 必须是大于 0 的数字');
      target.setSize(s);
      changed.size = s;
    }
    if (props.visible !== undefined) {
      target.setVisible(!!props.visible);
      changed.visible = !!props.visible;
    }
    if (props.rotationStyle !== undefined) {
      const rs = String(props.rotationStyle);
      if (!['all around', 'left-right', "don't rotate"].includes(rs)) {
        throw new Error(`rotationStyle 仅支持 all around / left-right / don't rotate，收到：${rs}`);
      }
      target.setRotationStyle(rs);
      changed.rotationStyle = rs;
    }
    if (props.draggable !== undefined) {
      target.setDraggable(!!props.draggable);
      changed.draggable = !!props.draggable;
    }
    if (props.layerOrder !== undefined) {
      const order = String(props.layerOrder);
      if (order === 'front') target.goToFront();
      else if (order === 'back') {
        if (typeof target.goForwardLayers === 'function') target.goForwardLayers(-999);
        else throw new Error('当前 target 不支持层级调整');
      } else if (order === 'forward') target.goForwardLayers(1);
      else if (order === 'backward') target.goForwardLayers(-1);
      else throw new Error('layerOrder 支持 front/back/forward/backward');
      changed.layerOrder = order;
    }
    if (Object.keys(changed).length === 0) {
      throw new Error('setSpriteProps 至少需要 x/y/direction/size/visible/rotationStyle/draggable/layerOrder 中的一个');
    }
    const runtime = this.getRuntime();
    if (typeof runtime.requestRedraw === 'function') runtime.requestRedraw();
    this.vm.emitTargetsUpdate();
    this.invalidateProjectCache();
    return {
      ok: true,
      targetId: target.id,
      name: target.getName ? target.getName() : target.name,
      changed,
      state: {
        x: target.x,
        y: target.y,
        direction: target.direction,
        size: target.size,
        visible: target.visible,
        rotationStyle: target.rotationStyle,
        draggable: target.draggable
      }
    };
  }

  /** 重命名角色（M1-13）：检查重名，同步角色列表与引用显示。 */
  renameSprite(targetId, newName) {
    const target = this.getTargetById(this.resolveTargetId(targetId));
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    if (target.isStage) throw new Error('不能重命名舞台');
    const name = String(newName == null ? '' : newName).trim();
    if (!name) throw new Error('角色名不能为空');
    const oldName = target.getName ? target.getName() : target.name;
    if (name === oldName) return { ok: true, unchanged: true, id: target.id, name };
    const dup = (this.getRuntime().targets || []).find(
      t => t.id !== target.id && !t.isStage && (t.getName ? t.getName() : t.name) === name
    );
    if (dup) throw new Error(`角色名已存在：${name}`);
    if (typeof target.setName === 'function') target.setName(name);
    else if (target.sprite) target.sprite.name = name;
    this.vm.emitTargetsUpdate();
    this.vm.emitWorkspaceUpdate();
    this.invalidateProjectCache();
    return { ok: true, id: target.id, oldName, name };
  }

  /**
   * 创建新角色（sprite）。costumes 可选初始造型 SVG 数组；缺省生成默认圆点造型。
   */
  async createSprite(name, x = 0, y = 0, costumes = []) {
    if (!name || !String(name).trim()) throw new Error('角色名不能为空');
    const runtime = this.getRuntime();
    const targets = runtime.targets || [];
    const dup = targets.find(t => !t.isStage && (t.getName ? t.getName() : t.name) === name);
    if (dup) throw new Error(`角色名已存在: ${name}`);
    if (typeof this.vm.createSprite !== 'function') throw new Error('vm.createSprite 不可用');
    const sprite = this.vm.createSprite(String(name));
    const newTarget = this.getTargetById(sprite.id)
      || targets.find(t => !t.isStage && (t.getName ? t.getName() : t.name) === name && (!dup || t.id !== dup.id));
    if (!newTarget) throw new Error('创建角色失败：未能定位新角色');
    newTarget.x = x;
    newTarget.y = y;
    const costumeList = Array.isArray(costumes) ? costumes : [];
    if (costumeList.length > 0) {
      for (const c of costumeList) {
        if (!c || !c.svg) continue;
        await this.addCostumeFromSvg(newTarget.id, c.svg, c.name || `造型${((newTarget.sprite && newTarget.sprite.costumes) || []).length + 1}`);
      }
    } else {
      const defaultSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#4C97FF" stroke="#3373CC" stroke-width="4"/></svg>';
      await this.addCostumeFromSvg(newTarget.id, defaultSvg, '造型1');
    }
    this.vm.emitTargetsUpdate();
    this.invalidateProjectCache();
    return {
      ok: true,
      id: newTarget.id,
      name: newTarget.getName ? newTarget.getName() : name,
      x: newTarget.x,
      y: newTarget.y
    };
  }

  /** 删除角色及其全部脚本/造型/变量；禁止删除舞台。 */
  deleteSprite(targetId) {
    const target = this.getTargetById(targetId);
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    if (target.isStage) throw new Error('禁止删除舞台');
    if (typeof this.vm.deleteSprite !== 'function') throw new Error('vm.deleteSprite 不可用');
    this.vm.deleteSprite(targetId);
    this.vm.emitTargetsUpdate();
    this.invalidateProjectCache();
    return { ok: true, deletedTargetId: targetId };
  }

  /** 创建变量（isList=false）或列表（isList=true）到指定角色。 */
  createVariable(targetId, variableName, isList = false) {
    const resolvedTargetId = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolvedTargetId);
    if (!target) throw new Error(`找不到角色: ${resolvedTargetId}`);
    if (!variableName || !String(variableName).trim()) throw new Error('变量名不能为空');
    const allVars = Object.values(target.variables || {});
    const dup = allVars.find(v => v.name === variableName);
    if (dup) throw new Error(`变量/列表已存在: ${variableName}（${dup.type === 'list' ? '列表' : '变量'}）`);
    const v = target.lookupOrCreateVariable(String(variableName), isList ? 'list' : '');
    this.vm.emitTargetsUpdate();
    this.refreshToolbox();
    this.invalidateProjectCache();
    return { ok: true, id: v.id, name: v.name, type: isList ? 'list' : 'variable' };
  }

  /** 删除指定角色的变量（isList=false）或列表（isList=true）。 */
  deleteVariable(targetId, variableName, isList = false) {
    const resolvedTargetId = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolvedTargetId);
    if (!target) throw new Error(`找不到角色: ${resolvedTargetId}`);
    const allVars = Object.values(target.variables || {});
    const v = allVars.find(x => x.name === variableName && (isList ? x.type === 'list' : x.type !== 'list'));
    if (!v) throw new Error(`找不到${isList ? '列表' : '变量'}: ${variableName}`);
    if (typeof target.deleteVariable !== 'function') throw new Error('target.deleteVariable 不可用');
    target.deleteVariable(v.id);
    this.vm.emitTargetsUpdate();
    this.refreshToolbox();
    this.invalidateProjectCache();
    return { ok: true, name: v.name, type: isList ? 'list' : 'variable' };
  }

  /** 重命名变量/列表（M1-19）：id 不变，所有引用块按 id 自动跟随；工作区刷新显示新名。 */
  renameVariable(targetId, variableName, newName) {
    const resolved = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolved);
    if (!target) throw new Error(`找不到角色: ${resolved}`);
    const all = Object.values(target.variables || {});
    const v = all.find(x => x.name === String(variableName));
    if (!v) throw new Error(`找不到变量/列表: ${variableName}`);
    const name = String(newName == null ? '' : newName).trim();
    if (!name) throw new Error('新名称不能为空');
    if (name === v.name) {
      return { ok: true, unchanged: true, id: v.id, name: v.name };
    }
    if (all.some(x => x !== v && x.name === name)) {
      throw new Error(`同角色内已存在同名变量/列表: ${name}`);
    }
    const oldName = v.name;
    v.name = name;
    this.vm.emitTargetsUpdate();
    this.vm.emitWorkspaceUpdate();
    this.invalidateProjectCache();
    return { ok: true, id: v.id, oldName, name, type: v.type === 'list' ? 'list' : 'variable' };
  }

  /** 局部变量转全局（M1-20）：变量对象移到舞台，引用积木按 id 继续有效。 */
  makeVariableGlobal(targetId, variableName) {
    const resolved = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolved);
    if (!target) throw new Error(`找不到角色: ${resolved}`);
    if (target.isStage) throw new Error('舞台上的变量本来就是全局变量');
    const v = Object.values(target.variables || {}).find(x => x.name === String(variableName));
    if (!v) throw new Error(`角色「${target.getName()}」上找不到变量/列表: ${variableName}`);
    const stage = (this.getRuntime().targets || []).find(t => t.isStage);
    if (!stage) throw new Error('当前项目没有舞台，无法转为全局变量');
    if (Object.values(stage.variables || {}).some(x => x.name === v.name)) {
      throw new Error(`舞台上已存在同名变量/列表: ${v.name}`);
    }
    delete target.variables[v.id];
    stage.variables[v.id] = v;
    this.vm.emitTargetsUpdate();
    this.vm.emitWorkspaceUpdate();
    this.invalidateProjectCache();
    return {
      ok: true,
      id: v.id,
      name: v.name,
      type: v.type === 'list' ? 'list' : 'variable',
      from: target.id,
      to: stage.id
    };
  }

  /** 列出全部广播（M1-21）。广播保存在舞台 variables 中（type=broadcast_msg）。 */
  listBroadcasts() {
    const stage = (this.getRuntime().targets || []).find(t => t.isStage);
    const list = Object.values((stage && stage.variables) || {})
      .filter(v => v.type === 'broadcast_msg')
      .map(v => ({ id: v.id, name: v.name }));
    return { ok: true, count: list.length, broadcasts: list };
  }

  /** 新建广播（M1-21）。 */
  createBroadcast(name) {
    const stage = (this.getRuntime().targets || []).find(t => t.isStage);
    if (!stage) throw new Error('当前项目没有舞台，无法创建广播');
    const n = String(name == null ? '' : name).trim();
    if (!n) throw new Error('广播名不能为空');
    if (Object.values(stage.variables || {}).some(v => v.type === 'broadcast_msg' && v.name === n)) {
      throw new Error(`广播已存在: ${n}`);
    }
    if (typeof stage.lookupOrCreateVariable !== 'function') {
      throw new Error('stage.lookupOrCreateVariable 不可用');
    }
    const v = stage.lookupOrCreateVariable(n, 'broadcast_msg');
    this.vm.emitTargetsUpdate();
    this.refreshToolbox();
    this.invalidateProjectCache();
    return { ok: true, id: v.id, name: v.name };
  }

  /** 重命名广播（M1-21）：id 不变，引用块自动跟随。 */
  renameBroadcast(oldName, newName) {
    const stage = (this.getRuntime().targets || []).find(t => t.isStage);
    if (!stage) throw new Error('当前项目没有舞台');
    const v = Object.values(stage.variables || {}).find(
      x => x.type === 'broadcast_msg' && x.name === String(oldName)
    );
    if (!v) throw new Error(`找不到广播: ${oldName}`);
    const n = String(newName == null ? '' : newName).trim();
    if (!n) throw new Error('新广播名不能为空');
    if (Object.values(stage.variables || {}).some(x => x !== v && x.type === 'broadcast_msg' && x.name === n)) {
      throw new Error(`广播已存在: ${n}`);
    }
    const prev = v.name;
    v.name = n;
    this.vm.emitTargetsUpdate();
    this.vm.emitWorkspaceUpdate();
    this.invalidateProjectCache();
    return { ok: true, id: v.id, oldName: prev, name: n };
  }

  /** 删除广播（M1-21）：同时清空所有积木里对该广播的引用，避免悬空 id。 */
  deleteBroadcast(name) {
    const stage = (this.getRuntime().targets || []).find(t => t.isStage);
    if (!stage) throw new Error('当前项目没有舞台');
    const v = Object.values(stage.variables || {}).find(
      x => x.type === 'broadcast_msg' && x.name === String(name)
    );
    if (!v) throw new Error(`找不到广播: ${name}`);
    if (typeof stage.deleteVariable !== 'function') throw new Error('stage.deleteVariable 不可用');
    let cleared = 0;
    for (const t of this.getRuntime().targets || []) {
      for (const b of Object.values((t.blocks && t.blocks._blocks) || {})) {
        for (const [fname, fv] of Object.entries(b.fields || {})) {
          const refId = fv && (fv.id || (fv.value && fv.value.id));
          if (refId === v.id) {
            b.fields[fname] = { name: fname, value: '', id: null };
            cleared += 1;
          }
        }
      }
    }
    stage.deleteVariable(v.id);
    this.vm.emitTargetsUpdate();
    this.vm.emitWorkspaceUpdate();
    this.refreshToolbox();
    this.invalidateProjectCache();
    return { ok: true, name: v.name, clearedRefs: cleared };
  }

  /** 取列表对象，校验存在且为列表。 */
  _getList(targetId, listName) {
    const target = this.getTargetById(this.resolveTargetId(targetId));
    if (!target) throw new Error(`找不到角色: ${targetId}`);
    const v = Object.values(target.variables || {}).find(
      x => x.type === 'list' && x.name === String(listName)
    );
    if (!v) throw new Error(`找不到列表: ${listName}`);
    if (!Array.isArray(v.value)) v.value = [];
    return { target, list: v };
  }

  /** 列表追加项（M1-22）；index 为 1 起插入位置，省略则追加到末尾。 */
  listAddItem(targetId, listName, item, index) {
    const { list } = this._getList(targetId, listName);
    const value = String(item);
    if (index === undefined || index === null) {
      list.value.push(value);
    } else {
      const i = Number(index);
      if (!Number.isInteger(i) || i < 1 || i > list.value.length + 1) {
        throw new Error(`插入位置越界: ${index}（可用 1–${list.value.length + 1}）`);
      }
      list.value.splice(i - 1, 0, value);
    }
    this.vm.emitTargetsUpdate();
    this.invalidateProjectCache();
    return { ok: true, name: list.name, length: list.value.length, value: list.value.slice() };
  }

  /** 删除列表第 index 项（M1-22，1 起）。 */
  listDeleteItem(targetId, listName, index) {
    const { list } = this._getList(targetId, listName);
    const i = Number(index);
    if (!Number.isInteger(i) || i < 1 || i > list.value.length) {
      throw new Error(`删除位置越界: ${index}（当前共 ${list.value.length} 项）`);
    }
    const [removed] = list.value.splice(i - 1, 1);
    this.vm.emitTargetsUpdate();
    this.invalidateProjectCache();
    return { ok: true, name: list.name, removed, length: list.value.length };
  }

  /** 替换列表第 index 项（M1-22，1 起）。 */
  listReplaceItem(targetId, listName, index, item) {
    const { list } = this._getList(targetId, listName);
    const i = Number(index);
    if (!Number.isInteger(i) || i < 1 || i > list.value.length) {
      throw new Error(`替换位置越界: ${index}（当前共 ${list.value.length} 项）`);
    }
    const prev = list.value[i - 1];
    list.value[i - 1] = String(item);
    this.vm.emitTargetsUpdate();
    this.invalidateProjectCache();
    return { ok: true, name: list.name, index: i, previous: prev, value: list.value.slice() };
  }

  /** 清空列表（M1-22）。 */
  listClear(targetId, listName) {
    const { list } = this._getList(targetId, listName);
    const count = list.value.length;
    list.value.length = 0;
    this.vm.emitTargetsUpdate();
    this.invalidateProjectCache();
    return { ok: true, name: list.name, cleared: count, length: 0 };
  }

  /** 删除指定角色的第 costumeIndex 个造型（0 起）；未传索引时删除当前造型。 */
  deleteCostume(targetId, costumeIndex) {
    const resolvedTargetId = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolvedTargetId);
    if (!target) throw new Error(`找不到角色: ${resolvedTargetId}`);
    const costumes = (target.sprite && target.sprite.costumes) || [];
    if (costumes.length <= 1) throw new Error('角色至少保留一个造型，不能删除');
    const idx = costumeIndex == null ? target.currentCostume : costumeIndex;
    if (idx < 0 || idx >= costumes.length) throw new Error(`造型序号越界: ${idx}（共 ${costumes.length} 个）`);
    const prevTarget = this.vm.editingTarget;
    const needSwitch = prevTarget !== target;
    if (needSwitch) this.vm.setEditingTarget(resolvedTargetId);
    try {
      this.vm.deleteCostume(idx, resolvedTargetId);
    } finally {
      if (needSwitch && prevTarget) this.vm.setEditingTarget(prevTarget.id);
    }
    this.invalidateProjectCache();
    return { ok: true, deletedIndex: idx, remaining: costumes.length - 1 };
  }

  /**
   * 删除自定义积木（proccode 匹配）：连带 definition 定义块、prototype 原型块、
   * 所有 procedures_call 调用块与参数 reporter，并清理父引用。
   */
  deleteCustomBlock(targetId, proccode) {
    const resolvedTargetId = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolvedTargetId);
    if (!target) throw new Error(`找不到角色: ${resolvedTargetId}`);
    if (!proccode || !String(proccode).trim()) throw new Error('proccode 不能为空');
    const dict = target.blocks._blocks || {};
    let defId = null;
    const callIds = [];
    for (const block of Object.values(dict)) {
      if (block.opcode === 'procedures_definition') {
        const protoId = block.inputs && block.inputs.custom_block && block.inputs.custom_block.block;
        const proto = protoId ? dict[protoId] : null;
        if (proto && proto.mutation && proto.mutation.proccode === proccode) defId = block.id;
      } else if (block.opcode === 'procedures_call') {
        if (block.mutation && block.mutation.proccode === proccode) callIds.push(block.id);
      }
    }
    if (!defId) throw new Error(`找不到自定义积木: ${proccode}`);
    return this.deleteBlocks(resolvedTargetId, [defId, ...callIds]);
  }

  /** 递归删除 blockId 的整条子链（含 next/inputs/shadow），并清理父块引用。 */
  _deleteSubtree(container, id) {
    const b = container._blocks[id];
    if (!b) return;
    if (b.parent) {
      const parent = container._blocks[b.parent];
      if (parent) {
        if (parent.next === id) parent.next = null;
        for (const key of Object.keys(parent.inputs || {})) {
          if (parent.inputs[key] && parent.inputs[key].block === id) parent.inputs[key].block = null;
          if (parent.inputs[key] && parent.inputs[key].shadow === id) parent.inputs[key].shadow = null;
        }
      }
    }
    container.deleteBlock(id);
  }

  /**
   * 修改指定积木输入槽内部内容（A10 "再次编辑"能力）：
   * value 为标量 → 自动建 math_number/text shadow 挂入；
   * value 为 {blocks:[...]} → 整体替换输入槽内嵌子块（reporter/布尔积木/变量胶囊等）。
   */
  setBlockInput(targetId, blockId, inputName, value) {
    const resolvedTargetId = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolvedTargetId);
    if (!target) throw new Error(`找不到角色: ${resolvedTargetId}`);
    const container = target.blocks;
    const block = container._blocks[blockId];
    if (!block) throw new Error(`找不到积木: ${blockId}`);
    const schemaMap = this._buildBlockSchemaMap();
    const blockDef = schemaMap[block.opcode];
    if (!blockDef) throw new Error(`未知积木 opcode: ${block.opcode}`);
    const inputDef = blockDef.inputs && blockDef.inputs[inputName];
    if (!inputDef) throw new Error(`积木 ${block.opcode} 没有输入槽 ${inputName}`);
    // 0) 清空旧输入子链
    const oldRef = block.inputs && block.inputs[inputName];
    if (oldRef && oldRef.block) this._deleteSubtree(container, oldRef.block);
    // 1) 标量 → shadow 块
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      const scalar = Array.isArray(value) ? value[0] : value;
      const isNumberSlot = inputDef.type === 'number' || inputDef.type === 'positive_number' || inputDef.type === 'angle' || inputDef.type === 'integer';
      const shadowOpcode = isNumberSlot ? 'math_number' : 'text';
      const shadowId = `m2i_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
      const shadowBlock = {
        id: shadowId,
        opcode: shadowOpcode,
        next: null,
        parent: null,
        inputs: {},
        fields: shadowOpcode === 'math_number'
          ? { NUM: { name: 'NUM', value: Number(scalar) || 0 } }
          : { TEXT: { name: 'TEXT', value: String(scalar) } },
        shadow: true,
        topLevel: false
      };
      container.createBlock(shadowBlock);
      block.inputs[inputName] = { name: inputName, block: shadowId, shadow: shadowId };
      container.resetCache();
      this.vm.emitWorkspaceUpdate();
      this.invalidateProjectCache();
      return { ok: true, blockId, inputName, mode: 'shadow', value: scalar };
    }
    // 2) {blocks:[...]} → 构建内嵌子链（复用规范化/校验/提升管线）
    const blocksArr = Array.isArray(value.blocks) ? value.blocks : [value];
    if (blocksArr.length === 0) throw new Error('setBlockInput 的 value.blocks 不能为空');
    const normalized = this._normalizeBlockRefs(blocksArr);
    this.validateBlocksForTarget(normalized, target);
    const ts = Date.now();
    const lifted = this._liftInputFields(normalized, schemaMap, `m2i_${ts}`);
    let innerBlocks = lifted.blocks;
    const liftShadows = lifted.shadows;
    const genericLift = this._liftGenericContentFields(innerBlocks, schemaMap, `m2g_${ts}`);
    innerBlocks = genericLift.blocks;
    const allShadows = liftShadows.concat(genericLift.shadows);
    const idMap = {};
    innerBlocks.forEach((b, idx) => {
      const key = b.id !== undefined && b.id !== null ? String(b.id) : `__auto_${idx}`;
      if (idMap[key]) throw new Error(`积木 id 重复: ${key}`);
      idMap[key] = `m2b_${ts}_${idx}`;
    });
    allShadows.forEach(sh => { idMap[sh.id] = sh.id; });
    const builtInner = innerBlocks.map((b, idx) => {
      const newId = idMap[String(b.id !== undefined && b.id !== null ? b.id : `__auto_${idx}`)];
      const bi = {
        id: newId,
        opcode: b.opcode,
        next: b.next != null ? idMap[String(b.next)] : null,
        parent: b.parent != null ? idMap[String(b.parent)] : null,
        inputs: {},
        fields: this.normalizeFields(b.fields),
        shadow: !!b.shadow,
        topLevel: false
      };
      if (b.inputs) {
        for (const [name, inp] of Object.entries(b.inputs)) {
          if (!inp) continue;
          bi.inputs[name] = {
            name,
            block: inp.block != null ? idMap[String(inp.block)] : null,
            shadow: inp.shadow != null ? idMap[String(inp.shadow)] : null
          };
        }
      }
      if (b.mutation) {
        bi.mutation = typeof b.mutation === 'string' ? b.mutation : Object.assign({ tagName: 'mutation', children: [] }, b.mutation);
      }
      return bi;
    });
    for (const bi of builtInner) container.createBlock(bi);
    for (const sh of allShadows) {
      container.createBlock({
        id: sh.id,
        opcode: sh.opcode,
        next: null,
        parent: null,
        inputs: {},
        fields: { ...sh.fields },
        shadow: true,
        topLevel: false
      });
    }
    const rootId = builtInner[0].id;
    // shadow 引用取根链最内层 shadow 块 id（无则根自身）
    const walkShadow = (id) => {
      const b = container._blocks[id];
      if (!b) return null;
      for (const inp of Object.values(b.inputs || {})) {
        if (inp && inp.shadow && container._blocks[inp.shadow]) {
          return walkShadow(inp.shadow) || inp.shadow;
        }
      }
      return b.shadow ? b.id : null;
    };
    const innerShadow = walkShadow(rootId);
    block.inputs[inputName] = { name: inputName, block: rootId, shadow: innerShadow || rootId };
    container.resetCache();
    this.vm.emitWorkspaceUpdate();
    this.refreshToolbox();
    this.invalidateProjectCache();
    return { ok: true, blockId, inputName, mode: 'blocks', rootId, innerShadow };
  }

  /** 整理（重新排布）工作区积木布局，对齐 Scratch 的"整理积木"（cleanUpBlocks）。 */
  cleanUpBlocks(targetId) {
    const resolvedTargetId = this.resolveTargetId(targetId);
    const target = this.getTargetById(resolvedTargetId);
    if (!target) throw new Error(`找不到角色: ${resolvedTargetId}`);
    const ws = this.vm.workspace;
    if (!ws || typeof ws.cleanUp !== 'function') {
      return { ok: true, skipped: true, reason: 'Blockly workspace 不可用，未执行整理' };
    }
    ws.cleanUp();
    this.invalidateProjectCache();
    return { ok: true, cleaned: true, targetId: resolvedTargetId };
  }
}

function countChain(node) {
  let n = 1;
  if (node.next) n += countChain(node.next);
  if (node.inputs) {
    for (const key of Object.keys(node.inputs)) {
      n += countChain(node.inputs[key]);
    }
  }
  return n;
}
