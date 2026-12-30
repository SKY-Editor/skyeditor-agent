/**
 * ★ Agent 本地存储层（版本化 + 防御性解析 + 旧数据迁移）
 *
 * 问题根因（已用持久化 profile 复现）：
 *   旧版本写进 localStorage 的数据形态与当前渲染层不兼容（content 为对象/数组、blocks 非数组、
 *   块成员为 null、会话缺 id/title）。旧代码只有 try/catch 包住 JSON.parse，
 *   脏数据能解析成功但渲染阶段抛错，整棵 React 树崩掉 → 页面白屏（无痕模式没有旧数据才正常）。
 *
 * 本层三项硬约束：
 *   1) 解析绝不抛错：任何异常都回落到默认值，且把原始脏数据备份到 QUARANTINE_KEY 便于排查；
 *   2) 逐字段 schema 校验与归一：非法值丢弃/纠正，文本字段强制转字符串；
 *   3) 版本号 + 迁移：SCHEMA_KEY 记录数据版本，v1（无版本键）数据自动迁移到 v2 并写回。
 *
 * 该文件不依赖 React，可被 node 直接 require 做链路验证。
 */
import { toText, safeBlocks } from './textSafe.js';

export const STORAGE_SCHEMA = 2;

export const STORAGE_KEYS = {
  config: 'skyeditor-agent-config-v1',
  flags: 'skyeditor-agent-input-flags-v1',
  sessions: 'skyeditor-agent-sessions-v1',
  lastSession: 'skyeditor-agent-last-session-v1',
  typo: 'skyeditor-agent-typo-v1',
  // 数据版本号（新增键，旧版本没有）
  schema: 'skyeditor-agent-schema-version',
  // 脏数据隔离区：解析失败或形状不可用时，原始字符串备份到这里，绝不静默丢弃
  quarantine: 'skyeditor-agent-quarantine',
  // 启动页默认值迁移标记（旧版默认 last → 新版默认 newchat，只自动迁移一次）
  startPageDefaultMigration: 'skyeditor-agent-startpage-newchat-v1'
};

export const DEFAULT_AGENT = {
  provider: 'deepseek',
  baseUrl: '',
  apiKey: '',
  modelName: 'deepseek-chat',
  deepThinkSupported: false,
  namingLanguage: 'auto',
  // 默认启动页：newchat = 新建会话（默认）；home = 首页信息流；last = 继续上次会话；picker = 选择会话
  startPage: 'newchat',
  // 首次见面提示：仅当用户第一次创建会话并成功发出第一条消息后才置真并永久保留
  firstMeetDone: false
};

const PROVIDER_IDS = ['deepseek', 'openai', 'zhipu', 'moonshot', 'qwen', 'custom'];
const NAMING_LANGS = ['auto', 'zh', 'en', 'mixed'];
export const START_PAGES = ['newchat', 'home', 'last', 'picker'];
const BLOCK_TYPES = ['reasoning', 'tool', 'askuser'];
// 自动命名标题上限（LLM 侧仍按 ≤10 字生成）；用户手动重命名放宽到 40 字，
// 两者共用同一套归一逻辑，避免重命名后的长标题在下次刷新被截断丢失。
const SESSION_TITLE_MAX = 10;
const SESSION_TITLE_RENAME_MAX = 40;

const hasLS = () => {
  try {
    return typeof localStorage !== 'undefined' && !!localStorage;
  } catch (e) {
    return false;
  }
};

function rawGet(key) {
  if (!hasLS()) return null;
  try {
    return localStorage.getItem(key);
  } catch (e) {
    return null;
  }
}

function rawSet(key, value) {
  if (!hasLS()) return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e) {
    // 配额满 / 隐私模式禁写：不抛错，功能降级为「本次会话内存态」
    return false;
  }
}

/**
 * 安全读取：返回 { value, ok, raw, reason }
 * ok=false 时 value 一定是调用方给的兜底值，调用方无需再判断类型。
 */
export function safeRead(key, fallback) {
  const raw = rawGet(key);
  if (raw == null) return { value: fallback, ok: false, raw, reason: 'empty' };
  try {
    const parsed = JSON.parse(raw);
    return { value: parsed, ok: true, raw, reason: 'ok' };
  } catch (e) {
    quarantine(key, raw, `JSON.parse failed: ${e && e.message}`);
    return { value: fallback, ok: false, raw, reason: 'parse-error' };
  }
}

/** 把不可用的原始数据备份到隔离区（只保留最近 5 条，避免无限增长） */
export function quarantine(key, raw, reason) {
  const prev = safeRead(STORAGE_KEYS.quarantine, []);
  const list = Array.isArray(prev.value) ? prev.value : [];
  list.push({
    key,
    reason: toText(reason),
    at: new Date().toISOString(),
    size: raw ? String(raw).length : 0,
    sample: String(raw == null ? '' : raw).slice(0, 2000)
  });
  rawSet(STORAGE_KEYS.quarantine, JSON.stringify(list.slice(-5)));
}

// ---------- 各域归一化 ----------

export function sanitizeAgent(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const provider = PROVIDER_IDS.indexOf(src.provider) >= 0 ? src.provider : DEFAULT_AGENT.provider;
  return {
    provider,
    baseUrl: toText(src.baseUrl),
    apiKey: toText(src.apiKey),
    modelName: toText(src.modelName) || DEFAULT_AGENT.modelName,
    deepThinkSupported: !!src.deepThinkSupported,
    namingLanguage: NAMING_LANGS.indexOf(src.namingLanguage) >= 0 ? src.namingLanguage : 'auto',
    startPage: START_PAGES.indexOf(src.startPage) >= 0 ? src.startPage : DEFAULT_AGENT.startPage,
    firstMeetDone: !!src.firstMeetDone
  };
}

export function sanitizeFlags(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    deepThink: src.deepThink !== false,
    smartSearch: src.smartSearch !== false
  };
}

export const DEFAULT_TYPO = { fontSize: 15, lineHeight: 1.55 };
export const TYPO_LIMITS = {
  fontSize: { min: 13, max: 18, step: 0.5 },
  lineHeight: { min: 1.35, max: 1.9, step: 0.05 }
};

export function normalizeTypo(input) {
  const src = input && typeof input === 'object' ? input : {};
  const clamp = (v, lim, dft) => {
    const n = Number(v);
    if (!isFinite(n) || n <= 0) return dft;
    return Math.min(lim.max, Math.max(lim.min, n));
  };
  return {
    fontSize: clamp(src.fontSize, TYPO_LIMITS.fontSize, DEFAULT_TYPO.fontSize),
    lineHeight: clamp(src.lineHeight, TYPO_LIMITS.lineHeight, DEFAULT_TYPO.lineHeight)
  };
}

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function sanitizeToolCall(tc) {
  if (!isObj(tc)) return null;
  return {
    name: toText(tc.name),
    args: toText(tc.args),
    status: toText(tc.status) || 'done',
    ...(tc.error ? { error: toText(tc.error) } : {}),
    ...(Array.isArray(tc.blocks) ? { blocks: safeBlocks(tc.blocks) } : {}),
    ...(tc.addedCount != null ? { addedCount: Number(tc.addedCount) || 0 } : {}),
    ...(Array.isArray(tc.deleted) ? { deleted: tc.deleted.filter(isObj) } : {}),
    ...(tc.ok !== undefined ? { ok: !!tc.ok } : {})
  };
}

function sanitizeBlock(b, i) {
  if (!isObj(b)) return null;
  const type = BLOCK_TYPES.indexOf(b.type) >= 0 ? b.type : 'reasoning';
  const out = {
    id: toText(b.id) || `migrated-b${i}`,
    type,
    ...(b.stage ? { stage: toText(b.stage) } : {}),
    ...(b.title ? { title: toText(b.title) } : {}),
    ...(b.summary ? { summary: toText(b.summary) } : {}),
    ...(b.status ? { status: toText(b.status) } : {})
  };
  if (type === 'reasoning') out.text = toText(b.text);
  if (type === 'askuser') {
    out.question = toText(b.question);
    out.options = Array.isArray(b.options) ? b.options.map(toText) : [];
  }
  if (type === 'tool') {
    out.tc = sanitizeToolCall(b.tc);
    out.status = toText(b.status) || 'done';
  }
  return out;
}

function sanitizeAttachment(a, i) {
  if (!isObj(a)) return null;
  const name = toText(a.name).trim();
  if (!name) return null;
  const kind = ['text', 'image', 'binary'].indexOf(a.kind) >= 0 ? a.kind : 'binary';
  const size = Number(a.size);
  return {
    id: toText(a.id) || `att-migrated-${i}`,
    name,
    kind,
    size: isFinite(size) && size > 0 ? size : 0,
    sizeText: toText(a.sizeText) || '',
    // 只持久化元信息：附件正文与图片预览是 base64，写进 localStorage 会瞬间打满配额，
    // 历史会话里保留"上传过什么"，需要重读时由用户重新上传。
    ...(a.truncated ? { truncated: true } : {})
  };
}

function sanitizeMessage(m, i) {
  if (!isObj(m)) return null;
  const role = m.role === 'user' ? 'user' : 'assistant';
  const content = toText(m.content);
  const rawBlocks = safeBlocks(m.blocks);
  let blocks = rawBlocks.map(sanitizeBlock).filter(Boolean);
  // v1 → v2 迁移：旧消息没有 blocks，只有 reasoning / toolCalls 两个字段
  if (blocks.length === 0 && role === 'assistant') {
    if (m.reasoning) {
      blocks.push({ id: `migrated-r${i}`, type: 'reasoning', title: '深度思考', text: toText(m.reasoning) });
    }
    if (Array.isArray(m.toolCalls)) {
      m.toolCalls.forEach((tc, ti) => {
        const safe = sanitizeToolCall(tc);
        if (safe) blocks.push({ id: `migrated-t${i}-${ti}`, type: 'tool', tc: safe, status: safe.status });
      });
    }
  }
  const msg = {
    id: toText(m.id) || `migrated-m${i}`,
    role,
    content,
    blocks,
    done: role === 'assistant' ? m.done !== false : true,
    streaming: false,
    ...(m.thinkingDone ? { thinkingDone: true } : {}),
    ...(m.thinkSeconds != null ? { thinkSeconds: Number(m.thinkSeconds) || 1 } : {}),
    ...(m.noThink ? { noThink: true } : {}),
    ...(Array.isArray(m.attachments)
      ? (() => {
          const atts = m.attachments.map(sanitizeAttachment).filter(Boolean);
          return atts.length > 0 ? { attachments: atts } : {};
        })()
      : {}),
    ...(isObj(m.flags) ? { flags: { deepThink: !!m.flags.deepThink, smartSearch: !!m.flags.smartSearch } } : {})
  };
  return msg;
}

export function sanitizeSession(s, i) {
  if (!isObj(s)) return null;
  const messages = (Array.isArray(s.messages) ? s.messages : [])
    .map(sanitizeMessage)
    .filter(Boolean);
  const title = toText(s.title).trim();
  return {
    id: toText(s.id) || `migrated-s${i}-${Date.now()}`,
    title: (title || '新对话').slice(0, SESSION_TITLE_RENAME_MAX),
    messages,
    // 置顶：列表排序的唯一依据（置顶会话恒排最前），随会话一起持久化
    pinned: !!s.pinned,
    draft: false
  };
}

// 空会话判定：无任何消息（含草稿会话）即为空，重载/刷新后不保留
export function isEmptySession(s) {
  return !s || !Array.isArray(s.messages) || s.messages.length === 0;
}

export function sanitizeSessions(input) {
  if (!Array.isArray(input)) return null;
  const list = input.map(sanitizeSession).filter(Boolean);
  return list.length > 0 ? list : null;
}

// ---------- 对外 load：带迁移与写回 ----------

function markSchema() {
  rawSet(STORAGE_KEYS.schema, String(STORAGE_SCHEMA));
}

function currentSchema() {
  const r = safeRead(STORAGE_KEYS.schema, null);
  const n = Number(r.value);
  return isFinite(n) && n > 0 ? n : 1; // 无版本键视为 v1
}

/**
 * 读取全部本地状态并完成一次迁移（幂等）。
 * 返回 { agent, flags, typo, sessions, schema, migrated, notes }
 */
export function loadAgentState() {
  const notes = [];
  const from = currentSchema();

  const agentRaw = safeRead(STORAGE_KEYS.config, null);
  const agent = sanitizeAgent(agentRaw.value);
  // 旧版默认 startPage='last' 会随配置一起落盘，无法区分「显式选择上次会话」与「沿用旧默认」；
  // 通过一次性迁移标记把旧默认切到新版默认 'newchat'，之后用户手动改回 last 会永久保留。
  let migratedStartPage = false;
  try {
    const migrationDone = typeof localStorage !== 'undefined'
      && localStorage.getItem(STORAGE_KEYS.startPageDefaultMigration) === '1';
    if (!migrationDone) {
      if (agentRaw.ok && agentRaw.value && typeof agentRaw.value === 'object' && agentRaw.value.startPage === 'last') {
        agent.startPage = 'newchat';
        migratedStartPage = true;
        notes.push('config: 默认启动页已从 last 迁移为 newchat');
      }
      rawSet(STORAGE_KEYS.startPageDefaultMigration, '1');
    }
  } catch (e) { /* 存储不可用时忽略，本次按新默认运行 */ }
  if (migratedStartPage) rawSet(STORAGE_KEYS.config, JSON.stringify(agent));
  if (agentRaw.ok && JSON.stringify(agentRaw.value) !== JSON.stringify(agent)) notes.push('config: 字段被校验纠正');

  const flagsRaw = safeRead(STORAGE_KEYS.flags, null);
  const flags = sanitizeFlags(flagsRaw.value);

  const typoRaw = safeRead(STORAGE_KEYS.typo, null);
  const typo = normalizeTypo(typoRaw.value);

  const sessionsRaw = safeRead(STORAGE_KEYS.sessions, null);
  let sessions = sanitizeSessions(sessionsRaw.value);
  if (sessionsRaw.raw != null && !sessions) {
    quarantine(STORAGE_KEYS.sessions, sessionsRaw.raw, 'sessions 形状不可用（非数组/全为空）');
    notes.push('sessions: 数据不可用，已隔离并重置');
  }
  // 空会话清理：历史数据里可能残留「一句话都没说过」的会话（新建后未发送就关窗/刷新），
  // 重载时统一剔除；只要有任意一条消息就保留，绝不误删有内容的会话。
  if (sessions) {
    const before = sessions.length;
    sessions = sessions.filter(s => !isEmptySession(s));
    if (sessions.length !== before) {
      notes.push(`sessions: 已清理 ${before - sessions.length} 个空会话`);
      rawSet(STORAGE_KEYS.sessions, JSON.stringify(sessions));
    }
    if (sessions.length === 0) sessions = null;
  }
  // 无任何历史会话时给一个 boot 占位会话：只用于承接欢迎页与输入框，不进入侧栏列表、
  // 也不写入 localStorage；用户点「新会话」后才会新建一条可见的草稿会话。
  if (!sessions) sessions = [{ id: `s-${Date.now()}`, title: '新会话', messages: [], draft: true, boot: true }];

  const migrated = from < STORAGE_SCHEMA;
  if (migrated) {
    // 迁移写回：归一后的数据落盘，脏字段不会在下次刷新再次触发渲染异常
    rawSet(STORAGE_KEYS.config, JSON.stringify(agent));
    rawSet(STORAGE_KEYS.flags, JSON.stringify(flags));
    rawSet(STORAGE_KEYS.typo, JSON.stringify(typo));
    const persisted = sessions.filter(s => !(s.draft && s.messages.length === 0));
    if (persisted.length > 0) rawSet(STORAGE_KEYS.sessions, JSON.stringify(persisted));
    notes.push(`schema: v${from} → v${STORAGE_SCHEMA}`);
  }
  markSchema();

  return { agent, flags, typo, sessions, schema: STORAGE_SCHEMA, from, migrated, notes };
}

export function saveAgent(agent) {
  rawSet(STORAGE_KEYS.config, JSON.stringify(sanitizeAgent(agent)));
}
export function saveFlags(flags) {
  rawSet(STORAGE_KEYS.flags, JSON.stringify(sanitizeFlags(flags)));
}
export function saveTypo(typo) {
  rawSet(STORAGE_KEYS.typo, JSON.stringify(normalizeTypo(typo)));
}
// 上次关闭时所在的会话（供「默认启动页 = 上次会话」恢复用）：只记 id，不参与会话数据本身
export function loadLastSessionId() {
  try {
    const v = safeRead(STORAGE_KEYS.lastSession, null);
    return typeof v === 'string' && v.trim() ? v.trim() : '';
  } catch (e) {
    return '';
  }
}

export function saveLastSessionId(id) {
  try {
    if (typeof id === 'string' && id) rawSet(STORAGE_KEYS.lastSession, id);
    else if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEYS.lastSession);
  } catch (e) {
    /* 存储不可用：忽略，仅影响下次恢复，不影响当前会话 */
  }
}

export function saveSessions(sessions) {
  const list = Array.isArray(sessions) ? sessions.map(sanitizeSession).filter(Boolean) : [];
  // 只落盘「有消息」的会话：新建后未发送任何内容的空会话不写 localStorage，
  // 因此关闭窗口 / 刷新页面后重新加载时它自然不存在（无需额外补偿逻辑）。
  rawSet(STORAGE_KEYS.sessions, JSON.stringify(list.filter(s => !isEmptySession(s))));
}

export default {
  STORAGE_SCHEMA, STORAGE_KEYS, DEFAULT_AGENT, DEFAULT_TYPO, TYPO_LIMITS,
  loadAgentState, sanitizeAgent, sanitizeFlags, sanitizeSessions, sanitizeSession,
  normalizeTypo, safeRead, quarantine, saveAgent, saveFlags, saveTypo, saveSessions,
  isEmptySession
};
