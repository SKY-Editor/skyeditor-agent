/**
 * 思考流 / 正式回答 路由核心（纯 JS，无 React 依赖，可被 node 直接加载做链路验证）
 *
 * 契约（与 src/prompts/buildSystemPrompt.js 严格一一对应）：
 * - 两套流程共用同一份阶段白名单（STAGE_KEYS），以「分析用户意图」为分叉点：
 *     流程 A（涉及当前项目内容）：分析用户意图 → 理解问题 → 拆解任务 → 查询资料 → 完善目标
 *       → 执行任务 → 验证结果 →（发现问题时）修复问题 → 验证结果 → 整理输出；
 *     流程 B（不涉及当前项目内容）：分析用户意图 → 理解问题 → 查询资料 → 整理输出。
 * - 「验证结果」允许前后出现两次（验证 → 修复 → 二次验证），两次各自独立成块，本模块
 *   不做任何"同名阶段去重"，块的分组与去重只在渲染层按出现顺序进行；
 * - 思考流阶段标记：独占一行 `[[阶段:阶段名]]`，阶段名取自 STAGE_KEYS 对应中文，逐字一致；
 * - 正式回答起点标记：独占一行 `[[回答]]`，其后的内容才是最终回答正文；
 * - 两个流式通道（reasoning 通道 / content 通道）共用同一套解析器：
 *     命中阶段标记 → 后续文本归「思考流 · 该阶段」；
 *     命中回答标记 → 后续文本归「正式回答」；
 *     无标记文本 → 沿当前模式（思考流 / 正式回答）继续。
 *   这样即使模型把整段「拆解任务」等阶段思考写在 content 通道，也不会被塞进正式回答框。
 */

export const STAGE_KEYS = [
  'intent', 'understand', 'decompose', 'research', 'refine', 'execute', 'verify', 'fix', 'output'
];

export const STAGE_LABELS = {
  intent: '分析用户意图',
  understand: '理解问题',
  decompose: '拆解任务',
  research: '查询资料',
  refine: '完善目标',
  execute: '执行任务',
  verify: '验证结果',
  fix: '修复问题',
  output: '整理输出'
};

export const STAGE_INDEX = STAGE_KEYS.reduce((acc, k, i) => {
  acc[k] = i;
  return acc;
}, {});

// 阶段中文标题 → key（标题必须与 STAGE_LABELS 完全一致才命中）
const STAGE_BY_LABEL = STAGE_KEYS.reduce((acc, k) => {
  acc[STAGE_LABELS[k]] = k;
  return acc;
}, {});

// 别名容错：模型偶尔输出简称或近义说法，这里归一化，避免整段思考落不到模块里
const STAGE_ALIASES = {
  分析意图: 'intent', 意图分析: 'intent', 理解意图: 'intent', 意图理解: 'intent',
  理解: 'understand', 理解需求: 'understand', 问题理解: 'understand', 分析问题: 'understand',
  任务拆解: 'decompose', 拆解: 'decompose', 任务分解: 'decompose',
  查询: 'research', 资料查询: 'research', 收集信息: 'research', 获取信息: 'research', 查看项目: 'research',
  完善: 'refine', 明确目标: 'refine', 方案规划: 'refine', 规划: 'refine', 深度思考: 'refine',
  执行: 'execute', 实施: 'execute', 修改: 'execute',
  验证: 'verify', 检查: 'verify', 复查: 'verify', 复验: 'verify', 再次验证: 'verify', 二次验证: 'verify',
  修复: 'fix', 修正: 'fix', 重试: 'fix',
  整理: 'output', 输出: 'output', 总结: 'output', 整理输出结果: 'output'
};

export function stageKeyFromLabel(label) {
  const raw = String(label || '').replace(/[\s"'`「」【】\[\]]/g, '').trim();
  if (!raw) return null;
  if (STAGE_BY_LABEL[raw]) return STAGE_BY_LABEL[raw];
  if (STAGE_ALIASES[raw]) return STAGE_ALIASES[raw];
  // 兜底：包含关系匹配（长标题优先，避免"理解问题"被"理解"抢先）
  const hitLabel = STAGE_KEYS.find(k => raw.indexOf(STAGE_LABELS[k]) >= 0);
  if (hitLabel) return hitLabel;
  return STAGE_ALIASES[Object.keys(STAGE_ALIASES).find(k => raw.indexOf(k) >= 0)] || null;
}

export function stageLabelOf(key) {
  return STAGE_LABELS[key] || '';
}

// 工具 → 阶段兜底归类：模型没有输出阶段标记时，按工具语义把调用挂到合理阶段，保证不丢内容
export const TOOL_STAGE = {
  askUser: 'refine',
  captureProjectContent: 'research',
  getProjectOverview: 'research',
  getTargetScripts: 'research',
  getVariables: 'research',
  getCostumes: 'research',
  getSounds: 'research',
  getCustomBlocks: 'research',
  listExtensions: 'research',
  getStageState: 'verify',
  captureStage: 'verify'
};

export function stageKeyForTool(name) {
  return TOOL_STAGE[name] || 'execute';
}

// 阶段只前进不回退（查询→执行→验证→修复 顺序递增），避免工具兜底归类把进度拉回去。
// 例外：流程 A 的「验证结果 → 修复问题 → 验证结果」要求修复后再次回到 verify，
// 因此 fix → verify 允许"回退一格"，否则复验类工具（getStageState / captureStage）会被错误归到 fix。
export function advanceStage(cur, cand) {
  if (!cand) return cur;
  if (!cur) return cand;
  if (!Object.prototype.hasOwnProperty.call(STAGE_INDEX, cand)) return cur;
  if (cur === 'fix' && cand === 'verify') return cand;
  return STAGE_INDEX[cand] >= STAGE_INDEX[cur] ? cand : cur;
}

// ---------- 标记解析 ----------
// 阶段标记：`[[阶段:理解问题]]`（兼容半角/全角冒号与括号、可选"阶段"缺省写法）
// 注意：必须先用负向先行断言排掉「回答」标记（`[[回答]]` / `[[阶段:回答]]` 归 ANSWER_MARK_RE 管），
// 否则 `[[回答]]` 会先被阶段标记吞掉并当成正文渲染进思考流。
export const STAGE_MARK_RE = /\[\[\s*(?:阶\s*段\s*[:：]\s*)?(?!\s*(?:正式)?回\s*答)([^\[\]【】\n]{1,16}?)\s*\]\]|【\s*阶段\s*[:：]\s*(?!\s*(?:正式)?回\s*答)([^\[\]【】\n]{1,16}?)\s*】/g;
// 正式回答起点标记：`[[回答]]`（兼容 `[[正式回答]]`、`[[阶段:回答]]` 的写法）
export const ANSWER_MARK_RE = /\[\[\s*(?:阶\s*段\s*[:：]\s*)?(?:正式)?回答\s*\]\]|【\s*(?:正式)?回答\s*】/g;
// 流式被切断的半截标记（`[[`、`[[阶段`、`[[阶段:理解问`、`[[回答]`、`【阶段:理解`）：
// 先缓存，等下一包补齐再判定。判据用「结构」而非枚举前缀——网关的 delta 边界不可预知，
// 枚举写法（如只认「阶/回/正」开头）会在 `[[阶` → `[[阶段` 这类中间态上漏判，把标记碎片渲染进正文。
export const TAIL_MARK_RE = /(?:\[\[[^\[\]\n]{0,24}\]{0,1}$|\[\s*$|【[^】\n]{0,24}】{0,1}$)/g;

export function createStreamState(init) {
  return {
    curStage: (init && init.curStage) || null,
    answerMode: !!(init && init.answerMode)
  };
}

/**
 * 把一段流式文本切成归属明确的内容片。
 * @param {string} text 已去掉半截标记尾巴的文本
 * @param {object} state { curStage, answerMode }（原地更新）
 * @param {string} fallbackStage 无任何标记时的兜底阶段（仅思考流生效）
 * @returns {Array<{target:'think'|'answer', stage:string|null, text:string}>}
 */
export function splitStreamPieces(text, state, fallbackStage) {
  const raw = String(text || '');
  const pieces = [];
  if (!raw) return pieces;

  const push = (target, stage, chunk) => {
    if (!chunk) return;
    pieces.push({ target, stage: target === 'answer' ? null : stage, text: chunk });
  };
  const curStageOrFallback = () => state.curStage || fallbackStage || null;
  const pushPlain = chunk => {
    if (state.answerMode) push('answer', null, chunk);
    else push('think', curStageOrFallback(), chunk);
  };

  // 合并扫描：阶段标记与回答标记按出现位置统一排序切分
  const marks = [];
  STAGE_MARK_RE.lastIndex = 0;
  let hit;
  while ((hit = STAGE_MARK_RE.exec(raw)) !== null) {
    marks.push({ index: hit.index, end: hit.index + hit[0].length, kind: 'stage', label: hit[1] || hit[2] });
  }
  ANSWER_MARK_RE.lastIndex = 0;
  while ((hit = ANSWER_MARK_RE.exec(raw)) !== null) {
    marks.push({ index: hit.index, end: hit.index + hit[0].length, kind: 'answer' });
  }
  marks.sort((a, b) => a.index - b.index);

  let last = 0;
  marks.forEach(m => {
    if (m.index > last) pushPlain(raw.slice(last, m.index));
    if (m.kind === 'answer') {
      state.answerMode = true;
      last = m.end;
      return;
    }
    const key = stageKeyFromLabel(m.label);
    if (key) {
      state.curStage = key;
      state.answerMode = false;
      last = m.end;
    } else {
      // 不是合法阶段名（普通 [[xxx]] 文本）：原样保留，绝不吞内容
      pushPlain(raw.slice(m.index, m.end));
      last = m.end;
    }
  });
  if (last < raw.length) pushPlain(raw.slice(last));
  return pieces;
}

/**
 * 从缓冲串中剥离待补齐的半截标记。
 * @returns {{head:string, tail:string}}
 */
export function splitTailMark(buffer) {
  const raw = String(buffer || '');
  // 取「最靠右」的匹配：缓冲区里可能有多处 `[[`，只有最后一段才是待补齐的半截标记
  TAIL_MARK_RE.lastIndex = 0;
  let m;
  let best = null;
  while ((m = TAIL_MARK_RE.exec(raw)) !== null) {
    best = { index: m.index, text: m[0] };
    if (TAIL_MARK_RE.lastIndex <= m.index) break;
  }
  TAIL_MARK_RE.lastIndex = 0;
  if (!best) return { head: raw, tail: '' };
  return { head: raw.slice(0, best.index), tail: best.text };
}

/**
 * 思考通道（模型原生 reasoning_content）专用切分。
 * 原生思考是模型的内部推理，不是给前端分节的正式输出：里面出现的 `[[阶段:…]]` 只是模型在
 * 复述契约、罗列阶段清单，若仍按标记切分，同一份内容会在思考区膨胀成多个阶段框（实测
 * 改前 9 个阶段块、两轮重复）。因此这里整段归 think，只剥离可能漏出的契约标记字样。
 * @param {string} text
 * @param {object} state { curStage, answerMode }（只读，不改思考态）
 * @param {string} fallbackStage
 */
export function splitThinkPlain(text, state, fallbackStage) {
  const raw = String(text || '');
  if (!raw) return [];
  const stage = (state && state.curStage) || fallbackStage || 'understand';
  const clean = stripMarks(raw);
  if (!clean.trim()) return [];
  return [{ target: 'think', stage, text: clean }];
}

// ---------- 思考区 / 回答区 去重（同一段内容不得既进思考区又进回答卡）----------
const normText = s => String(s || '').replace(/[\s\u3000]+/g, '');

// 该行正文与回答正文的「8 字滑窗命中率」：回答里出现过的措辞越多，值越高
function gramOverlap(lineCore, answerNorm, win) {
  const w = win || 8;
  if (!lineCore || !answerNorm || lineCore.length < w || answerNorm.length < w) return 0;
  const grams = new Set();
  for (let i = 0; i + w <= answerNorm.length; i++) grams.add(answerNorm.slice(i, i + w));
  let hit = 0;
  let total = 0;
  for (let i = 0; i + w <= lineCore.length; i++) {
    total += 1;
    if (grams.has(lineCore.slice(i, i + w))) hit += 1;
  }
  return total ? hit / total : 0;
}

/**
 * 行级去重：剔除思考文本中「与正式回答重复」的行。
 * 模型常把成品答案写进 `[[阶段:整理输出]]`，再在 `[[回答]]` 之后重写一遍，用户会看到同一段
 * 内容占两个框。判据（满足其一即视为重复行）：①去掉列表/序号/「回答：」前缀后整行被回答正文
 * 完整包含；②该行 8 字滑窗命中率 ≥ ratio。只删重复行，保留阶段标题与独有思考内容，不吞信息。
 */
/**
 * 片段级剥离：把思考文本中「与正式回答逐字相同」的片段从原位置删掉。
 * 行级剥离只能整行删，处理不了模型把答案直接接在阶段正文后面（同一行）的情况：
 *   例：「直接回答即可在Scratch中，x坐标的正方向是向右……」
 * 这里用 12 字滑窗在归一化文本上命中答案 gram，命中连续段长度 ≥ win 才删，
 * 保证只删与正式回答逐字重复的片段，不吞思考独有内容。
 */
export function stripAnswerSpans(text, answerText, win = 12) {
  const src = String(text || '');
  const ansNorm = normText(answerText);
  if (ansNorm.length < win) return src;
  const idx = [];
  let norm = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (!/\s/.test(ch)) { norm += ch; idx.push(i); }
  }
  if (norm.length < win) return src;
  const grams = new Set();
  for (let i = 0; i + win <= ansNorm.length; i++) grams.add(ansNorm.slice(i, i + win));
  const hit = new Array(norm.length).fill(false);
  for (let i = 0; i + win <= norm.length; i++) {
    if (grams.has(norm.slice(i, i + win))) {
      for (let k = i; k < i + win; k++) hit[k] = true;
    }
  }
  const remove = new Array(src.length).fill(false);
  let dropped = 0;
  let i = 0;
  while (i < norm.length) {
    if (!hit[i]) { i++; continue; }
    let j = i;
    while (j < norm.length && hit[j]) j++;
    if (j - i >= win) {
      for (let k = i; k < j; k++) remove[idx[k]] = true;
      dropped += j - i;
    }
    i = j;
  }
  if (!dropped) return src;
  let out = '';
  for (let k = 0; k < src.length; k++) if (!remove[k]) out += src[k];
  return out.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

export function stripDuplicateLines(text, answerText, ratio = 0.6, minLen = 10) {
  const src = String(text || '');
  const answer = normText(answerText);
  if (!answer || answer.length < minLen) return src;
  const kept = src.split('\n').filter(line => {
    const plain = normText(line);
    if (plain.length < 6) return true;
    const core = plain.replace(/^(?:[-*•·>]+|\d+[.、)）]|[（(]\d+[)）]|回答[:：]?|答[:：])/g, '');
    if (core.length < minLen) return true;
    if (answer.indexOf(core) >= 0) return false;
    return gramOverlap(core, answer) < ratio;
  });
  const joined = kept.join('\n').replace(/\n{3,}/g, '\n\n');
  // 行级剥离后还剩「答案与思考挤在同一行」的情况，再做一次片段级剥离，确保答案只留在回答卡。
  return stripAnswerSpans(joined, answerText).trim();
}

/** 对 blocks 内所有思考块正文做一次「与正式回答重复」清洗；无变化时返回原数组（避免多余渲染） */
export function dedupeBlocksAgainstAnswer(blocks, answerText) {
  if (!Array.isArray(blocks) || !String(answerText || '').trim()) return blocks;
  let changed = false;
  const out = [];
  blocks.forEach(b => {
    if (!b || b.type !== 'reasoning' || typeof b.text !== 'string') { out.push(b); return; }
    const cleaned = stripDuplicateLines(b.text, answerText);
    if (!cleaned.trim()) {
      // 整块都只是回答的复述 → 整块丢弃，避免思考区留下只有标题的空阶段模块
      changed = true;
      return;
    }
    if (cleaned !== b.text) {
      changed = true;
      out.push({ ...b, text: cleaned, summary: cleaned.replace(/\s+/g, ' ').trim().slice(0, 80) });
    } else {
      out.push(b);
    }
  });
  return changed ? out : blocks;
}

// ---------- content 通道（模型正式回答请求的正文流）----------
// 契约要求：思考以 `[[阶段:…]]` 起头、回答以 `[[回答]]` 起头。但部分模型/网关不遵守契约，
// 若不区分就会把整段思考塞进正式回答框。因此这里做「标记探测」三态：
//   unknown → 先缓冲少量文本探测标记（出现标记 → marked；超阈值仍无 → plain）
//   marked  → 严格按标记路由
//   plain   → 整套输出都当作正式回答（兼容不遵守契约的模型，保持原行为）
// 该实现同时被 UI（AIWindow）与 node 端链路验证脚本复用，保证「验证的不是另一份假实现」。
// 探测判据：只要流的开头看起来像标记（`[[` / `【`），就继续等它闭合；
// 一旦开头是普通正文，立刻判定 plain 并放行（不给无标记模型带来任何延迟）。
// 注意不能用"delta 包数"当判据——流式切片大小由网关决定，逐字投喂时会把标记切碎误判成正文。
export const CONTENT_MARK_PROBE_CHARS = 240;

function probeVerdict(pre) {
  const t = String(pre || '').replace(/^\s+/, '');
  if (!t) return 'wait';
  if (t.startsWith('[[')) {
    if (/^\[\[[^\[\]\n]{0,24}?\]\]/.test(t)) return 'mark';
    return t.length > CONTENT_MARK_PROBE_CHARS ? 'plain' : 'wait';
  }
  if (t.startsWith('【')) {
    if (/^【[^】\n]{0,24}?】/.test(t)) return 'mark';
    return t.length > CONTENT_MARK_PROBE_CHARS ? 'plain' : 'wait';
  }
  return 'plain';
}

function stripMarks(text) {
  // 只剥离「合法阶段名 / 回答」的标记；正文里天然存在的 `[[某个双链]]` 这类方括号文本必须原样保留，
  // 否则会静默吞掉用户内容。
  STAGE_MARK_RE.lastIndex = 0;
  const a = String(text || '').replace(STAGE_MARK_RE, (m, g1, g2) => (stageKeyFromLabel(g1 || g2) ? '' : m));
  STAGE_MARK_RE.lastIndex = 0;
  ANSWER_MARK_RE.lastIndex = 0;
  const b = a.replace(ANSWER_MARK_RE, '');
  ANSWER_MARK_RE.lastIndex = 0;
  return b;
}

export function createContentChannel(init) {
  const state = createStreamState(init);
  let buf = '';
  let pre = '';
  let mode = 'unknown';
  return {
    get mode() { return mode; },
    get state() { return state; },
    feed(delta) {
      const merged = buf + String(delta || '');
      buf = '';
      const { head, tail } = splitTailMark(merged);
      buf = tail;
      if (!head) return [];
      // plain 模式：整段即正式回答（仍剥离可能漏出的标记，避免用户看到契约字样）
      if (mode === 'plain') return [{ target: 'answer', stage: null, text: stripMarks(head) }];
      if (mode === 'unknown') {
        pre += head;
        const verdict = probeVerdict(pre);
        if (verdict === 'wait') return [];
        const chunk = pre;
        pre = '';
        if (verdict === 'mark') {
          mode = 'marked';
          return splitStreamPieces(chunk, state, null);
        }
        mode = 'plain';
        return [{ target: 'answer', stage: null, text: stripMarks(chunk) }];
      }
      return splitStreamPieces(head, state, null);
    },
    // 流结束：吐出残留缓冲（半截标记残片 + 探测期文本）
    flush() {
      const out = [];
      if (buf) {
        const rest = buf;
        buf = '';
        out.push(...splitStreamPieces(rest, state, null));
      }
      if (pre) {
        const rest = pre;
        pre = '';
        out.push(...splitStreamPieces(rest, state, null));
      }
      return out;
    }
  };
}
