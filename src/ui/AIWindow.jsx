/**
 * SKY Agent 主窗口组件。
 * 窗口外壳策略：
 * - 宿主传入 chrome:false（scratch-gui 现在统一渲染 React 版 Win11Window 壳）时，本组件只渲染内容区，
 *   标题栏 / 三按钮 / 拖拽 / 缩放 / Esc 全部由宿主窗口壳负责（符合 SKYEditor 窗口化规范）；
 * - 仍兼容旧通道 windowEngine（DOM 引擎实例），该模式下同样只渲染内容区；
 * - 否则渲染内置标题栏（独立 dev 测试用），样式对齐规范：40px 恒白标题栏、8px 圆角、关闭红 #e81123。
 *
 * 布局（对齐国内主流 AI 产品）：
 * - 左侧栏：新对话按钮 + 会话列表；
 * - 右侧内容区：新会话无历史消息时显示欢迎页，首次交流后切换为消息流 + 底部输入框。
 * - AI 消息主体 = 大矩形框，内部嵌套小矩形框（思考/工具/选择框，可折叠）。
 * - 悬浮接管横条：工作期间显示顶部居中，与 ChatSession 的 pause/resume/abort 真实联动。
 * - 对话内选择框：askUser 工具经 onAskUser 回调渲染在对话流，提交后折叠并交还 LLM。
 * 会话与消息保存在 localStorage，刷新不丢失。
 */
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { ChatSession } from '../llm/chatSession.js';
import { sendChatCompletion } from '../llm/providerAdapters.js';
import { buildSystemPrompt } from '../prompts/buildSystemPrompt.js';
import { readAttachment, composeUserContent, supportsVision, MAX_FILES } from './attachments.js';
import { buildHistoryMessages } from './historySummary.js';
import {
  SessionList, WelcomePanel, MessageItem, InputBar, AgentSettingsWindow, AgentTakeoverBar, AttachmentPanel, SeaLoader,
  AgentHome, SessionPicker, AgentPluginsPage, currentUserName,
  STAGE_INDEX, stageKeyFromLabel, stageKeyForTool, stageLabelOf, advanceStage,
  DEFAULT_TYPO, normalizeTypo
} from './components.jsx';
import {
  createStreamState, createContentChannel, splitStreamPieces, splitTailMark, splitThinkPlain,
  dedupeBlocksAgainstAnswer, stageLabelOf as stageLabel, STAGE_MARK_RE, ANSWER_MARK_RE
} from './stageRouter.js';
import {
  loadAgentState, saveAgent, saveFlags, saveSessions, saveTypo, STORAGE_SCHEMA,
  loadLastSessionId, saveLastSessionId
} from './storage.js';
import './ai-window.css';

const MAX_SESSION_TITLE = 10;

// 已发送消息随会话持久化的附件正文上限（字符）：只够右侧附件栏做文本预览，
// 不保存整篇 200KB，避免 localStorage 会话存档被单个大文本撑满配额
const MESSAGE_ATT_TEXT_LIMIT = 4000;

// 启动态单例：四个域（配置/开关/排版/会话）在同一次 loadAgentState 中读取并完成一次迁移，
// 避免多次读盘 + 多次迁移；任何脏数据都在 storage.js 内部被归一，绝不把异常抛到渲染层。
let BOOT_STATE = null;
function bootState() {
  if (!BOOT_STATE) BOOT_STATE = loadAgentState();
  return BOOT_STATE;
}

// 启动策略：按 agent.startPage（home / last / picker）决定首屏进入哪一屏。
// 历史会话为空时，任何策略都落回首页（统一入口，不出现"打开后发现没东西"的空视图）。
function hasRealMessages(s) {
  return !!s && Array.isArray(s.messages) && s.messages.length > 0;
}
function resolveStartView(sessions, startPage, lastSessionId) {
  const list = Array.isArray(sessions) ? sessions : [];
  const filled = list.filter(hasRealMessages);
  if (filled.length === 0) return { id: '', home: true, picker: false, restored: false };
  if (startPage === 'last') {
    // 优先恢复"上次关闭时所在的会话"；该会话已被删除时退回最近更新的一个
    const target = filled.filter(s => s.id === lastSessionId)[0] || filled[0];
    return { id: target.id, home: false, picker: false, restored: true };
  }
  if (startPage === 'picker') return { id: '', home: true, picker: true, restored: false };
  return { id: '', home: true, picker: false, restored: false };
}

// 自动命名提示词：Agent 首次输出完成后，用真实 LLM 调用为该对话生成 ≤10 字标题
const NAMING_SYSTEM_PROMPT = '你是会话命名助手。请根据用户的第一条对话内容，为这段对话生成一个简短的中文标题，要求：概括对话主题、不超过 10 个字符、不加引号标点与任何解释。只输出标题本身。';

// 新建会话：立即进入侧栏并选中（草稿态 —— 未发送任何内容前只存在于内存，不落盘）
function createSession() {
  return { id: uid(), title: '新会话', messages: [], draft: true };
}

// 消息数组安全取值：旧数据里 messages 可能是字符串/对象/null，直接 .map 会抛错并整页白屏。
const safeMessages = list => (Array.isArray(list) ? list.filter(m => !!m && typeof m === 'object') : []);

export default function AIWindow({ bridge, windowEngine, chrome, onClose }) {
  // 启动态：配置/开关/排版/会话一次性读出（storage.js 已完成 schema 校验与 v1→v2 迁移）
  const boot = bootState();
  const [agent, setAgent] = useState(boot.agent);
  // 阅读排版（正文字号 / 行间距）：驱动 CSS 变量 --sea-font-size / --sea-line-height 实时预览
  const [typo, setTypo] = useState(boot.typo);
  // 启动策略只在首帧解析一次：home / last / picker → 初始进入的视图
  const startRef = useRef(null);
  if (!startRef.current) {
    const resolved = resolveStartView(
      boot.sessions,
      (boot.agent && boot.agent.startPage) || 'last',
      loadLastSessionId()
    );
    // 首页 / 选择会话态需要一个空会话承接输入（draft 不落盘，发送后才成为真实会话）
    if (!resolved.id) resolved.draft = { ...createSession(), boot: true };
    startRef.current = resolved;
  }
  const startView = startRef.current;
  const [sessions, setSessions] = useState(() => (
    startView.draft
      ? [startView.draft].concat((boot.sessions || []).filter(hasRealMessages))
      : boot.sessions
  ));
  const [activeId, setActiveId] = useState(startView.id || (startView.draft ? startView.draft.id : null));
  // 首页视图：true 时即使承接会话带历史也停在首页（策略 home / picker 的初始态）
  const [homeView, setHomeView] = useState(!!startView.home);
  const [pickerView, setPickerView] = useState(!!startView.picker);
  // 上次会话恢复提示：仅「策略=last 且确实自动进入了历史会话」时出现
  const [restoreTip, setRestoreTip] = useState(!!startView.restored);
  // 设置面板定位参数：从首页通知点「此处」直达「默认启动页」并高亮
  const [settingsFocus, setSettingsFocus] = useState(null);
  const [input, setInput] = useState('');
  // 输入框两枚胶囊的真实开关状态（深度思考 / 智能搜索），持久化到 localStorage
  const [inputFlags, setInputFlags] = useState(boot.flags);
  const inputFlagsRef = useRef(inputFlags);
  // 最近一次请求的真实开关快照（含工具数量与工具名清单），挂到根节点 data-last-request-flags 便于核对
  const [lastRequestFlags, setLastRequestFlags] = useState(null);
  const [streaming, setStreaming] = useState(false);
  // 会话数据加载态：首次挂载与切换/删除会话后，等新会话消息真正渲染完（两帧）再收起加载动画，
  // 避免「点了会话先看到旧消息或空白、再突然刷出长列表」的跳变。
  const [hydrating, setHydrating] = useState(true);
  const hydrateTokenRef = useRef(0);
  const beginHydrate = useCallback(() => {
    const token = hydrateTokenRef.current + 1;
    hydrateTokenRef.current = token;
    setHydrating(true);
    const done = () => {
      // 令牌校验：连续快速切换会话时，只有最后一次切换有权收起加载态
      if (hydrateTokenRef.current === token) setHydrating(false);
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(done));
    } else {
      setTimeout(done, 0);
    }
  }, []);
  // 首屏：挂载后先完成一次真实渲染（两帧）再收起，窗口打开瞬间不出现空白内容区
  useEffect(() => {
    beginHydrate();
  }, [beginHydrate]);

  // 记录"上次关闭时所在的会话"：只记有真实消息的会话，供下次「默认启动页=上次会话」恢复
  useEffect(() => {
    const cur = (Array.isArray(sessions) ? sessions : []).filter(s => s.id === activeId && hasRealMessages(s))[0];
    if (cur) saveLastSessionId(cur.id);
  }, [activeId, sessions]);

  // 恢复提示自动消失：9 秒后淡出（也可由用户点关闭按钮立即收起）
  useEffect(() => {
    if (!restoreTip) return undefined;
    const timer = window.setTimeout(() => setRestoreTip(false), 9000);
    return () => window.clearTimeout(timer);
  }, [restoreTip]);
  const [paused, setPaused] = useState(false);
  // 项目活动标志：本轮调用过任一项目读写/查看工具时为 true，驱动接管横幅显示（纯问答整轮不显示）
  const [projectActive, setProjectActive] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 待发送附件（真实本地文件读取结果）：{ id, name, size, sizeText, kind, preview?, text?, dataUrl? }
  // 仅存内存：图片预览是 base64，写 localStorage 会打满配额；持久化层只保留文件名/大小/类型
  const [attachments, setAttachments] = useState([]);
  // 右侧边栏：默认不打开（初始关闭）。收起时不渲染任何窄条/占位。
  // 打开路径只有三条：右栏首页「附件」卡片、对话区右上角开合按钮、点击对话内附件。
  const [attPanelOpen, setAttPanelOpen] = useState(false);
  // 右侧边栏当前页面：home（侧栏首页，含工作区文件/新建终端/浏览器/附件卡片）/ att（会话附件）
  const [attPanelView, setAttPanelView] = useState('home');
  // 插件页：主内容区的完整页面（与首页、新会话同级），不在右侧边栏内、不是弹窗
  const [pluginsView, setPluginsView] = useState(false);
  // 面板「收起中」：先播放 width/opacity 收起过渡，过渡结束再卸载，避免点击后瞬间消失
  const [attPanelLeaving, setAttPanelLeaving] = useState(false);
  const attLeaveTimerRef = useRef(0);
  const openAttPanel = () => {
    window.clearTimeout(attLeaveTimerRef.current);
    setAttPanelLeaving(false);
    setAttPanelOpen(true);
  };
  // 回首页：首页与新会话是两个不同页面，首页只作为入口/导航页（无左上角标题、无输入框）
  const goHome = useCallback(() => {
    setHomeView(true);
    setPluginsView(false);
    setPickerView(false);
  }, []);
  // 打开插件整页：切到主内容区完整页面，并收起右侧边栏（插件不在右栏内）
  const openPluginsPage = useCallback(() => {
    setPluginsView(true);
    setHomeView(false);
    setPickerView(false);
    window.clearTimeout(attLeaveTimerRef.current);
    setAttPanelLeaving(false);
    setAttPanelOpen(false);
  }, []);
  // 右栏「附件」卡片由 AttachmentPanel 内部 onViewChange('att') 驱动，无需额外入口函数
  const toggleAttPanel = () => {
    window.clearTimeout(attLeaveTimerRef.current);
    if (attPanelLeaving) { setAttPanelLeaving(false); return; } // 收起过程中再点 = 撤销收起
    if (!attPanelOpen) { setAttPanelOpen(true); return; }
    setAttPanelLeaving(true);
    attLeaveTimerRef.current = window.setTimeout(() => {
      setAttPanelOpen(false);
      setAttPanelLeaving(false);
    }, 190);
  };
  useEffect(() => () => window.clearTimeout(attLeaveTimerRef.current), []);
  // 点击对话内附件后的定位请求：{ item, seq }，seq 变化即触发面板重新定位该附件
  const [attFocus, setAttFocus] = useState(null);
  // 标题栏右上角「更多」菜单开合（点击外部 / Esc 收起）
  const [moreOpen, setMoreOpen] = useState(false);
  // 菜单「收起中」：先播完收起过渡再卸载，避免点击后菜单硬闪消失
  const [moreClosing, setMoreClosing] = useState(false);
  const moreTimerRef = useRef(0);
  const closeMoreMenu = () => {
    window.clearTimeout(moreTimerRef.current);
    setMoreClosing(true);
    moreTimerRef.current = window.setTimeout(() => {
      setMoreOpen(false);
      setMoreClosing(false);
    }, 140);
  };
  const toggleMoreMenu = () => {
    window.clearTimeout(moreTimerRef.current);
    if (moreClosing) { setMoreClosing(false); return; }
    if (moreOpen) { closeMoreMenu(); return; }
    setMoreOpen(true);
  };
  useEffect(() => () => window.clearTimeout(moreTimerRef.current), []);
  const [attachBusy, setAttachBusy] = useState(false);
  // 会话隔离：会话id -> ChatSession 实例（每个会话独立消息上下文，参考 gandi-plugins 按会话维护上下文）
  const sessionMapRef = useRef(new Map());
  const abortRef = useRef(null);
  const listRef = useRef(null);
  // 当前激活会话 id 的实时引用（供会话级回调过滤使用）
  const activeIdRef = useRef(null);
  // 当前请求 token：防止旧请求 finally 清理状态时误伤新请求
  const requestIdRef = useRef(null);
  // 当前正在处理的消息 id（流式更新定位用）
  const activeMsgIdRef = useRef(null);
  // 正在自动命名的会话 id 集合（防并发重复命名）
  const namingRef = useRef(new Set());
  // 本轮思考开始时间戳与"思考已结束"防重标志（思考完成后小框自动折叠并记录用时）
  const thinkingStartRef = useRef(null);
  const finishThinkingRef = useRef(null);
  // 挂起的 askUser Promise：{ blockId, resolve }
  const pendingAskRef = useRef(null);
  // 智能滚动跟随 / 程序写入落点等状态统一声明在下方「会话滚动」段落，此处不再重复声明。

  // 标题栏「更多」菜单：点击面板外部或按 Esc 收起（不劫持其它按键，与附件栏 Esc 行为一致）
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = e => {
      const t = e.target;
      if (!t || !t.closest || !t.closest('.sea-chat-tools')) closeMoreMenu();
    };
    const onKey = e => {
      if (e.key === 'Escape') closeMoreMenu();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  const activeSession = sessions.find(s => s.id === activeId) || sessions[0] || null;

  // 按会话懒创建/复用 ChatSession 实例：Map 无该会话实例时新建，
  // 并以追加用户消息前的会话历史载入上下文（history 不含 system，直接 push）。
  // 回调均捕获 sessionId，所有 setSessions 的 map 回调按 s.id === sessionId 过滤，杜绝跨会话串扰。
  const ensureSession = useCallback((sessionId, sessionMessages) => {
    let session = sessionMapRef.current.get(sessionId);
    if (!session) {
      const flags = inputFlagsRef.current;
      session = new ChatSession({
        bridge,
        agent,
        // 提示词按当前开关构建（深度思考关闭 → 禁止阶段标记；智能搜索关闭 → 声明检索工具不可用）
        systemPrompt: buildSystemPrompt(agent, {
          deepThinkEnabled: flags.deepThink,
          smartSearchEnabled: flags.smartSearch
        }),
        // M0-07：恢复历史时附加"最近工具操作摘要"，避免切回旧会话后重复执行/谎报状态
        history: buildHistoryMessages(sessionMessages),
        // 工具集按当前智能搜索开关构建（关闭时剔除检索类工具）
        runtimeFlags: {
          deepThinkEnabled: flags.deepThink,
          smartSearchEnabled: flags.smartSearch
        }
      });
      session.setCallbacks({
        onPauseChanged: pausedFlag => {
          // 暂停瞬间：封存当前思考小框，后续思考进入新小框（接管前后分段，同一大框内）
          if (pausedFlag) {
            setPaused(true);
            const mid = activeMsgIdRef.current;
            if (mid) {
              setSessions(ss => ss.map(s => (s.id === sessionId
                ? {
                    ...s,
                    messages: safeMessages(s.messages).map(x => !!x && x.id === mid
                      ? { ...x, blocks: [...x.blocks, { id: uid(), type: 'reasoning', title: '思考（接管后）', text: '', summary: '已暂停，等待恢复…' }] }
                      : x)
                  }
                : s)));
            }
          } else {
            setPaused(false);
          }
        },
        onAskUser: ({ question, options }) => new Promise(resolve => {
          const mid = activeMsgIdRef.current;
          const blockId = uid();
          pendingAskRef.current = { blockId, resolve };
          if (mid) {
            setSessions(ss => ss.map(s => (s.id === sessionId
              ? {
                  ...s,
                  messages: safeMessages(s.messages).map(x => !!x && x.id === mid
                    ? { ...x, blocks: [...x.blocks, { id: blockId, type: 'askuser', question, options, status: 'waiting' }] }
                    : x)
                }
              : s)));
          }
        }),
        onProjectActivity: active => {
          // 仅当本会话仍是当前激活会话时才更新横幅状态（避免旧会话 abort 复位影响新会话）
          if (activeIdRef.current === sessionId) setProjectActive(active);
        }
      });
      sessionMapRef.current.set(sessionId, session);
    }
    return session;
  }, [bridge, agent]);

  // 设置面板修改 Key / 模型 / 原生思考开关 / 命名语言后，同步到全部会话实例
  // （updateAgent 同步请求配置；命名语言变化需重建 systemPrompt，避免旧配置快照导致请求失败）
  useEffect(() => {
    sessionMapRef.current.forEach(session => {
      session.updateAgent(agent);
      session.setSystemPrompt(buildSystemPrompt(agent));
    });
  }, [agent]);

  // 持久化统一走 storage.js 的 save*：写入前再做一次 schema 归一，
  // 保证「内存里出现意外结构」也不会把脏数据写回 localStorage（脏数据是白屏的源头）。
  useEffect(() => {
    saveAgent(agent);
  }, [agent]);

  useEffect(() => {
    saveSessions(sessions);
  }, [sessions]);

  // 阅读排版持久化：字号 / 行间距变更即写入 localStorage（与 CSS 变量实时预览同源）
  useEffect(() => {
    saveTypo(typo);
  }, [typo]);

  // 输入框开关：ref 供请求闭包同步读取；变更即持久化（刷新保持）
  useEffect(() => {
    inputFlagsRef.current = inputFlags;
    saveFlags(inputFlags);
  }, [inputFlags]);

  // 开关变更 → 立即同步到全部会话实例：重建工具集（智能搜索）与系统提示词（两者），
  // 保证下一轮请求的 tools 数组与提示词真实反映胶囊状态。
  useEffect(() => {
    const runtimeFlags = {
      deepThinkEnabled: inputFlags.deepThink,
      smartSearchEnabled: inputFlags.smartSearch
    };
    sessionMapRef.current.forEach(session => {
      session.setRuntimeFlags(runtimeFlags);
      session.setSystemPrompt(buildSystemPrompt(agent, runtimeFlags));
    });
  }, [inputFlags, agent]);

  // 实时同步当前激活会话 id（供会话级回调过滤使用）
  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  // ===== 会话滚动：单真源状态机（用户意图 → follow）+ 单通道贴底 =====
  // 旧实现靠「一帧 suppress 标记 + expectedTop 猜测」区分程序滚动与用户滚动：
  // 流式输出时每帧都在写 scrollTop，scroll 事件一旦晚于那一帧到达，就会被判成
  // 「用户离开底部」把跟随关掉，随后内容继续增长又把人拽回底部 —— 观感就是
  // 滚动中突然松开 + 回弹。这里改成：
  //   1) 只有 follow=true 才允许写 scrollTop（唯一写入口 writeBottom / stick）；
  //   2) 每次程序写入都记录落点，scroll 事件只要仍在落点上就一律不算用户操作；
  //   3) 用户手势（滚轮上滑 / 拖拽滚动条 / 触控）立即置 follow=false，之后绝不自动拉回；
  //   4) 只有真正回到底部（距底 ≤ 8px）或点「跳至最新」才恢复跟随。
  const followRef = useRef(true);
  // 平滑滚动（跳至最新）期间的时间戳，期间滚动位置连续变化，不做任何用户判定
  const smoothUntilRef = useRef(0);
  // 上一次 scroll 事件看到的位置：用于区分「用户真的滚了」与「容器自己长高/重排」。
  // 内容增长（流式增量、思考框展开、代码块 reflow）不会改变 scrollTop，只有真实位移才算用户意图。
  const lastTopRef = useRef(0);
  // 会话切换守卫：切换时主动把 scrollTop 归零也会派发一次 scroll 事件，这段时间内的位移不算用户操作。
  const scrollGuardRef = useRef(0);
  const [showJumpLatest, setShowJumpLatest] = useState(false);

  // 消息区是否已经挂载（hydrating / 首页 / 插件页 / 新会话页时 .sea-messages 并不存在）
  const msgCount = activeSession ? safeMessages(activeSession.messages).length : 0;

  // 唯一写入口：把容器贴到底。已经贴底时不写，避免制造无意义的 scroll 事件。
  const writeBottom = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const top = Math.max(0, el.scrollHeight - el.clientHeight);
    if (Math.abs(el.scrollTop - top) <= 1) {
      lastTopRef.current = el.scrollTop;
      return;
    }
    el.scrollTop = top;
    lastTopRef.current = el.scrollTop;
  }, []);

  // 贴底请求：跟随态才生效；在布局阶段同步写，不排帧，杜绝「先画旧位置再跳」的抖动
  const stick = useCallback(() => {
    if (!followRef.current) return;
    if (typeof performance !== 'undefined' && performance.now() < smoothUntilRef.current) return;
    writeBottom();
  }, [writeBottom]);

  // 切换会话：滚动位置归零并恢复跟随（防止旧会话滚动位置串到新会话）
  useEffect(() => {
    const el = listRef.current;
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    followRef.current = true;
    smoothUntilRef.current = 0;
    lastTopRef.current = 0;
    scrollGuardRef.current = now + 400;
    setShowJumpLatest(false);
    if (el) el.scrollTop = 0;
  }, [activeId]);

  // 内容增量吸底（主通道）：流式 delta、思考框展开/折叠、代码块 reflow、图片加载……
  // 只要内容真长高，ResizeObserver 会在布局完成后、绘制前回调，此时贴底不会闪。
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver !== 'function') return undefined;
    const box = el.firstElementChild || el;
    const ro = new ResizeObserver(() => { stick(); });
    ro.observe(box);
    // 首屏 / 切会话：布局期贴一次，再补两帧覆盖字体、图片、代码块等异步 reflow
    stick();
    if (typeof requestAnimationFrame === 'function') {
      const refs = [];
      refs.push(requestAnimationFrame(() => {
        refs.push(requestAnimationFrame(() => { stick(); }));
      }));
      return () => {
        refs.forEach(id => cancelAnimationFrame(id));
        ro.disconnect();
      };
    }
    return () => ro.disconnect();
    // 依赖里必须带上「消息区是否存在」：切会话时先渲染 loading 骨架，.sea-messages 尚未挂载，
    // 效果首次执行会拿不到 ref 直接返回；若依赖不变就再也不会重连，贴底从此彻底失效。
  }, [activeId, hydrating, homeView, pluginsView, pickerView, msgCount > 0, stick]);

  // 滚动事件：只用来判断「用户是否自己离开了底部」，绝不用于触发贴底
  const handleMessagesScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    if (now < smoothUntilRef.current) return;
    const prev = lastTopRef.current;
    lastTopRef.current = el.scrollTop;
    // 会话切换瞬间的归零位移不是用户操作
    if (now < scrollGuardRef.current) return;
    // 位置没变 → 内容增高 / 重排触发的 scroll，绝不动跟随状态
    // （旧实现在这里按「距底多少」判跟随，流式增长时每帧都会把人踢出跟随，观感就是「突然松开」）
    if (Math.abs(el.scrollTop - prev) <= 1) return;
    if (el.scrollTop < prev - 1) {
      // 真实上滑：立刻脱离跟随，并给出「跳至最新」
      followRef.current = false;
      setShowJumpLatest(true);
      return;
    }
    // 下滑：只有真正落到底部（距底 ≤ 8px）才恢复跟随
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = dist <= 8;
    followRef.current = atBottom;
    setShowJumpLatest(!atBottom);
  }, []);

  // 用户上滑（滚轮）立即脱离跟随：早于 scroll 事件生效，避免「滑了 1px 又被判定贴底」
  const handleMessagesWheel = useCallback(e => {
    if (!e) return;
    if (e.deltaY < 0) {
      followRef.current = false;
      setShowJumpLatest(true);
    }
  }, []);

  // 点击「跳至最新」：平滑滚到底并恢复跟随
  const jumpToLatest = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    followRef.current = true;
    setShowJumpLatest(false);
    smoothUntilRef.current = (typeof performance !== 'undefined' ? performance.now() : 0) + 700;
    scrollGuardRef.current = 0;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    const done = () => {
      smoothUntilRef.current = 0;
      if (followRef.current) writeBottom();
    };
    if (typeof setTimeout === 'function') setTimeout(done, 320);
    else done();
  }, [writeBottom]);


  const newSession = () => {
    const s = createSession();
    // 丢弃所有「无任何消息」的空会话：未说过一句话的会话不进入列表，也不写 localStorage
    setSessions(ss => [...ss.filter(x => safeMessages(x.messages).length > 0), s]);
    setActiveId(s.id);
    setInput('');
    // 新会话是独立页面（不是首页）：左上角显示「新会话」标题，保留输入框与右上角按钮
    setHomeView(false);
    setPluginsView(false);
    setPickerView(false);
    // 新建会话没有历史消息要载入，不进加载态：直接平滑淡入新会话页，
    // 避免「点新建 → 闪一段加载动画 → 再出现页面」的跳变（观感上的"回弹"来源）
    hydrateTokenRef.current += 1;
    setHydrating(false);
  };

  // 侧栏主页能力按钮 → 宿主既有面板。
  // Agent 运行在 UMD 沙箱里，不能直接渲染宿主窗口，统一派发 sky-agent-open-panel 事件，
  // 由宿主（scratch-gui 的 GUIComponent）用同一套窗口实现响应：files → 项目资源文件窗口，terminal → 终端窗口。
  const openHostPanel = useCallback(panel => {
    if (typeof document === 'undefined') return;
    document.dispatchEvent(new CustomEvent('sky-agent-open-panel', { detail: { panel } }));
  }, []);

  const switchSession = id => {
    if (id === activeId) return;
    // 切换会话前中止进行中请求，避免旧请求流式回调继续驱动旧会话 UI 状态（串扰）
    if (streaming && abortRef.current) {
      abortRef.current.abort();
      setStreaming(false);
      setPaused(false);
    }
    // 切换前丢弃「无任何消息」的空会话（无论是否 draft），保证列表里只留真实对话
    setSessions(ss => ss.filter(x => safeMessages(x.messages).length > 0 || x.id === id));
    setActiveId(id);
    setInput('');
    setHomeView(false);
    setPluginsView(false);
    setPickerView(false);
    // 目标会话的消息列表在此帧之后才渲染，加载动画覆盖这段真实渲染窗口
    beginHydrate();
  };

  // 重命名：写入内存态（localStorage 由 sessions effect 统一持久化）；空标题不生效
  const renameSession = (id, title) => {
    const next = String(title == null ? '' : title).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!next) return;
    setSessions(ss => ss.map(s => (s.id === id ? { ...s, title: next } : s)));
  };

  // 置顶 / 取消置顶：pinned 随会话持久化，列表渲染时置顶恒排最前（SessionList 内排序）
  const togglePinSession = id => {
    setSessions(ss => ss.map(s => (s.id === id ? { ...s, pinned: !s.pinned } : s)));
  };

  // 删除对话：移除会话（localStorage 同步由 sessions effect 负责）；
  // 同时清理 Map 中的 ChatSession 实例（避免内存泄漏与上下文残留）；
  // 删除当前会话后一律回到首页：不再自动选中列表第一个会话；
  // 首页由 boot 占位会话承接（空会话不落盘），点「新会话」或直接发送才会在侧栏出现。
  const deleteSession = id => {
    sessionMapRef.current.delete(id);
    if (activeId === id && streaming && abortRef.current) {
      abortRef.current.abort();
      setStreaming(false);
      setPaused(false);
    }
    const next = sessions.filter(s => s.id !== id);
    if (activeId !== id) {
      // 删的不是当前会话：列表更新即可，当前视图不受影响
      setSessions(next);
      return;
    }
    const fresh = { ...createSession(), boot: true };
    setSessions(next.concat([fresh]));
    setActiveId(fresh.id);
    setInput('');
    setHomeView(true);
    setPickerView(false);
    setPluginsView(false);
    setRestoreTip(false);
    // 承接首页，无消息要载入，同样不进加载态以免闪动；也不向任何会话写入数据
    hydrateTokenRef.current += 1;
    setHydrating(false);
  };

  // 点击对话消息内的图片缩略图 / 文件条目：展开右侧附件面板并定位到该附件
  const handleOpenAttachment = useCallback(att => {
    if (!att) return;
    openAttPanel();
    setAttFocus({ item: att, seq: Date.now() });
  }, []);

  // askUser 选择框提交：更新对应小框为已提交（折叠），并把答案交还挂起的 Promise
  const handleAskSubmit = (blockId, value) => {
    const mid = activeMsgIdRef.current;
    if (mid) {
      setSessions(ss => ss.map(s => ({
        ...s,
        messages: safeMessages(s.messages).map(x => !!x && x.id === mid
          ? {
              ...x,
              blocks: x.blocks.map(b => b.id === blockId
                ? { ...b, status: 'submitted', summary: value }
                : b)
            }
          : x)
      })));
    }
    if (pendingAskRef.current && pendingAskRef.current.blockId === blockId) {
      const { resolve } = pendingAskRef.current;
      pendingAskRef.current = null;
      resolve(value);
    }
  };

  // 会话自动命名：Agent 完成首次输出后，用真实 LLM 调用为对话生成 ≤10 字标题
  // （概括用户第一条消息；namingRef 防并发重复命名，失败时保持「新对话」）
  const autoNameIfNeeded = useCallback(async (sessionId, userText) => {
    if (namingRef.current.has(sessionId)) return;
    namingRef.current.add(sessionId);
    try {
      const { content } = await sendChatCompletion({
        agent,
        messages: [
          { role: 'system', content: NAMING_SYSTEM_PROMPT },
          { role: 'user', content: (userText || '').slice(0, 500) }
        ]
      });
      const name = (content || '').replace(/\s+/g, ' ').trim().slice(0, MAX_SESSION_TITLE) || '新对话';
      // 无条件覆盖：发送时已写入 text.slice(0,10) 兜底标题，LLM 命名成功后替换
      setSessions(ss => ss.map(s => (s.id === sessionId ? { ...s, title: name } : s)));
    } catch (e) {
      // 命名失败：保持兜底标题（用户首条消息前 10 字）
    } finally {
      namingRef.current.delete(sessionId);
    }
  }, [agent]);

  // ===== 真实文件上传：选择器 / 拖拽拿到的 File → 读取为附件 =====
  // 文本类读取真实正文（≤200KB），图片类读取 dataURL（≤4MB），其它只登记元信息。
  // 重复文件（同名同大小）自动去重，最多 MAX_FILES 个。
  const handleAddFiles = useCallback(async files => {
    const list = Array.from(files || []);
    if (list.length === 0) return;
    setAttachBusy(true);
    try {
      const read = [];
      for (let i = 0; i < list.length; i++) {
        // 串行读取，避免同时打开过多 FileReader 拖慢主线程
        read.push(await readAttachment(list[i]));
      }
      setAttachments(prev => {
        const merged = [...prev];
        read.forEach(a => {
          if (!merged.some(x => x.name === a.name && x.size === a.size)) merged.push(a);
        });
        if (merged.length > MAX_FILES) {
          console.warn('[skyeditor-agent] 附件超过上限，已忽略：', merged.slice(MAX_FILES).map(a => a.name));
          return merged.slice(0, MAX_FILES);
        }
        return merged;
      });
    } catch (e) {
      console.warn('[skyeditor-agent] 附件读取失败：', e);
    } finally {
      setAttachBusy(false);
    }
  }, []);

  const handleRemoveAttachment = useCallback(id => {
    setAttachments(prev => prev.filter(a => a.id !== id));
  }, []);

  const send = async (textOverride) => {
    if (!activeSession) return;
    // 防御：onClick 会把 MouseEvent 传入，这里只接受字符串；保证 Enter（无参）与按钮点击（带 event）都正常
    const text = (typeof textOverride === 'string' ? textOverride : input).trim();
    // 允许"只上传附件不输入文字"发送：附件正文本身就是要处理的内容
    const pendingAtts = attachments;
    if ((!text && pendingAtts.length === 0) || streaming) return;
    setInput('');
    setAttachments([]);

    const sessionId = activeSession.id;
    // 首页/插件页发消息 → 立即进入新会话对话视图（导航页让位给消息流）
    if (homeView) setHomeView(false);
    if (pluginsView) setPluginsView(false);
    // 「初次见面」只在用户第一次真正发出消息后关闭：关窗 / 刷新不消耗，必须走到这里才写盘
    if (!agent.firstMeetDone) setAgent(a => ({ ...a, firstMeetDone: true }));
    // 本轮开关快照（请求发出瞬间冻结）：深度思考关闭 → 该条消息不渲染思考框；智能搜索关闭 → 不提供检索类工具
    const roundFlags = { ...inputFlagsRef.current };
    // 附件进入请求上下文：文本附件展开为代码块正文、图片附件按模型能力决定是否作为 image_url 内容块发送
    const vision = supportsVision(agent.modelName);
    const modelContent = composeUserContent(text, pendingAtts, vision);
    // 对话气泡展示用（仅元信息 + 本轮内存里的图片预览），assistant 侧消息不含附件
    // 右侧附件栏要能对「已发送」的历史附件继续预览 / 打开，故随消息保留 mime 与正文片段；
    // 正文按 MESSAGE_ATT_TEXT_LIMIT 截断后再持久化，避免会话存档被整篇 200KB 文本撑爆。
    const shownAtts = pendingAtts.map(a => {
      const rawText = typeof a.text === 'string' ? a.text : '';
      const keepText = rawText ? rawText.slice(0, MESSAGE_ATT_TEXT_LIMIT) : '';
      return {
        id: a.id,
        name: a.name,
        size: a.size,
        sizeText: a.sizeText,
        kind: a.kind,
        mime: a.mime,
        preview: a.preview,
        ...(keepText ? { text: keepText } : {}),
        ...(a.truncated || rawText.length > MESSAGE_ATT_TEXT_LIMIT ? { truncated: true } : {})
      };
    });
    const fallbackTitle = pendingAtts.length > 0 ? `附件：${pendingAtts[0].name}` : text;
    const userMsg = {
      id: uid(),
      role: 'user',
      content: text,
      reasoning: '',
      toolCalls: [],
      ...(shownAtts.length > 0 ? { attachments: shownAtts } : {})
    };
    const aiMsg = {
      id: uid(), role: 'assistant', content: '', reasoning: '', toolCalls: [], blocks: [],
      done: false, streaming: true,
      // noThink=true：本轮未开启深度思考，MessageItem 不渲染思考容器（工具小框裸展示）
      noThink: !roundFlags.deepThink,
      flags: { deepThink: roundFlags.deepThink, smartSearch: roundFlags.smartSearch }
    };
    // 会话隔离：懒创建/复用本会话的 ChatSession，并以追加前的历史载入上下文（恢复旧会话）
    const session = ensureSession(sessionId, activeSession.messages);
    const mid = aiMsg.id;
    activeMsgIdRef.current = mid;
    // 本轮思考计时与结束防重重置
    thinkingStartRef.current = Date.now();
    finishThinkingRef.current = null;

    // A3：标题生成时机提前——用户发送首条消息后、AI 对话输出出现前立即用 LLM 生成 ≤10 字标题
    // （下方以 text.slice(0,10) 作兜底，LLM 成功后覆盖；namingRef 防并发重复命名）
    if (activeSession.messages.length === 0) {
      autoNameIfNeeded(sessionId, fallbackTitle);
    }

    // 首次交流：草稿会话转正（A4，正式加入列表并持久化），更新会话标题（兜底前 10 字），
    // 并追加用户消息 + AI 占位消息（欢迎页随之消失）
    setSessions(ss => ss.map(s => (s.id === sessionId
      ? {
          ...s,
          draft: false,
          title: s.messages.length === 0 ? fallbackTitle.slice(0, MAX_SESSION_TITLE) : s.title,
          messages: [...s.messages, userMsg, aiMsg]
        }
      : s)));
    setStreaming(true);
    setPaused(false);

    const controller = new AbortController();
    abortRef.current = controller;
    // 请求 token：仅当 finally 时仍是本请求才清理共享状态（防止旧请求清理误伤新请求）
    const myRequest = Symbol();
    requestIdRef.current = myRequest;

    // 使用本次请求闭包内的 mid 定位消息（不依赖共享 activeMsgIdRef，杜绝中止旧请求时误 patch 新会话）
    const patchAi = updater => {
      setSessions(ss => ss.map(s => (s.id === sessionId
        ? { ...s, messages: safeMessages(s.messages).map(x => (!!x && x.id === mid ? updater(x) : x)) }
        : s)));
    };

    // ===== 思考流 / 正式回答 统一路由（提示词契约 → 阶段模块 + 正式回答框）=====
    // 契约（与 buildSystemPrompt.js 逐字一致，解析器见 ./stageRouter.js）：
    //   · 思考流按节输出独立标记行 `[[阶段:理解问题]]` → 后续文本归入该阶段模块；
    //   · 正式回答正文以独立标记行 `[[回答]]` 起头 → 其后的文本才进正式回答框。
    // 关键修正：reasoning 通道与 content 通道共用同一路由器。此前 content 通道（模型正式回答请求的
    // 正文流）只做「删掉标记」处理，导致模型写在 content 里的「拆解任务/理解问题」等阶段思考被整体
    // 灌进正式回答框——这是「思考内容被错误输出成正式回答」的直接原因。
    let thinkBuf = '';   // 思考通道未补齐的半截标记
    const streamState = createStreamState();
    // content 通道：三态标记探测 + 路由（实现见 stageRouter.js，与 node 验证脚本共用同一份代码）
    const contentChannel = createContentChannel();

    const summarize = t => t.replace(/\s+/g, ' ').trim().slice(0, 80);

    // 回答区去重状态：累计正文达到阈值后做一次「思考区 vs 回答卡」重复清理（见 stageRouter.dedupeBlocksAgainstAnswer）
    let answerAcc = '';
    let answerDeduped = false;

    // 把路由结果落到 UI：think → 阶段模块；answer → 正式回答框
    const applyPieces = (pieces, source) => {
      const thinkPieces = pieces.filter(p => p.target === 'think' && p.text && p.text.trim());
      const answerText = pieces.filter(p => p.target === 'answer').map(p => p.text).join('');
      if (thinkPieces.length) {
        patchAi(x => {
          const blocks = [...x.blocks];
          let activeStage = x.activeStage || null;
          thinkPieces.forEach(p => {
            activeStage = p.stage || activeStage;
            const st = p.stage || 'understand';
            const prev = blocks[blocks.length - 1];
            if (prev && prev.type === 'reasoning' && prev.stage === p.stage) {
              const merged = { ...prev, text: (prev.text || '') + p.text };
              merged.summary = summarize(merged.text);
              blocks[blocks.length - 1] = merged;
            } else {
              // 同一阶段在后续轮次（思考通道 content 通道各跑一遍流程）再次出现时，合并到最近一次出现的那一块，
              // 不再新建第二个同名阶段块，避免思考区出现「理解问题」等重复框。
              // 例外：流程 A 的「验证结果 → 修复问题 → 验证结果」——修复问题之后出现的二次验证必须独立成块，
              // 否则两次验证会被并到第一次那块里，用户看不到"修完又验了一遍"（这是流程 A 的必需环节，不得吞掉）。
              // 合并目标取"最后一个"同名阶段块：这样二次验证之后的流式续写会落到二次验证块里，不会碎片化
              let sameIdx = -1;
              for (let i = blocks.length - 1; i >= 0; i--) {
                if (blocks[i].type === 'reasoning' && blocks[i].stage === st) { sameIdx = i; break; }
              }
              const isReverify = sameIdx >= 0 && st === 'verify' && blocks.slice(sameIdx + 1).some(b => b.stage === 'fix');
              if (sameIdx >= 0 && !isReverify) {
                const m = { ...blocks[sameIdx], text: (blocks[sameIdx].text || '') + p.text };
                m.summary = summarize(m.text);
                blocks[sameIdx] = m;
              } else {
                blocks.push({
                  id: uid(),
                  type: 'reasoning',
                  stage: st,
                  title: stageLabel(st) || stageLabelOf(st),
                  text: p.text,
                  summary: summarize(p.text)
                });
              }
            }
          });
          return { ...x, blocks, activeStage };
        });
      }
      if (answerText) {
        // 真正开始输出正式回答正文时才折叠思考小框（此前是"首个 content delta 即折叠"，会提前收起）
        if (source === 'content') finalizeThinking();
        answerAcc += answerText;
        // 累计正文够长时做一次去重：模型常在「整理输出」阶段把答案预写一遍，再在 [[回答]] 之后
        // 重写一次，同一段内容就同时占了思考框与回答卡。这里按文本相似度把思考区里的重复段落剔除。
        const dedupeNow = !answerDeduped && answerAcc.trim().length >= 20;
        if (dedupeNow) answerDeduped = true;
        patchAi(x => {
          const content = (x.content || '') + answerText;
          const blocks = dedupeNow ? dedupeBlocksAgainstAnswer(x.blocks, content) : x.blocks;
          return { ...x, blocks, content };
        });
      }
      if (thinkPieces.length || answerText) stick();
    };

    // 思考通道（伪思考 / 原生思考链）：只可能产出 think 片段
    const appendReasoning = (delta, box = 'deep') => {
      // 无标记兜底阶段：原生思考链整段归「分析用户意图」——两套流程的分叉点是思考流的第一个
      // 阶段，前置无标记文本必须先落在这个块里，否则「理解问题」会抢在「分析用户意图」前面渲染
      // （实测：原生思考先于 content 通道的阶段标记到达，归 understand 会导致阶段顺序倒置）。
      // 其余场景 curStage 已存在，splitStreamPieces 内部优先用 curStage，本兜底不生效。
      const fallbackStage = 'intent';
      const merged = thinkBuf + (delta || '');
      thinkBuf = '';
      const { head, tail } = splitTailMark(merged);
      thinkBuf = tail;
      if (!head) return;
      // 原生思考整段归思考流，不再按 `[[阶段:…]]` 切分：模型在 reasoning 里复述阶段标记只是
      // 在模仿契约，按标记切会让思考态被推进一遍，与 content 通道的阶段块叠成重复模块
      // （改前实测思考区出现 9 个阶段块、其中 4 个是同一阶段重复）。
      applyPieces(splitThinkPlain(head, streamState, fallbackStage), 'reasoning');
    };

    // 内容通道（模型正式回答请求的正文流）：由 stageRouter 的路由器按契约切分，
    // 思考片段归阶段模块、`[[回答]]` 之后才进正式回答框。
    const appendAnswer = delta => {
      const pieces = contentChannel.feed(delta);
      if (pieces && pieces.length) applyPieces(pieces, 'content');
    };

    // 冲刷两通道残留缓冲（相位不确定时按当前路由状态归位，不丢内容）
    const flushStreamBuffers = () => {
      if (thinkBuf) {
        const b = thinkBuf;
        thinkBuf = '';
        applyPieces(splitThinkPlain(b, streamState, null), 'reasoning');
      }
      const rest = contentChannel.flush();
      if (rest && rest.length) applyPieces(rest, 'content');
    };

    // 收尾：冲刷残留 + 用 send 返回的完整 reply 兜底补齐正式回答（绝不整体覆盖已路由内容）
    const finalizeRoute = reply => {
      flushStreamBuffers();
      // reply 全文再走一次路由（校验 + 流式缺失兜底）
      const freshState = createStreamState();
      const replyPieces = splitStreamPieces(String(reply || ''), freshState, null);
      const replyAnswer = replyPieces.filter(p => p.target === 'answer').map(p => p.text).join('').trim();
      const replyPlain = String(reply || '')
        .replace(STAGE_MARK_RE, '')
        .replace(ANSWER_MARK_RE, '')
        .trim();
      patchAi(x => {
        let content = x.content || '';
        let blocks = x.blocks;
        if (!content.trim()) {
          if (replyAnswer) {
            content = replyAnswer;
          } else {
            // 「整理输出」未闭合兜底：模型只写了整理输出思考、没输出 [[回答]] 时，
            // 把最后一个整理输出阶段块的正文提升为正式回答并从思考流移除（不重复展示）
            let hitIdx = -1;
            for (let i = blocks.length - 1; i >= 0; i--) {
              if (blocks[i].type === 'reasoning' && blocks[i].stage === 'output') { hitIdx = i; break; }
            }
            if (hitIdx >= 0) {
              content = blocks[hitIdx].text || '';
              blocks = blocks.slice(0, hitIdx).concat(blocks.slice(hitIdx + 1));
            } else {
              content = replyPlain;
            }
          }
        }
        // 收尾再做一次交叉去重（流式期间只做过一次，尾部可能又产生了与回答重复的思考段落），
        // 保证同一段内容不会同时出现在思考区与回答卡。
        blocks = dedupeBlocksAgainstAnswer(blocks, content);
        return { ...x, blocks, content, done: true, streaming: false };
      });
    };

    // 思考完成（开始输出正式回答/请求结束）：小框自动折叠，大框末尾写入本次思考用时
    const finalizeThinking = () => {
      if (finishThinkingRef.current) return;
      finishThinkingRef.current = true;
      const ms = Date.now() - (thinkingStartRef.current || Date.now());
      const seconds = Math.max(1, Math.round(ms / 1000));
      patchAi(x => ({ ...x, thinkingDone: true, thinkSeconds: seconds }));
      stick();
    };

    try {
      const reply = await session.send(modelContent, {
        signal: controller.signal,
        // 深度思考：由输入框胶囊真实控制。关闭 → 不请求伪思考、不透传原生思考链、不渲染思考框；
        // 开启 → 模型原生支持则展示自带思考链，否则走伪思考分支（真实链路，非 mock）
        deepThinkEnabled: roundFlags.deepThink,
        deepThinkSupported: agent.deepThinkSupported,
        // 视觉能力：决定工具截图是否作为 image_url 多模态输入真实送进模型（M0-06）
        visionEnabled: vision,
        // 智能搜索：由输入框胶囊真实控制工具集（关闭时检索类工具既不进 schema 也无法执行）
        smartSearchEnabled: roundFlags.smartSearch,
        runtimeFlags: {
          deepThinkEnabled: roundFlags.deepThink,
          smartSearchEnabled: roundFlags.smartSearch
        },
        onDelta: delta => {
          // 注意：不再"首个 delta 即折叠思考框"——阶段思考也会经 content 通道输出，
          // 折叠时机交给路由器：只有真正进入正式回答正文（[[回答]] 之后）才 finalizeThinking。
          appendAnswer(delta);
        },
        onReasoning: (reason, meta) => {
          // 关闭深度思考时兜底拦截：即使上游误传思考流也不写入 blocks（保证不渲染思考框）
          if (!roundFlags.deepThink) return;
          // meta.box 由 ChatSession 伪思考/原生思考链路提供：intent → "分析用户意图"，deep → "深度思考"
          appendReasoning(reason, meta && meta.box);
        },
        onToolStart: tc => {
          const tname = (tc && tc.function && tc.function.name) || 'unknown';
          const targs = (tc && tc.function && tc.function.arguments) || '';
          // 阶段归属：模型的阶段标记为权威来源；若当轮未给标记，则按工具语义兜底归类
          // （读类→查询资料、写类→执行任务、检查类→验证结果、askUser→完善目标），并只前进不回退
          patchAi(x => {
            const stage = advanceStage(x.activeStage, stageKeyForTool(tname));
            return {
              ...x,
              activeStage: stage,
              blocks: [...x.blocks, { id: uid(), type: 'tool', stage, tc: { name: tname, args: targs, status: 'running' }, status: 'running' }]
            };
          });
          stick();
        },
        onToolResult: (tc, raw) => {
          const tname = (tc && tc.function && tc.function.name) || 'unknown';
          const targs = (tc && tc.function && tc.function.arguments) || '';
          patchAi(x => ({
            ...x,
            blocks: x.blocks.map(b => {
              if (b.type !== 'tool' || !b.tc) return b;
              const t = b.tc;
              if (t.name !== tname || t.args !== targs) return b;
              return {
                ...b,
                status: raw && raw.error ? 'error' : 'done',
                tc: {
                  ...t,
                  status: raw && raw.error ? 'error' : 'done',
                  ...(raw && raw.error ? { error: raw.error } : {}),
                  ...(raw && Array.isArray(raw.detailed) ? { blocks: raw.detailed } : {}),
                  ...(raw && raw.added ? { addedCount: raw.added.length } : {}),
                  ...(raw && raw.deleted ? { deleted: raw.deleted } : {}),
                  ...(raw && Array.isArray(raw.artifacts) && raw.artifacts.length ? { artifacts: raw.artifacts } : {}),
                  ...(raw && raw.ok !== undefined ? { ok: raw.ok } : {})
                }
              };
            })
          }));
          stick();
        }
      });
      finalizeThinking();
      finalizeRoute(reply);
    } catch (e) {
      if (e.name === 'AbortError') {
        finalizeThinking();
        flushStreamBuffers();
        patchAi(x => ({ ...x, content: x.content + '\n[已停止]', done: true, streaming: false }));
      } else {
        finalizeThinking();
        flushStreamBuffers();
        patchAi(x => ({ ...x, content: `请求失败: ${e.message}`, done: true, streaming: false }));
      }
    } finally {
      // 记录本轮真实请求参数快照（深度思考 / 智能搜索 / 实际下发的工具数与工具名）
      if (session.lastRequestFlags) setLastRequestFlags({ ...session.lastRequestFlags });
      // 仅当仍是本请求时才清理共享状态，避免中止旧请求后新请求刚启动即被误清
      if (requestIdRef.current === myRequest) {
        setStreaming(false);
        setPaused(false);
        activeMsgIdRef.current = null;
        abortRef.current = null;
      }
    }
  };

  const stop = () => {
    if (abortRef.current) abortRef.current.abort();
  };

  // 接管横条「接管/恢复」：真实调用 ChatSession.pause()/resume()（工具循环内 await 恢复信号）
  const handleTakeoverToggle = () => {
    const session = activeSession ? sessionMapRef.current.get(activeSession.id) : null;
    if (!session) return;
    if (paused) {
      session.resume();
    } else {
      session.pause();
    }
  };

  // 接管横条「结束」：中止当前请求与工具循环，清理工作状态
  const handleTakeoverEnd = () => {
    const session = activeSession ? sessionMapRef.current.get(activeSession.id) : null;
    if (session) session.abort();
    if (abortRef.current) abortRef.current.abort();
    setPaused(false);
  };

  // ---------- 右侧附件栏数据：本会话用户消息上的真实附件 + 输入框待发附件 ----------
  // 只做汇集与去重，不构造任何内容：消息里挂载的 attachments 即上传时 readAttachment 的产物
  // （图片带 dataUrl 预览、文本带正文、二进制仅元信息）；切换会话或增删待发附件时随之更新。
  const panelAttachments = useMemo(() => {
    const out = [];
    const seen = new Set();
    const push = a => {
      if (!a || !a.name) return;
      const key = String(a.id || `${a.name}|${a.size || 0}`);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(a);
    };
    const msgs = activeSession ? safeMessages(activeSession.messages) : [];
    msgs.forEach(m => {
      if (m && m.role === 'user' && Array.isArray(m.attachments)) m.attachments.forEach(push);
    });
    (Array.isArray(attachments) ? attachments : []).forEach(push);
    return out;
  }, [activeSession, attachments]);

  // ---------- AI 等待首字：本轮助手消息已占位但尚无任何内容 ----------
  // 只要正文、思考流、工具小框都还是空的，就属于「请求已发出、模型还没吐第一个字」，
  // 显示加载动画；首个 delta 写入后自动消失（不再像旧版一样整轮挂一个「…」）。
  const waitingFirstToken = useMemo(() => {
    if (!streaming) return false;
    const msgs = activeSession ? safeMessages(activeSession.messages) : [];
    const last = msgs.length > 0 ? msgs[msgs.length - 1] : null;
    if (!last || last.role !== 'assistant') return false;
    const hasText = typeof last.content === 'string' && last.content.trim() !== '';
    const hasReason = typeof last.reasoning === 'string' && last.reasoning.trim() !== '';
    const hasBlocks = Array.isArray(last.blocks) && last.blocks.length > 0;
    const hasTools = Array.isArray(last.toolCalls) && last.toolCalls.length > 0;
    return !hasText && !hasReason && !hasBlocks && !hasTools;
  }, [streaming, activeSession]);

  // 顶部标题栏显隐：新会话页与真实对话页都有；首页（无标题）、插件整页、选择会话、加载态不渲染，
  // 该位置留空不放任何元素（首页顶部不出现标题与右侧控件）。
  const showChatHead =
    !hydrating &&
    !pickerView &&
    !homeView &&
    !pluginsView &&
    !!activeSession;

  // 左上角标题：新会话页固定显示「新会话」，已命名的会话显示真实标题
  const chatHeadTitle = activeSession && !activeSession.boot && safeMessages(activeSession.messages).length > 0
    ? (activeSession.title || '新会话')
    : '新会话';

  return (
    <div
      className="sea-window"
      data-sky-scrollbar-wrap="1"
      data-deep-think={inputFlags.deepThink ? 'on' : 'off'}
      data-smart-search={inputFlags.smartSearch ? 'on' : 'off'}
      data-last-request-flags={
        lastRequestFlags ? JSON.stringify(lastRequestFlags) : ''
      }
    >
      {/* 标题栏已整体移除：宿主（scratch-gui 的 Win11Window 壳）始终提供系统标题栏，
           agent 侧不再自绘「SKY Agent」标题与关闭按钮，此处不留任何 DOM 占位，
           对话内容区直接贴到系统标题栏下沿。windowEngine / chrome / onClose 保留在
           签名与 props 中仅为宿主 API 兼容，不参与渲染。 */}
      <AgentTakeoverBar
        visible={projectActive}
        paused={paused}
        onTakeover={handleTakeoverToggle}
        onEnd={handleTakeoverEnd}
      />
      <div className="sea-window-main">
        <SessionList
          sessions={sessions.filter(s => safeMessages(s.messages).length > 0 || !s.boot)}
          activeId={activeSession ? activeSession.id : null}
          onNew={newSession}
          onSelect={switchSession}
          onRename={renameSession}
          onTogglePin={togglePinSession}
          onDelete={deleteSession}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenPanel={openHostPanel}
          onHome={goHome}
          onPlugins={openPluginsPage}
          page={pluginsView ? 'plugins' : (homeView || !activeSession ? 'home' : 'chat')}
        />
        <div
          className="sea-main"
          style={{
            // 阅读排版：用户可调的字号 / 行间距经 CSS 变量下发到正文区（实时预览，不必重挂载组件）
            '--sea-font-size': `${typo.fontSize}px`,
            '--sea-line-height': `${typo.lineHeight}`
          }}
        >
          {/* 窗口内标题栏：左侧当前会话名，右侧「首页 + 分隔线 + 省略号 + 侧栏开合方钮」；
              仅在真实对话视图渲染，首页 / 选择会话 / 加载态下整行不渲染（该位置留空）。 */}
          {showChatHead && (
          <div className="sea-chat-head">
            <span className="sea-chat-head-title" title={chatHeadTitle}>
              {chatHeadTitle}
            </span>
            {/* 回首页入口统一在左侧栏顶部 Logo，此处只保留更多操作与侧栏开合，避免同一功能两处入口 */}
            <div className="sea-chat-tools">
              <button
                type="button"
                className={`sea-chat-tools-btn sea-chat-tools-more${(moreOpen || moreClosing) ? ' is-open' : ''}`}
                onClick={toggleMoreMenu}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                aria-label="更多操作"
                title="更多操作"
                data-testid="sea-more-toggle"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  <circle cx="3.2" cy="8" r="1.15" />
                  <circle cx="8" cy="8" r="1.15" />
                  <circle cx="12.8" cy="8" r="1.15" />
                </svg>
              </button>
              <button
                type="button"
                className="sea-chat-tools-btn"
                onClick={toggleAttPanel}
                aria-pressed={attPanelOpen}
                aria-label={attPanelOpen ? '收起侧栏' : '展开侧栏'}
                title={attPanelOpen ? '收起侧栏' : '展开侧栏'}
                data-testid="sea-panel-toggle"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2.7" y="3.3" width="10.6" height="9.4" rx="2.4" />
                  <path d="M6.5 3.6v8.8" />
                </svg>
              </button>
              {(moreOpen || moreClosing) && (
                <div className="sea-chat-tools-menu" role="menu" data-leaving={moreClosing ? 'true' : 'false'}>
                  <button
                    type="button"
                    className="sea-chat-tools-item"
                    role="menuitem"
                    onClick={() => {
                      closeMoreMenu();
                      toggleAttPanel();
                    }}
                  >
                    {attPanelOpen ? '收起侧栏' : '展开侧栏'}
                  </button>
                  <button
                    type="button"
                    className="sea-chat-tools-item"
                    role="menuitem"
                    onClick={() => {
                      closeMoreMenu();
                      newSession();
                    }}
                  >
                    新会话
                  </button>
                  <button
                    type="button"
                    className="sea-chat-tools-item"
                    role="menuitem"
                    onClick={() => {
                      closeMoreMenu();
                      setSettingsOpen(true);
                    }}
                  >
                    Agent 设置
                  </button>
                </div>
              )}
            </div>
          </div>
          )}
          {/* 上次会话恢复提示：位于内容区顶部，不遮挡底部输入框，可关闭或 9 秒自动淡出 */}
          {restoreTip && !hydrating && (
            <div className="sea-restore-tip" role="status" data-testid="sea-restore-tip">
              <span className="sea-restore-tip-dot" aria-hidden="true" />
              <span className="sea-restore-tip-text">
                已为您打开上一次会话，修改请前往
                <button
                  type="button"
                  className="sea-restore-tip-link"
                  data-testid="sea-restore-tip-link"
                  onClick={() => {
                    // 直达「Agent 设置 → 启动与首页 → 默认启动页」并高亮该项
                    setSettingsFocus({ key: 'startPage', nonce: Date.now() });
                    setSettingsOpen(true);
                    setRestoreTip(false);
                  }}
                >
                  此处
                </button>
              </span>
              <button
                type="button"
                className="sea-restore-tip-close"
                aria-label="关闭提示"
                data-testid="sea-restore-tip-close"
                onClick={() => setRestoreTip(false)}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </div>
          )}
          {hydrating ? (
            // 会话数据加载中：与窗口打开态同一套动画，覆盖「切换会话 → 消息渲染完成」这段真实窗口
            <div className="sea-loader-pane-wrap">
              <SeaLoader variant="pane" label="正在载入会话…" />
            </div>
          ) : pickerView ? (
            <SessionPicker
              sessions={(Array.isArray(sessions) ? sessions : []).filter(hasRealMessages)}
              onPick={switchSession}
              onHome={() => setPickerView(false)}
            />
          ) : pluginsView ? (
            // 插件：主内容区完整页面（与首页、新会话同级切换），不在右侧边栏内、不是弹窗
            <AgentPluginsPage onOpenPanel={openHostPanel} onBack={goHome} />
          ) : homeView || !activeSession ? (
            // 首页：仅作为入口/导航页，左上角不显示标题、底部不显示输入框
            <AgentHome
              userName={currentUserName()}
              firstMeet={!agent.firstMeetDone}
              onPick={send}
            />
          ) : safeMessages(activeSession.messages).length === 0 ? (
            // 新会话页：独立于首页，左上角显示「新会话」，保留输入框与右上角按钮
            <div className="sea-newchat" data-testid="sea-newchat-page">
              <div className="sea-newchat-inner">
                <div className="sea-newchat-hello">开始新的会话</div>
                <div className="sea-newchat-sub">输入你的问题，或先添加图片与文件作为上下文</div>
              </div>
            </div>
          ) : (
            <div className="sea-messages" ref={listRef} onScroll={handleMessagesScroll} onWheel={handleMessagesWheel}>
              <div className="sea-messages-inner">
                {/* 渲染期最后一道防线：storage.js 已做 schema 归一，但会话数组仍可能被
                    旧数据 / 外部写入塞入 null 或非对象成员，直接 map 会在取 msg.id 时抛错，
                    整棵 React 树崩掉就是白屏。这里过滤非对象成员并给 key 兜底。 */}
                {activeSession && safeMessages(activeSession.messages).map((msg, msgIndex) => (
                  <MessageItem
                    key={msg.id || `sea-msg-${msgIndex}`}
                    msg={msg}
                    onAskSubmit={handleAskSubmit}
                    onOpenAttachment={handleOpenAttachment}
                  />
                ))}
                {waitingFirstToken && <SeaLoader variant="inline" size="sm" label="正在生成" />}
                {showJumpLatest && (
                  <button type="button" className="sea-jump-latest" onClick={jumpToLatest}>
                    跳至最新
                  </button>
                )}
              </div>
            </div>
          )}
          {/* 输入框只在「新会话页」与「真实对话页」渲染；首页（入口/导航页）与插件整页不显示 */}
          {!homeView && !pluginsView && !!activeSession && (
          <InputBar
            value={input}
            onChange={setInput}
            onSend={send}
            onStop={stop}
            streaming={streaming}
            attachments={attachments}
            onAddFiles={handleAddFiles}
            onRemoveAttachment={handleRemoveAttachment}
            attachBusy={attachBusy}
            deepThink={inputFlags.deepThink}
            smartSearch={inputFlags.smartSearch}
            onToggleDeepThink={on => setInputFlags(f => ({ ...f, deepThink: !!on }))}
            onToggleSmartSearch={on => setInputFlags(f => ({ ...f, smartSearch: !!on }))}
          />
          )}
        </div>
        <AttachmentPanel
          items={panelAttachments}
          open={attPanelOpen}
          leaving={attPanelLeaving}
          focus={attFocus}
          onToggle={toggleAttPanel}
          onOpenPanel={openHostPanel}
          view={attPanelView}
          onViewChange={setAttPanelView}
        />
      </div>
      {settingsOpen && (
        <AgentSettingsWindow
          agent={agent}
          onChange={setAgent}
          focusKey={settingsFocus ? settingsFocus.key : null}
          focusNonce={settingsFocus ? settingsFocus.nonce : 0}
          onClose={() => { setSettingsOpen(false); setSettingsFocus(null); }}
          typo={typo}
          onTypoChange={next => setTypo(normalizeTypo(next))}
          onResetTypo={() => setTypo({ ...DEFAULT_TYPO })}
        />
      )}
    </div>
  );
}

let seq = 0;
function uid() {
  seq += 1;
  return `m${Date.now()}-${seq}`;
}
