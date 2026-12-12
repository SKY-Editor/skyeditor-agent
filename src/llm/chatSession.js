/**
 * 对话会话管理：维护消息历史，执行"LLM -> 工具调用 -> 结果回传"循环。
 * 支持：暂停/恢复 gate（用户接管时挂起工具循环）、中止、对话内 askUser 选择框。
 */
import { sendChatCompletion } from './providerAdapters.js';
import { executeTool, buildToolSchemas, AskUserError, PROJECT_TOOL_NAMES } from '../tools/index.js';
import { formatToolResultForModel } from '../tools/toolResult.js';

const MAX_TOOL_ROUNDS = 40;

// A6：LLM 工具参数 JSON 容错解析。
// 模型偶发输出不完整/截断/多余尾逗号的 arguments 会导致 JSON.parse 崩溃
// （典型报错：Expected ',' or ']' after array element in JSON at position 996）。
// 依次尝试：原始解析 → 尾部多余逗号清理 → 截断到最后一个合法前缀 → 括号补全 →
// 单引号转双引号 → 最外层键值对近似提取；全部失败返回 {}（不崩溃），
// 并把解析失败提示注入 tool 消息，便于模型下一轮自行修正。
function repairJsonCandidates(raw) {
  const s = String(raw || '').trim();
  if (!s) return [];
  const list = [];
  const push = t => { try { JSON.parse(t); list.push(t); } catch (e) { /* 继续尝试 */ } };
  // 1. 尾部多余逗号（如 {..., "x": 1,} 或数组 [a, b,]）
  push(s.replace(/,\s*([}\]])/g, '$1'));
  // 2. 截断到最后一个可能完整的前缀（从长到短，处理半截 token）
  for (let i = s.length; i > 0; i--) {
    const cut = s.slice(0, i);
    try { JSON.parse(cut); list.push(cut); break; } catch (e) { /* 继续 */ }
  }
  // 3. 括号补全：仅补缺失的 } 与 ]（截断场景）
  const openC = (s.match(/\{/g) || []).length;
  const closeC = (s.match(/\}/g) || []).length;
  const openB = (s.match(/\[/g) || []).length;
  const closeB = (s.match(/\]/g) || []).length;
  if (openC > closeC || openB > closeB) {
    push(s + ']'.repeat(Math.max(0, openB - closeB)) + '}'.repeat(Math.max(0, openC - closeC)));
  }
  // 4. 单引号转双引号（模型偶尔用单引号包裹 JSON）
  push(s.replace(/'/g, '"'));
  return list;
}

function safeParseToolArgs(raw) {
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (e) { /* fallthrough */ }
  for (const cand of repairJsonCandidates(raw)) {
    try { return JSON.parse(cand); } catch (e) { /* 继续 */ }
  }
  // 最后兜底：提取最外层对象内的键值对（正则近似），失败返回空对象
  try {
    const trimmed = raw.replace(/^[\s\S]*?\{/, '{');
    const obj = {};
    const re = /"([^"]+)"\s*:\s*("(?:[^"\\]|\\.)*"|[-+0-9.eE]+|true|false|null|\{[^{}]*\}|\[[^\[\]]*\])/g;
    let m;
    while ((m = re.exec(trimmed))) {
      try { obj[m[1]] = JSON.parse(m[2]); } catch (e2) { obj[m[1]] = m[2].replace(/^"|"$/g, ''); }
    }
    return obj;
  } catch (e3) {
    return {};
  }
}

// 修改类落地工具：任一成功即视为"修改已落地"（防幻觉总结判定用）
const MODIFY_EXEC_TOOLS = new Set([
  'addBlocks', 'addCustomBlock', 'deleteBlocks', 'setBlockField', 'setBlockMutation',
  'setVariableValue', 'addCostumeFromSvg', 'updateCostumeSvg', 'addCostumeFromFile',
  'createVariable', 'createList', 'renameVariable', 'deleteVariable', 'deleteList', 'loadExtension',
  'createSprite', 'deleteSprite', 'deleteCostume', 'deleteCustomBlock', 'setBlockInput',
  'cleanUpBlocks', 'switchTarget'
]);

// 正式回答兜底：工具循环结束后模型返回空 content（部分模型在工具轮后不输出总结文本）时，
// 追加一次"输出最终总结"指令重试，确保修改类任务结束后必然产生正式回答文本。
// 与防幻觉机制共用：提示中结构化注入本轮真实工具结果，强制模型逐条如实转述。
const FINALIZE_REMINDER_BASE = '【请输出最终总结】本轮实际工具调用记录如下（这是真实结果，必须逐条如实转述，严禁编造成功或失败）：\n';
function buildFinalizeReminder(ledger) {
  const lines = (ledger || []).map((t, i) =>
    `${i + 1}. ${t.name}(${t.args}) -> ${t.ok ? '成功' : '失败'}${t.error ? '：' + t.error : ''}`
  ).join('\n') || '（本轮未产生任何工具调用）';
  // 零修改落地：没有任何修改类工具成功（读取类工具成功不算修改落地）
  const noLanding = (ledger || []).length > 0 && !ledger.some(t => t.ok && MODIFY_EXEC_TOOLS.has(t.name));
  return FINALIZE_REMINDER_BASE + lines + '\n' +
    '要求：\n' +
    `① ${noLanding ? '本轮没有任何修改类工具成功落地（读取类工具成功不算修改）：禁止声称"已成功/已完成/已添加/已为"，必须如实说明哪些工具失败、失败原因与项目当前实际状态（哪些改动没有发生）。' : '若有工具失败或修改未落地：如实转述失败的工具与原因，并说明项目当前实际状态；若工具全部成功：逐条总结你实际完成的修改（涉及的角色、积木/脚本、变量等）。'}\n` +
    '② 不要输出空内容、不要只输出"好的/已完成"这类空话，也不要再请求用户自己动手操作。请直接输出正式回答。';
}

// 本端兜底总结：模型两次都拒绝输出正式回答（空 content）时，基于真实工具结果生成，
// 确保工具循环结束（无论成败）必然渲染一次正式回答文本。
function buildFallbackAnswer(ledger, userText) {
  if (!ledger || ledger.length === 0) {
    return `抱歉，本轮没有产生任何工具执行结果，未能完成修改。请描述具体想修改的内容，我再尝试执行。`;
  }
  const okList = ledger.filter(t => t.ok);
  const failList = ledger.filter(t => !t.ok);
  let s = '本轮工具执行结果：';
  if (okList.length) {
    s += `成功 ${okList.length} 项（${okList.map(t => t.name).join('、')}）；`;
  } else {
    s += '没有任何工具成功执行；';
  }
  if (failList.length) {
    s += `失败 ${failList.length} 项：${failList.map(t => `${t.name}(${t.args})${t.error ? '：' + t.error : ''}`).join('；')}。`;
  }
  s += '以上为真实结果，本次任务未完全完成。请告知我下一步处理方向。';
  return s;
}

// 执行兜底提醒：当用户任务疑似"修改类"（要求创建/添加/修改/删除项目元素或做一个游戏/项目/功能），
// 而模型在正式回答阶段未发起任何工具调用就想直接输出文本时，追加一次提醒并重试，
// 强制模型继续执行修改类任务的实现步骤，避免"分析完意图后直接输出分析内容就结束"。
const EXECUTION_REMINDER = '【执行提醒】根据五步工作流程，请先判断本条任务属于哪一类：\n' +
  '- 若属于修改类需求（用户要求创建/添加/修改/删除项目元素，如积木、脚本、角色、变量、列表、造型、声音、扩展，或做一个游戏/项目/功能）：你现在**必须**调用相应工具实际执行修改（如 captureProjectContent / getProjectOverview 获取项目内容，createSnapshot 保存快照，addBlocks 添加积木，setBlockField / setBlockMutation 修改字段，deleteBlocks 删除积木，setVariableValue 改变量，addCostumeFromSvg / updateCostumeSvg 造型等），完成修改并通过工具核验后再输出最终回答。严禁只输出方案、分析或修改建议而不调用任何工具；第三步的分析内容不能替代执行。\n' +
  '- 若确属纯分析/问答类需求（用户只要信息、解释或建议，不要求改动项目）：可直接输出回答，忽略本条提醒。\n' +
  '请继续。';

// 修改类任务的启发式关键词：命中任意一个即视为"疑似修改类"，触发执行兜底提醒。
const MODIFY_HINT_PATTERN = /(创建|添加|加一|加上|加个|加一个|新增|制作|做一个|做个|搭建|搭一个|生成|写一个|编写|修改|改成|改变|删除|删掉|移除|移动|新建|(把|让|使)[^，。！？]{0,15}(变成|改成|改为|设为|换成|设置为)|让.{0,20}(动|说|走|跳|转|变|播放|隐藏|显示|加|减|得分|加分|计数|碰到|碰撞|接住|收集|增加|减少)|(分数|得分|碰到|碰撞|接住|收集|计数).{0,10}(加|减|变|增加|减少)|给.*(加|添加|创建|做)|(积木|脚本|角色|变量|列表|造型|声音|扩展|游戏|项目).*(加|建|改|删|做|写|生成|创建))/;

function looksLikeModification(text) {
  if (!text) return false;
  return MODIFY_HINT_PATTERN.test(text);
}

export class ChatSession {
  /**
   * @param {object} opts
   *   bridge: EditorBridge 实例
   *   agent: { provider, baseUrl, apiKey, modelName }
   *   systemPrompt: string
   *   history: 载入的历史消息数组（不含 system；追加在 system 之后，用于切换回旧会话时恢复上下文）
   */
  constructor({ bridge, agent, systemPrompt, history, runtimeFlags }) {
    this.bridge = bridge;
    this.agent = agent;
    // 输入框两枚胶囊的真实运行开关（默认全开，与上一轮视觉还原状态一致）
    this.runtimeFlags = {
      deepThinkEnabled: true,
      smartSearchEnabled: true,
      ...(runtimeFlags || {})
    };
    // 工具集由「智能搜索」开关决定：关闭即剔除检索类工具（真实参与，非装饰）
    this.tools = buildToolSchemas({ searchEnabled: this.runtimeFlags.smartSearchEnabled });
    this.messages = [{ role: 'system', content: systemPrompt }];
    if (Array.isArray(history)) {
      this.messages.push(...history);
    }
    // 暂停/恢复/中止 gate 状态
    this._paused = false;
    this._aborted = false;
    this._resumeResolvers = [];
    this._abortController = null;
    this._onPauseChanged = null;
    this._onAskUser = null;
    this._onProjectActivity = null;
    // 项目活动标志：本轮调用过任一项目读写/查看工具即置 true，驱动接管横幅显示
    this._projectActive = false;
    // M0-05：本轮工具产生的非文本产物（截图等），供下一轮多模态请求使用
    this._pendingArtifacts = [];
  }

  reset() {
    const system = this.messages[0];
    this.messages = [system];
    this._paused = false;
    this._aborted = false;
    this._resumeResolvers = [];
  }

  // A14：长内容理解优化——每次请求前压缩超长 tool 返回，避免项目内容/工具结果过大
  // 导致上下文溢出或模型理解困难；压缩发生在"发送给模型"之前，不破坏本端台账。
  _compressHistoryIfNeeded() {
    const TOOL_CONTENT_LIMIT = 6000;
    const TOOL_CONTENT_KEEP = 2000;
    this.messages = this.messages.map(m => {
      if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > TOOL_CONTENT_LIMIT) {
        return {
          ...m,
          content: m.content.slice(0, TOOL_CONTENT_KEEP) +
            `\n…[工具返回过长已截断，省略 ${m.content.length - TOOL_CONTENT_KEEP} 字符；如需要完整数据请调用对应读取工具重新获取]`
        };
      }
      return m;
    });
  }

  /**
   * 构造本次请求的消息数组（M0-06）。
   * 工具截图以"一条临时 user 多模态消息"附加在末尾：
   * - 不写入 this.messages，避免 base64 在历史中反复膨胀；
   * - 仅视觉模型发送图片；非视觉模型消费掉产物，只保留工具结果里的文字说明。
   */
  _buildRequestMessages(visionEnabled) {
    const messages = [...this.messages];
    const images = (this._pendingArtifacts || []).filter(a => a && a.type === 'image' && a.dataUrl);
    if (!images.length) return messages;
    this._pendingArtifacts = [];
    if (!visionEnabled) return messages;
    // 单轮最多附带 3 张，避免一次请求体积过大
    const picked = images.slice(-3);
    messages.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text: '[工具截图：舞台当前画面，供你观察。若画面与用户描述或预期不符，先说明差异再修改。]'
        },
        ...picked.map(img => ({ type: 'image_url', image_url: { url: img.dataUrl } }))
      ]
    });
    return messages;
  }

  /**
   * 同步最新模型配置（设置面板修改 Key / 模型 / 服务商后必须调用，
   * 否则会话仍持有创建时的旧配置快照，请求会失败）。
   */
  updateAgent(agent) {
    this.agent = agent;
  }

  /**
   * 同步「深度思考 / 智能搜索」两枚胶囊的运行开关。
   * 智能搜索切换会立即重建工具集（下一轮请求的 tools 数组随之变化），
   * 深度思考切换影响下一轮是否请求/展示思考流。
   * 返回归一化后的当前开关（供 UI 与取证使用）。
   */
  setRuntimeFlags(flags = {}) {
    const next = { ...this.runtimeFlags, ...(flags || {}) };
    const searchChanged = next.smartSearchEnabled !== this.runtimeFlags.smartSearchEnabled;
    this.runtimeFlags = next;
    if (searchChanged) {
      this.tools = buildToolSchemas({ searchEnabled: next.smartSearchEnabled });
    }
    return { ...this.runtimeFlags };
  }

  setSystemPrompt(prompt) {
    this.messages[0] = { role: 'system', content: prompt };
  }

  /**
   * 注册回调：
   * onPauseChanged(isPaused): 暂停/恢复状态变化（UI 驱动横条按钮文案与思考框分段）
   * onAskUser({question, options}): 返回 Promise，UI 渲染对话内选择框，resolve 用户提交结果
   */
  setCallbacks({ onPauseChanged, onAskUser, onProjectActivity }) {
    if (typeof onPauseChanged === 'function') this._onPauseChanged = onPauseChanged;
    if (typeof onAskUser === 'function') this._onAskUser = onAskUser;
    if (typeof onProjectActivity === 'function') this._onProjectActivity = onProjectActivity;
  }

  /** 项目活动状态更新：置位 _projectActive 并通知 UI（驱动接管横幅显示/隐藏）。 */
  _setProjectActive(active) {
    this._projectActive = active;
    if (this._onProjectActivity) this._onProjectActivity(active);
  }

  /** 暂停当前工作流：工具循环在检查点 await 恢复信号，不中断对话。 */
  pause() {
    if (this._paused) return;
    this._paused = true;
    if (this._onPauseChanged) this._onPauseChanged(true);
  }

  /** 恢复当前工作流：释放所有等待中的检查点。 */
  resume() {
    if (!this._paused) return;
    this._paused = false;
    if (this._resumeResolvers.length > 0) {
      const resolvers = this._resumeResolvers.splice(0);
      resolvers.forEach(r => r());
    }
    if (this._onPauseChanged) this._onPauseChanged(false);
  }

  /** 中止当前请求与工具循环（abort），并解除暂停等待。 */
  abort() {
    if (this._aborted) return;
    this._aborted = true;
    if (this._abortController) {
      try { this._abortController.abort(); } catch (e) { /* noop */ }
    }
    // 解除暂停等待，让循环检测到 aborted 后退出
    this._paused = false;
    if (this._resumeResolvers.length > 0) {
      const resolvers = this._resumeResolvers.splice(0);
      resolvers.forEach(r => r());
    }
    if (this._onPauseChanged) this._onPauseChanged(false);
    // 结束/中止即复位项目活动（隐藏接管横幅）
    this._setProjectActive(false);
  }

  isPaused() { return this._paused; }
  isAborted() { return this._aborted; }

  /** 工具执行与请求间隙的暂停检查点：暂停时挂起，直到 resume()/abort() 释放。 */
  async _waitIfPaused() {
    while (this._paused) {
      await new Promise(resolve => this._resumeResolvers.push(resolve));
    }
  }

  /** 组装本次 send 的 AbortSignal：外部 signal 与内部 abort() 控制器合并。 */
  _makeSignal(externalSignal) {
    const local = new AbortController();
    this._abortController = local;
    if (externalSignal) {
      if (externalSignal.aborted) local.abort();
      else externalSignal.addEventListener('abort', () => local.abort(), { once: true });
    }
    return local.signal;
  }

  /**
   * 伪深度思考（分两段）：额外发不带工具的请求，按"五步执行流程"分阶段输出思考。
   * - phase='intent'：第一步拆解用户意图，展示在"分析用户意图"小框；
   * - phase='deep'  ：后续方案推理/重规划，展示在"深度思考"小框。
   * 不注入任何项目内容，不与项目绑定；若对话历史已有真实工具结果（如项目快照），
   * 模型可自然参考，但思考请求不主动注入。
   * 输出经 onReasoning 流式转发（带 {box:'intent'|'deep'} 元数据）；思考指令只进
   * thinkMessages，不进正式对话历史。
   * 历史踩坑约束：禁止冗长风险清单、冗长方案与复述系统工作流程（不得回归）。
   * 失败时降级为简短提示（仅在思考区展示，不追加正文）。
   */
  async _fakeReasoning({ onReasoning, signal, phase = 'deep' }) {
    if (!onReasoning) return '';
    const thinkInstruction = phase === 'intent'
      ? '先不要给出最终答案。只针对用户刚刚提出的最后一条消息（本次任务）分析用户意图；' +
        '不要复述系统提示词中的工作流程。' +
        '请用中文输出（合计不超过 120 字）：\n' +
        '① 用户意图：一句话概括用户想做什么；\n' +
        '② 需求拆解：用户需求的关键点、难点或隐含前提。\n' +
        '禁止输出风险担忧、冗长方案和重复内容。'
      : '先不要给出最终答案。只针对用户刚刚提出的最后一条消息（本次任务）继续深度思考；' +
        '不要复述系统提示词中的工作流程。' +
        '请用中文输出（合计不超过 150 字）：\n' +
        '① 方案推理：打算怎么做及为什么，2-3 个要点，含必要取舍，不展开细节；\n' +
        '② 待确认：不确定或需要用户选择/澄清的点，没有则写"无"。\n' +
        '禁止输出风险担忧、冗长方案和重复内容。';
    // 构造思考请求上下文：system + 最近 6 条 user/assistant（过滤 tool 结果，
    // 避免巨型项目快照/长脚本 JSON 冲淡注意力导致跑题），再追加思考指令。
    const recent = [];
    for (let i = this.messages.length - 1; i >= 0 && recent.length < 6; i--) {
      const m = this.messages[i];
      if (m.role === 'tool') continue;
      recent.unshift(m);
    }
    const thinkMessages = [
      this.messages[0],
      ...recent,
      {
        role: 'user',
        content: thinkInstruction
      }
    ];
    let collected = '';
    try {
      await sendChatCompletion({
        agent: this.agent,
        messages: thinkMessages,
        tools: undefined,
        signal,
        onText: text => {
          collected += text;
          if (onReasoning) onReasoning(text, { box: phase === 'intent' ? 'intent' : 'deep' });
        }
      });
    } catch (e) {
      if (signal && signal.aborted) return collected;
      if (onReasoning) onReasoning('（思考请求失败，已跳过思考直接回答）');
    }
    return collected;
  }

  /**
   * 深度思考阶段出现「② 待确认」项时，实际发起用户确认（经 onAskUser 渲染确认框），
   * 拿到答复后注入消息历史并继续正式回答；未配置 onAskUser 或用户未答复时，
   * 采用合理默认假设继续（在最终回答中说明）。
   */
  async _handleDeepConfirmIfNeeded(deepText, signal) {
    if (!deepText || typeof deepText !== 'string' || !this._onAskUser) return;
    const idx = deepText.indexOf('待确认');
    if (idx < 0) return;
    // 提取「待确认」标记后的首句问题文本
    const tail = deepText.slice(idx + '待确认'.length).replace(/^[：:\s]*/, '');
    const question = tail.split(/[。；;\n]/)[0].trim();
    if (!question || question === '无') return;
    if (this._aborted) throw new Error('请求已中止');
    await this._waitIfPaused();
    const answer = await this._onAskUser({
      question: `深度思考阶段发现需要确认的点：${question}`,
      options: []
    });
    const ans = answer === undefined || answer === null ? '' : String(answer).trim();
    this.messages.push({
      role: 'user',
      content: ans
        ? `（深度思考待确认项答复）用户确认：${ans}。请按此答复继续执行任务。`
        : '（深度思考待确认项未获明确答复）请采用你认为最合理的默认方案继续执行任务，并在最终回答中说明你所作的假设。'
    });
  }

  /**
   * 发送用户消息并返回最终回复文本。
   * @param {string} userText
   * @param {object} callbacks
   *   onDelta, onReasoning, onToolStart, onToolResult, signal
   *   deepThinkEnabled: 用户是否开启"深度思考"按钮
   *   deepThinkSupported: 当前模型是否原生支持思考链（reasoning_content）
   *   开启深度思考但模型不支持时，自动走"伪深度思考"：先请求一次纯分析过程作为思考展示，再正式回答。
   */
  async send(userText, callbacks = {}) {
    // 本轮开关快照：请求开始即冻结，流式过程中用户切换胶囊只影响下一轮，保证本轮链路自洽。
    // deepThinkEnabled：是否走思考流（关闭 → 不请求伪思考、不透传原生思考）；可由 callbacks 覆盖。
    // smartSearchEnabled：检索类工具是否参与本轮（决定 tools 数组与执行拦截）。
    const flags = {
      ...this.runtimeFlags,
      ...(callbacks.runtimeFlags || {})
    };
    const deepThinkEnabled = callbacks.deepThinkEnabled !== undefined
      ? !!callbacks.deepThinkEnabled
      : !!flags.deepThinkEnabled;
    const smartSearchEnabled = !!flags.smartSearchEnabled;
    const activeTools = buildToolSchemas({ searchEnabled: smartSearchEnabled });
    this.tools = activeTools;
    // M0-05：每轮开始清空上一轮遗留的图片产物，避免跨轮累积
    this._pendingArtifacts = [];
    // 本轮请求参数留档（供 UI / 控制台核对开关是否真实进入请求）
    this.lastRequestFlags = {
      deepThinkEnabled,
      deepThinkSupported: !!callbacks.deepThinkSupported,
      smartSearchEnabled,
      toolCount: activeTools.length,
      tools: activeTools.map(t => (t.function && t.function.name) || '')
    };
    const { onDelta, onReasoning, onToolStart, onToolResult, signal, deepThinkSupported = false, visionEnabled = false } = callbacks;
    try {
      this.messages.push({ role: 'user', content: userText });
      const mergedSignal = this._makeSignal(signal);

      // 伪深度思考：模型不支持原生思考时，先请求第一段"分析用户意图"（拆解用户意图）；
      // "深度思考"（方案推理）延迟到首次工具调用完成后执行，使思考夹在工具调用之间、
      // 按"意图分析 → 查看项目/获取信息 → 深度思考 → 执行修改 → 总结"的顺序展示。
      if (deepThinkEnabled && !deepThinkSupported) {
        if (this._aborted) throw new Error('请求已中止');
        await this._waitIfPaused();
        await this._fakeReasoning({ onReasoning, signal: mergedSignal, phase: 'intent' });
      }

      // 执行兜底：同一轮 send 内最多提醒一次（防止死循环）；提醒后模型仍判定为纯问答则直接接受其回答
      let executionReminded = false;
      let finalizeReminded = false;
      // 伪深度思考的"深度思考"段是否已插入（首次工具轮后 / 最终回答前补插，只插一次）
      let deepInserted = false;
      // 插入伪思考"深度思考"段：基于当前（含工具结果）上下文做方案推理，再处理待确认项
      const insertDeepReasoning = async () => {
        if (deepInserted) return;
        deepInserted = true;
        const deepText = await this._fakeReasoning({ onReasoning, signal: mergedSignal, phase: 'deep' });
        await this._handleDeepConfirmIfNeeded(deepText, mergedSignal);
      };
      // 本轮真实工具结果台账（name/参数摘要/成败/错误），正式回答阶段结构化注入提示，防幻觉式成功总结
      const toolLedger = [];
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (this._aborted) throw new Error('请求已中止');
        await this._waitIfPaused();
        // A14：长内容理解优化——请求前压缩超长工具返回，防止上下文膨胀
        this._compressHistoryIfNeeded();
        const resp = await sendChatCompletion({
          agent: this.agent,
          messages: this._buildRequestMessages(visionEnabled),
          tools: activeTools,
          signal: mergedSignal,
          onText: onDelta,
          // 展示策略：
          // - 未开启深度思考：不透传模型原生 reasoning_content（避免无关思考链混入消息流）；
          // - 开启且模型原生支持：透传原生思考链展示；
          // - 开启但模型不支持（伪思考分支）：正式回答请求不透传原生 reasoning_content，
          //   避免"伪思考 + 原生思考"两段思考叠加。
          onReasoning: (deepThinkEnabled && !deepThinkSupported) ? undefined : (deepThinkEnabled ? onReasoning : undefined)
        });

        if (!resp.toolCalls || resp.toolCalls.length === 0) {
          const text = resp.content || '';
          // 伪思考模式：尚未插入"深度思考"（纯问答/模型未调工具场景），
          // 在输出正式回答前补插一次思考，保证开启深度思考时必有"深度思考"小框
          if (deepThinkEnabled && !deepThinkSupported) {
            await insertDeepReasoning();
            continue;
          }
          // 疑似修改类任务但模型未发起任何工具调用就想直接结束（无论是否输出文本）：
          // 追加一次执行提醒并重试，强制进入"第四步·执行（修改类）"实际执行修改，避免分析完直接结束
          if (!executionReminded && looksLikeModification(userText)) {
            executionReminded = true;
            this.messages.push({ role: 'user', content: EXECUTION_REMINDER });
            continue;
          }
          // 正式回答兜底：工具循环结束后模型返回空 content（部分模型工具轮后不输出总结文本）时，
          // 追加一次"输出最终总结"重试，确保必有正式回答文本
          if (!finalizeReminded && !text.trim()) {
            finalizeReminded = true;
            this.messages.push({ role: 'user', content: buildFinalizeReminder(toolLedger) });
            continue;
          }
          // 双保险：重试后模型仍输出空内容时，本端基于真实工具结果生成兜底总结，绝不空白
          if (finalizeReminded && !text.trim()) {
            const fallback = buildFallbackAnswer(toolLedger, userText);
            this.messages.push({ role: 'assistant', content: fallback });
            return fallback;
          }
          // 防幻觉式成功总结：本轮发生过工具调用、但没有任何修改类工具成功落地时，
          // 若模型措辞疑似"成功"，注入真实台账提示纠偏并重试一次
          const landed = toolLedger.some(t => t.ok && MODIFY_EXEC_TOOLS.has(t.name));
          const looksSuccess = /(已成功|成功(添加|完成|为|给)|已添加|已为|已完成|已经完成|已生成|已创建)/.test(text);
          if (!landed && looksSuccess && !finalizeReminded) {
            finalizeReminded = true;
            this.messages.push({ role: 'user', content: buildFinalizeReminder(toolLedger) });
            continue;
          }
          this.messages.push({ role: 'assistant', content: text });
          return text;
        }

        this.messages.push({
          role: 'assistant',
          content: resp.content || null,
          tool_calls: resp.toolCalls.map(tc => ({ id: tc.id, type: tc.type, function: { name: (tc.function && tc.function.name) || '', arguments: (tc.function && tc.function.arguments) || '' } }))
        });

        for (const tc of resp.toolCalls) {
          if (this._aborted) throw new Error('请求已中止');
          await this._waitIfPaused();
          const toolName = tc && tc.function && tc.function.name;
          if (!toolName) {
            // 防御：模型返回的 tool_calls 缺 function.name（异常格式），按工具失败处理并继续，避免运行时崩溃
            this.messages.push({
              role: 'tool',
              tool_call_id: (tc && tc.id) || '',
              content: '工具调用格式错误: tool_calls 缺少 function.name'
            });
            continue;
          }
          // 项目活动驱动横幅：执行项目读写/查看工具前置位；send 结束（finally）或 abort 时复位
          if (PROJECT_TOOL_NAMES.has(toolName)) this._setProjectActive(true);
          let result;
          // A6：工具参数 JSON 容错解析（截断/尾逗号/单引号/括号缺失等），解析失败不再崩溃，
          // 而是返回 {} 并把解析失败提示注入 tool 消息，让模型下一轮用正确格式重试
          let parsedFailed = false;
          const args = (() => {
            try {
              return JSON.parse(tc.function.arguments || '{}');
            } catch (e) {
              const recovered = safeParseToolArgs(tc.function.arguments);
              if (recovered && Object.keys(recovered).length > 0) return recovered;
              parsedFailed = true;
              return {};
            }
          })();
          const argsSummary = JSON.stringify(args).slice(0, 200);
          try {
            if (onToolStart) onToolStart(tc);
            const raw = await executeTool(this.bridge, toolName, args, { searchEnabled: smartSearchEnabled });
            // M0-05：按体积分级，不再无差别 slice(0, 20000)；图片转 artifact 不进正文。
            const formatted = formatToolResultForModel(raw);
            result = formatted.content;
            if (formatted.artifacts.length) {
              this._pendingArtifacts.push(...formatted.artifacts);
            }
            toolLedger.push({
              name: toolName,
              args: argsSummary,
              ok: true,
              preview: String(result).slice(0, 160),
              resultBytes: formatted.bytes,
              resultLevel: formatted.level
            });
            // 将结构化工具结果回传 UI（积木卡片展示 / 错误标记 / 截图预览）
            if (onToolResult) {
              if (raw !== null && typeof raw === 'object') {
                onToolResult(tc, raw);
              } else if (formatted.artifacts.length) {
                onToolResult(tc, { ok: true, artifacts: formatted.artifacts });
              }
            }
          } catch (e) {
            if (e instanceof AskUserError) {
              // askUser：不是失败，而是需要用户在对话内选择/输入。
              // 经 onAskUser 回调渲染选择框，用户提交后结果作为工具返回值交还 LLM。
              if (!this._onAskUser) {
                result = JSON.stringify({ ok: false, error: 'askUser 回调未配置' });
                toolLedger.push({ name: toolName, args: argsSummary, ok: false, error: 'askUser 回调未配置' });
              } else {
                const userAnswer = await this._onAskUser({ question: e.question, options: e.options });
                result = JSON.stringify({ ok: true, userAnswer: userAnswer === undefined || userAnswer === null ? '' : String(userAnswer) });
                toolLedger.push({ name: toolName, args: argsSummary, ok: true, preview: 'askUser 已答复' });
              }
            } else {
              result = `工具执行失败: ${e.message || String(e)}`;
              toolLedger.push({ name: toolName, args: argsSummary, ok: false, error: e.message || String(e) });
              if (onToolResult) {
                onToolResult(tc, { error: e.message || String(e) });
              }
            }
          }
          this.messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: (parsedFailed
              ? '[参数解析警告] 模型返回的 tool_calls.arguments 不是合法 JSON，本端已按空参数执行并可能失败。下次调用请确保 arguments 是完整合法的 JSON 字符串（勿截断、勿用单引号、勿留尾逗号）。\n'
              : '') + String(result)
          });
        }

        // 伪思考"深度思考"段：首次工具轮执行完成后插入（此时消息历史已含本轮的
        // 查看/获取结果），让"深度思考"小框夹在工具调用之间、按顺序展示，
        // 而不是堆在开头沉底。
        if (deepThinkEnabled && !deepThinkSupported) {
          await insertDeepReasoning();
        }
      }

      throw new Error('对话超过最大工具轮数');
    } finally {
      // 整轮结束（正常返回 / 超轮数 / 中止）复位项目活动，隐藏接管横幅
      this._setProjectActive(false);
    }
  }
}
