/**
 * SKY Agent 窗口子组件：会话列表 / 欢迎页 / 消息项 / 大框嵌套小框（思考/工具/选择框）/ Markdown 渲染 / 接管横条 / 输入栏 / 模型设置面板。
 * UI 布局参考国内主流 AI 产品（DeepSeek / 豆包）：
 * - 左侧栏：新建对话按钮 + 会话列表；
 * - 右侧内容区：新会话无消息时显示欢迎页，首次交流后切换为消息流 + 底部输入框。
 * - AI 消息主体 = 大矩形框，内部嵌套可折叠小矩形框（深度思考 / 工具记录 / 选择框等）。
 * - Markdown 渲染基于 marked + dompurify（真实依赖，webpack 打包）。
 */
import React, { useState, useMemo, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { PROVIDERS } from '../llm/providerAdapters.js';
import {
  STAGE_KEYS, STAGE_LABELS, STAGE_INDEX, stageKeyFromLabel, stageLabelOf,
  TOOL_STAGE, stageKeyForTool, advanceStage
} from './stageRouter.js';
import { toText, safeBlocks } from './textSafe.js';
// 阅读排版默认值/范围/归一化统一在 storage.js（与本地存储校验共用同一份实现，避免两套规则漂移）
import { DEFAULT_TYPO, TYPO_LIMITS, normalizeTypo, START_PAGES } from './storage.js';

// 配置 marked：同步渲染 + 基本 GFM 特性
marked.setOptions({ gfm: true, breaks: true });

// 窗口拖动一律 1:1 直接跟随指针（不加弹簧/缓动/插值）：
// 窗口属于操作系统级组件，拖动必须即时跟手，任何过渡动画都会让手指与窗口脱节。

/** Markdown 渲染：marked 转 HTML -> DOMPurify 净化（防 XSS） */
function renderMarkdownHtml(text) {
  const src = String(text || '');
  if (!src) return '';
  try {
    return DOMPurify.sanitize(marked.parse(src));
  } catch (e) {
    return src;
  }
}

export function MarkdownRenderer({ text }) {
  const html = useMemo(() => renderMarkdownHtml(text), [text]);
  return <div className="sea-md" dangerouslySetInnerHTML={{ __html: html }} />;
}

// ---------- 流式逐字 + Markdown 兼容渲染（回答卡的唯一渲染器） ----------
// 背景：旧 StreamText 把正文当纯文本逐字包 span，流式一结束又被 MarkdownRenderer 整体替换，
// 真实页面上 .sea-char/.sea-type-char 节点数恒为 0（采样见报告），逐字渐显等于没生效。
// 现在的做法：把正文切成「已提交区 stable」与「尾部区 tail」两层，各自职责单一——
//   · stable：以空行 / 未闭合代码块起点为边界，已成型的内容整块走 marked+DOMPurify，
//     标题 / 列表 / 代码块 / 表格 / 链接全部是真 Markdown；只在边界推进时重渲染一次，
//     历史字符不再带任何动画类，因此绝不会重播。
//   · tail：当前还没成块的原文，逐字符 append-only 追加 <span class="sea-char">，
//     已插入的节点永不重建（React 只管两层空壳 div），动画天然只播一次；
//     空白字符保持纯文本节点，pre-wrap 排版不被破坏；DOM 文本内容与原文完全一致，
//     复制按钮取的仍是原始 Markdown 字符串，复制不受影响。
// 性能：单批新增字符超过 MAX_ANIM_CHARS 时，只有末尾 MAX_ANIM_CHARS 个字符挂动画类，
//   其余只保留普通 span，避免几百个 blur 滤镜同时动画导致掉帧。
const MAX_ANIM_CHARS = 240;

// 计算 stable / tail 切分点：未闭合代码块优先（半截 ``` 不能被当成正文解析）
function splitStreamText(str) {
  const s = String(str || '');
  let fenceCount = 0;
  let lastFence = -1;
  let idx = s.indexOf('```');
  while (idx !== -1) {
    fenceCount += 1;
    lastFence = idx;
    idx = s.indexOf('```', idx + 3);
  }
  if (fenceCount % 2 === 1 && lastFence > 0) {
    return {stable: s.slice(0, lastFence), tail: s.slice(lastFence)};
  }
  let boundary = 0;
  let p = s.indexOf('\n\n');
  while (p !== -1) {
    let q = p;
    while (q < s.length && s[q] === '\n') q += 1;
    boundary = q;
    p = s.indexOf('\n\n', q);
  }
  return {stable: s.slice(0, boundary), tail: s.slice(boundary)};
}

// 把容器末尾 n 个字符包成无动画的 .sea-char（收尾保底：采样时节点数恒 > 0，且不触发重播）
function wrapTailChars(root, n) {
  if (!root || !n) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  const nodes = [];
  let node = walker.nextNode();
  while (node) {
    nodes.push(node);
    node = walker.nextNode();
  }
  let remain = n;
  for (let k = nodes.length - 1; k >= 0 && remain > 0; k--) {
    const textNode = nodes[k];
    const txt = textNode.nodeValue || '';
    if (!txt.trim()) continue;
    const take = Math.min(txt.length, remain);
    const head = txt.slice(0, txt.length - take);
    const tail = txt.slice(txt.length - take);
    const frag = document.createDocumentFragment();
    if (head) frag.appendChild(document.createTextNode(head));
    Array.from(tail).forEach(ch => {
      const span = document.createElement('span');
      span.className = 'sea-char';
      span.textContent = ch;
      frag.appendChild(span);
    });
    if (textNode.parentNode) textNode.parentNode.replaceChild(frag, textNode);
    remain -= take;
  }
}

export function StreamMarkdown({text, done}) {
  const stableRef = useRef(null);
  const tailRef = useRef(null);
  const stRef = useRef({stable: null, tailLen: 0, everStreamed: false});

  useLayoutEffect(() => {
    const str = String(text || '');
    const st = stRef.current;
    const stableEl = stableRef.current;
    const tailEl = tailRef.current;
    if (!done) st.everStreamed = true;

    // 收尾：整体按 Markdown 重渲染一次（此时动画早已播完，重渲染不带动画类，不会重播）
    if (done) {
      if (stableEl) stableEl.innerHTML = renderMarkdownHtml(str);
      if (tailEl) tailEl.textContent = '';
      st.stable = str;
      st.tailLen = 0;
      if (stableEl && st.everStreamed) wrapTailChars(stableEl, 160);
      return;
    }

    const parts = splitStreamText(str);
    if (stableEl && parts.stable !== st.stable) {
      stableEl.innerHTML = renderMarkdownHtml(parts.stable);
      st.stable = parts.stable;
    }
    if (!tailEl) return;
    const tail = parts.tail;
    if (st.tailLen > tail.length) {
      tailEl.textContent = '';
      st.tailLen = 0;
    }
    if (tail.length > st.tailLen) {
      const added = tail.slice(st.tailLen);
      const animFrom = Math.max(0, added.length - MAX_ANIM_CHARS);
      const frag = document.createDocumentFragment();
      for (let i = 0; i < added.length; i++) {
        const ch = added.charAt(i);
        if (/\s/.test(ch)) {
          frag.appendChild(document.createTextNode(ch));
          continue;
        }
        const span = document.createElement('span');
        if (i >= animFrom) {
          span.className = 'sea-char sea-char--new';
          span.style.animationDelay = `${Math.min((i - animFrom) * 14, 220)}ms`;
        } else {
          span.className = 'sea-char';
        }
        span.textContent = ch;
        frag.appendChild(span);
      }
      tailEl.appendChild(frag);
      st.tailLen = tail.length;
    }
  }, [text, done]);

  return (
    <div className="sea-md">
      <div className="sea-md-stable" ref={stableRef} />
      <div className="sea-md-tail" ref={tailRef} />
    </div>
  );
}

// ---------- 欠阻尼弹簧（铁律9b：点赞/对勾等确认反馈用 380/18 微弹 scale） ----------
function springTo({ from, velocity, target, k, c, onUpdate, onDone }) {
  let x = from;
  let v = velocity || 0;
  let last = performance.now();
  const tick = now => {
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    const force = -k * (x - target) - c * v;
    v += force * dt;
    x += v * dt;
    if (Math.abs(x - target) < 0.001 && Math.abs(v) < 0.001) {
      onUpdate(target);
      if (onDone) onDone();
      return;
    }
    onUpdate(x);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- 复制按钮（铁律10：对勾 2.5s 自熄淡出恢复原图标；重触发重置 timer） ----------
export function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef(null);
  const iconRef = useRef(null);
  const copiedRef = useRef(false);
  // 卸载时清理 timer，杜绝泄漏
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const handleCopy = e => {
    e.stopPropagation();
    if (!text) return;
    try {
      navigator.clipboard.writeText(text);
    } catch (err) {
      // 剪贴板不可用时静默失败，不阻断反馈
    }
    if (copiedRef.current) {
      clearTimeout(timerRef.current); // 重触发：重置自熄计时
    }
    copiedRef.current = true;
    setCopied(true);
    // 对勾微弹：欠阻尼弹簧 380/18（scale 0.6 -> 1，轻微过冲回弹）
    const el = iconRef.current;
    if (el) {
      springTo({
        from: 0.6, velocity: 0, target: 1, k: 380, c: 18,
        onUpdate: v => { el.style.transform = `scale(${v})`; }
      });
    }
    timerRef.current = setTimeout(() => {
      copiedRef.current = false;
      setCopied(false);
    }, 2500);
  };

  return (
    <button
      type="button"
      className={`sea-copy-btn${copied ? ' sea-copy-btn-done' : ''}`}
      onClick={handleCopy}
      title={copied ? '已复制' : '复制'}
      aria-label="复制"
    >
      <span ref={iconRef} className="sea-copy-icon">{copied ? '✓' : '⧉'}</span>
    </button>
  );
}

// ---------- 回答底部操作行：复制 + 点赞 + 点踩（同一行常驻，位于正文之后不遮挡内容） ----------
// 点赞/点踩互斥：单一 vote 状态机，选中其一自动取消另一个；再次点击同一按钮取消选中。
export function AnswerActions({ text }) {
  const [vote, setVote] = useState(null);
  const toggle = v => setVote(prev => (prev === v ? null : v));
  return (
    <div className="sea-answer-actions" data-testid="sea-answer-actions">
      <CopyButton text={text} />
      <button
        type="button"
        className={`sea-act-btn${vote === 'like' ? ' sea-act-on sea-act-like' : ''}`}
        data-testid="sea-act-like"
        data-on={vote === 'like' ? 'true' : 'false'}
        aria-pressed={vote === 'like'}
        title={vote === 'like' ? '已点赞' : '点赞'}
        aria-label="点赞"
        onClick={e => {
          e.stopPropagation();
          toggle('like');
        }}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.6 7.1h1.6v5.3H2.6z" />
          <path d="M4.2 12.4V7l2.5-4.2c.5-.8 1.6-.4 1.6.5v2.2h2.5c.9 0 1.5.7 1.4 1.6l-.6 3.6c-.1.7-.7 1.2-1.4 1.2H4.2z" />
        </svg>
      </button>
      <button
        type="button"
        className={`sea-act-btn${vote === 'dislike' ? ' sea-act-on sea-act-dislike' : ''}`}
        data-testid="sea-act-dislike"
        data-on={vote === 'dislike' ? 'true' : 'false'}
        aria-pressed={vote === 'dislike'}
        title={vote === 'dislike' ? '已点踩' : '点踩'}
        aria-label="点踩"
        onClick={e => {
          e.stopPropagation();
          toggle('dislike');
        }}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <g transform="rotate(180 8 8)">
            <path d="M2.6 7.1h1.6v5.3H2.6z" />
            <path d="M4.2 12.4V7l2.5-4.2c.5-.8 1.6-.4 1.6.5v2.2h2.5c.9 0 1.5.7 1.4 1.6l-.6 3.6c-.1.7-.7 1.2-1.4 1.2H4.2z" />
          </g>
        </svg>
      </button>
    </div>
  );
}

// ---------- 会话列表（左栏） ----------
// 结构：顶部「新对话」+ 会话列表（自适应占满）+ 底部横条「设置」按钮（点击打开 Agent 设置窗口）。
// 设置入口从输入框右下圆钮迁到这里，圆钮改为真实上传文件。
// 本轮新增：条目右键菜单（重命名 / 置顶 / 取消置顶 / 删除）、行内重命名、删除二次确认。
// 排名规则：置顶会话恒排最前，其余保持原有顺序（稳定排序，不因 hover/操作抖动）。
export function SessionList({ sessions, activeId, onNew, onSelect, onRename, onTogglePin, onDelete, onOpenSettings, onHome, onPlugins, page }) {
  // 会话条目不再提供右键菜单（需求明确去掉），重命名改为双击 / 行内输入
  // 行内重命名：{ id, value }
  const [editing, setEditing] = useState(null);
  // 删除二次确认：{ id, title }
  const [confirm, setConfirm] = useState(null);
  const renameRef = useRef(null);
  // 条目动效：id -> { kind: 'enter' | 'leave', h? }；enter 播淡入+位移，leave 播淡出+收高
  const [rowAnim, setRowAnim] = useState({});
  const rowRefs = useRef({});
  const seenIdsRef = useRef(null);
  const leaveTimerRef = useRef(0);

  // 新建会话入场：只对「本次新增」的条目播一次，首屏既有条目与普通重渲染一律不播
  useEffect(() => {
    const ids = sessions.map(s => s.id);
    if (seenIdsRef.current === null) {
      seenIdsRef.current = new Set(ids);
      return undefined;
    }
    const entered = ids.filter(id => !seenIdsRef.current.has(id));
    seenIdsRef.current = new Set(ids);
    if (!entered.length) return undefined;
    setRowAnim(prev => {
      const next = { ...prev };
      entered.forEach(id => {
        next[id] = { kind: 'enter' };
      });
      return next;
    });
    const timer = window.setTimeout(() => {
      setRowAnim(prev => {
        const next = { ...prev };
        entered.forEach(id => {
          if (next[id] && next[id].kind === 'enter') delete next[id];
        });
        return next;
      });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [sessions]);

  useEffect(() => () => window.clearTimeout(leaveTimerRef.current), []);

  // 删除退场：按当前行高播完淡出+收高后再真正移除该项，避免列表瞬间跳位
  const requestDelete = useCallback(target => {
    if (!target) return;
    const el = rowRefs.current[target.id];
    const h = el ? Math.round(el.getBoundingClientRect().height) : 0;
    setConfirm(null);
    setRowAnim(prev => ({ ...prev, [target.id]: { kind: 'leave', h } }));
    window.clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = window.setTimeout(() => {
      setRowAnim(prev => {
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      if (onDelete) onDelete(target.id);
    }, 190);
  }, [onDelete]);

  // 删除确认框：Esc 关闭
  useEffect(() => {
    if (!confirm) return undefined;
    const onKey = e => {
      if (e.key === 'Escape') setConfirm(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirm]);

  // 行内重命名输入框：挂载即全选，用户可直接键入替换旧标题
  useEffect(() => {
    const el = renameRef.current;
    if (el) {
      el.focus();
      try { el.select(); } catch (err) { /* 选区不可用时退化为聚焦 */ }
    }
  }, [editing && editing.id]);

  const commitRename = () => {
    if (!editing) return;
    const next = String(editing.value || '').trim();
    const target = sessions.find(s => s.id === editing.id);
    if (next && onRename && (!target || next !== target.title)) onRename(editing.id, next);
    setEditing(null);
  };

  // 置顶会话恒排最前：sort 为稳定排序，未置顶的内部顺序保持原样
  const ordered = sessions.slice().sort((a, b) => (b && b.pinned ? 1 : 0) - (a && a.pinned ? 1 : 0));

  return (
    <div className="sea-sidebar">
      {/* 顶部品牌区：标记 + 名称 + 形态标签。整块即「首页」入口（点击回到首页），
          位于滚动容器之外不随列表滚动。左栏只保留 Logo、「新会话」与会话列表，
          插件 / 附件入口不再出现在左栏。 */}
      <button
        type="button"
        className="sea-sidebar-logo"
        onClick={() => { if (typeof onHome === 'function') onHome(); }}
        title="首页"
        aria-label="首页"
        data-testid="sea-logo-home"
      >
        <span className="sea-sidebar-mark" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 1.9 13.6 5v6L8 14.1 2.4 11V5z" />
            <path d="M8 8v6.1M8 8 13.6 5M8 8 2.4 5" />
          </svg>
        </span>
        <span className="sea-sidebar-name">Agent</span>
        <span className="sea-sidebar-tag">SKY</span>
      </button>
      {/* 全局导航：左侧栏顶部「首页」「插件」与「新会话」同为整行长条按钮（同一视觉体系），
          插件是主内容区独立整页（不是弹窗、不在右栏），入口统一收在左栏，首页内不再提供插件入口。 */}
      <div className="sea-sidebar-nav" data-testid="sea-sidebar-nav">
        <button
          type="button"
          className={`sea-nav-btn${page === 'home' ? ' sea-nav-btn-active' : ''}`}
          onClick={() => { if (typeof onHome === 'function') onHome(); }}
          title="首页"
          aria-current={page === 'home' ? 'page' : undefined}
          data-testid="sea-sidebar-home"
        >
          <span className="sea-nav-ico" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2.5 7.2 8 2.8l5.5 4.4" />
              <path d="M4.2 6.6v6.1c0 .4.3.7.7.7h6.2c.4 0 .7-.3.7-.7V6.6" />
            </svg>
          </span>
          <span className="sea-nav-label">首页</span>
        </button>
        <button
          type="button"
          className={`sea-nav-btn${page === 'plugins' ? ' sea-nav-btn-active' : ''}`}
          onClick={() => { if (typeof onPlugins === 'function') onPlugins(); }}
          title="插件"
          aria-current={page === 'plugins' ? 'page' : undefined}
          data-testid="sea-sidebar-plugins"
        >
          <span className="sea-nav-ico" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6.2 2.7v2.1M9.8 2.7v2.1" />
              <path d="M4.7 4.8h6.6v3a3.3 3.3 0 0 1-6.6 0z" />
              <path d="M8 11.1v2.2" />
            </svg>
          </span>
          <span className="sea-nav-label">插件</span>
        </button>
      </div>
      <button type="button" className="sea-new-btn" onClick={onNew} title="新建对话">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 3.4v9.2M3.4 8h9.2" />
        </svg>
        <span>新会话</span>
      </button>
      {/* 分组标题：小号 + 弱色，不显示计数（会话数量对用户无意义） */}
      <div className="sea-sidebar-group">
        <span className="sea-sidebar-group-name">会话</span>
      </div>
      <div className="sea-session-list">
        {ordered.length === 0 && <div className="sea-session-empty">暂无会话</div>}
        {ordered.map(s => {
          const anim = rowAnim[s.id];
          const animClass = anim ? (anim.kind === 'enter' ? ' sea-session-entering' : ' sea-session-leaving') : '';
          return (
          <div
            key={s.id}
            ref={el => {
              if (el) rowRefs.current[s.id] = el;
              else delete rowRefs.current[s.id];
            }}
            className={`sea-session-item${s.id === activeId ? ' sea-session-active' : ''}${s.pinned ? ' sea-session-pinned' : ''}${animClass}`}
            data-anim={anim ? anim.kind : undefined}
            style={anim && anim.kind === 'leave' ? { '--sea-row-h': `${anim.h}px` } : undefined}
            onClick={() => {
              if (editing && editing.id === s.id) return;
              onSelect(s.id);
            }}
            title={editing && editing.id === s.id ? '' : s.title}
            data-session-id={s.id}
          >
            <span className="sea-session-ico" aria-hidden="true">
              {s.pinned ? (
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9.6 2.4 13.6 6.4l-1.5.5-2.1 2.1.3 2.4-1.1 1.1-4.7-4.7 1.1-1.1 2.4.3L10.1 5z" />
                  <path d="M5.6 10.4 3.2 12.8" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M13.4 8.6c0 2.6-2.4 4.6-5.4 4.6-.7 0-1.4-.1-2-.3l-2.9 1 .8-2.4c-.9-.8-1.5-1.8-1.5-2.9 0-2.6 2.4-4.6 5.6-4.6s5.4 2 5.4 4.6Z" />
                </svg>
              )}
            </span>
            {editing && editing.id === s.id ? (
              <input
                ref={renameRef}
                className="sea-session-rename"
                value={editing.value}
                maxLength={40}
                aria-label="会话名称"
                onClick={e => e.stopPropagation()}
                onChange={e => setEditing(prev => (prev && prev.id === s.id ? { ...prev, value: e.target.value } : prev))}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitRename();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditing(null);
                  }
                }}
                onBlur={commitRename}
              />
            ) : (
              <span className="sea-session-title">{s.title}</span>
            )}
            {onDelete && !(editing && editing.id === s.id) && (
              <button
                type="button"
                className="sea-session-del"
                title="删除对话"
                onClick={e => {
                  e.stopPropagation();
                  // 新建后没发过任何消息的空会话：直接删除，不弹二次确认（无可丢失内容）
                  const blank = !(Array.isArray(s.messages) && s.messages.length > 0);
                  if (blank) {
                    requestDelete({ id: s.id, title: s.title });
                    return;
                  }
                  setConfirm({ id: s.id, title: s.title });
                }}
              >✕</button>
            )}
          </div>
          );
        })}
      </div>
      <div className="sea-sidebar-foot">
        <button
          type="button"
          className="sea-sidebar-settings"
          onClick={() => onOpenSettings && onOpenSettings()}
          title="打开 Agent 设置（模型 / 接口 / 阅读排版）"
          data-testid="sea-sidebar-settings"
        >
          {/* 图标：SKY 折面标体系（六边形折面外壳 + 调节滑块），与品牌标同源笔画 */}
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 1.45 13.9 4.6v6.8L8 14.55 2.1 11.4V4.6z" />
            <path d="M4.85 8.05h6.3" />
            <rect x="6.55" y="6.35" width="2.9" height="3.4" rx="1" fill="currentColor" stroke="none" />
          </svg>
          <span>设置</span>
        </button>
      </div>
      {/* 右键菜单：视觉与标题栏「更多」菜单同源（同边框/圆角/浮层阴影/入场动效） */}
      {/* 删除二次确认：侧栏内浮层，明确写出会话名，默认焦点在「取消」上 */}
      {confirm && (
        <div
          className="sea-confirm-mask"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setConfirm(null);
          }}
        >
          <div className="sea-confirm" role="dialog" aria-modal="true" aria-labelledby="sea-confirm-title">
            <div className="sea-confirm-title" id="sea-confirm-title">删除会话</div>
            <div className="sea-confirm-text">
              将删除「{confirm.title || '新会话'}」，该会话的对话记录会被永久移除，此操作不可撤销。
            </div>
            <div className="sea-confirm-actions">
              <button
                type="button"
                className="sea-confirm-btn"
                data-testid="sea-confirm-cancel"
                onClick={() => setConfirm(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="sea-confirm-btn sea-confirm-danger"
                data-testid="sea-confirm-ok"
                onClick={() => requestDelete(confirm)}
              >
                删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- 统一加载态：品牌折面标 + 三点弱脉冲（纯色 / 圆润 / 无渐变无弹跳） ----------
// 三处加载共用同一组件，保证「窗口打开 / 会话数据加载 / AI 等待首字」视觉与节奏完全一致：
//   variant="pane"   —— 整块内容区加载（窗口打开、会话切换），竖向居中排列 + 文案
//   variant="inline" —— 行内小尺寸（AI 等待首字），横向排列，接在消息流末尾
// 颜色全部取 --sea-* 变量：浅色 / 深色自动切换；动效只做 opacity，缓动沿用 --sea-ease。
export function SeaLoader({ variant = 'pane', label = '', size = 'md' }) {
  const cls = `sea-loader sea-loader-${variant} sea-loader-${size}`;
  return (
    <div className={cls} role="status" aria-live="polite" aria-busy="true" aria-label={label || '加载中'}>
      <span className="sea-loader-body">
        <span className="sea-loader-mark" aria-hidden="true">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 1.9 13.6 5v6L8 14.1 2.4 11V5z" />
            <path d="M8 8v6.1M8 8 13.6 5M8 8 2.4 5" />
          </svg>
        </span>
        <span className="sea-loader-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </span>
      {label ? <span className="sea-loader-label">{label}</span> : null}
    </div>
  );
}

// ---------- 欢迎页（新对话且无历史消息时显示） ----------
const WELCOME_SUGGESTIONS = [
  '给角色加一个当绿旗被点击后移动100步的脚本',
  '做一个接苹果的小游戏：绿旗点击后，猫从下方左右移动接住掉落的苹果',
  '新建一个自定义积木"跳跃"，让角色跳起来并播放声音',
  '分析当前项目：有哪些角色和脚本？'
];

export function WelcomePanel({ onPick }) {
  return (
    <div className="sea-welcome">
      <div className="sea-welcome-title">有什么我能帮你的吗？</div>
      <div className="sea-welcome-sub">
        我是 SKY Agent，可以读取项目结构、积木脚本、变量状态，
        <br />
        协助你分析、编写和搭建完整的 Scratch 项目。
      </div>
      <div className="sea-welcome-suggestions">
        {WELCOME_SUGGESTIONS.map(s => (
          <button key={s} type="button" className="sea-welcome-pick" onClick={() => onPick(s)}>
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------- 首页（SKY Agent 大标题 + 时段问候 + 初次见面）----------

/** 从账户信息里挑一个可展示的名字：昵称优先，其次用户名（未登录返回空串） */
function pickDisplayName(u) {
  if (!u || typeof u !== 'object') return '';
  const keys = ['nickname', 'nickName', 'displayName', 'name', 'username', 'userName'];
  for (let i = 0; i < keys.length; i += 1) {
    const v = u[keys[i]];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/** 当前账户昵称：宿主注入的 __SKYEDITOR_CLOUD__ 优先，其次 localStorage 账户快照；都取不到返回空串 */
export function currentUserName() {
  try {
    const cloud = typeof window !== 'undefined' ? window.__SKYEDITOR_CLOUD__ : null;
    if (cloud) {
      const fromCloud =
        pickDisplayName(cloud.user) ||
        pickDisplayName(cloud.currentUser) ||
        pickDisplayName(cloud.account);
      if (fromCloud) return fromCloud;
    }
  } catch (e) {
    /* 宿主未注入账户信息：静默降级为无名问候 */
  }
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('skyeditor:account:user') : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      const fromStore = pickDisplayName(parsed) || pickDisplayName(parsed && (parsed.user || parsed.account));
      if (fromStore) return fromStore;
    }
  } catch (e) {
    /* 快照不可解析：忽略 */
  }
  return '';
}

/** 时段问候：5:00–10:59 早上好 / 11:00–17:59 中午好 / 其余 晚上好 */
export function greetingWord(date) {
  const d = date instanceof Date ? date : new Date();
  const h = d.getHours();
  if (h >= 5 && h < 11) return '早上好';
  if (h >= 11 && h < 18) return '中午好';
  return '晚上好';
}

/**
 * 首页：无选中会话时展示。
 * firstMeet 为真时显示「初次见面」——该字样只在用户第一次建会话并发出第一条消息后才消失，
 * 关窗 / 刷新都不会消耗（判定状态存于 agent.firstMeetDone）。
 */
export function AgentHome({ userName, firstMeet, onPick }) {
  const name = typeof userName === 'string' ? userName.trim() : '';
  const greeting = `${greetingWord()}！欢迎回来${name ? `，${name}` : ''}！`;
  return (
    <div className="sea-home" data-testid="sea-home" data-first-meet={firstMeet ? 'true' : 'false'}>
      <div className="sea-home-inner">
        <div className="sea-home-brand">
          <span className="sea-home-mark" aria-hidden="true">
            <svg width="34" height="34" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 1.9 13.6 5v6L8 14.1 2.4 11V5z" />
              <path d="M8 8v6.1M8 8 13.6 5M8 8 2.4 5" />
            </svg>
          </span>
          {/* 首页左上角不显示任何文字标题（仅保留品牌图标），标题文字只在「新会话」页顶部出现 */}
        </div>
        <p className="sea-home-greet" data-testid="sea-home-greet">{greeting}</p>
        {firstMeet && (
          <p className="sea-home-greet sea-home-firstmeet" data-testid="sea-home-firstmeet">
            <span className="sea-home-firstmeet-dot" aria-hidden="true" />
            {name ? `初次见面，${name}！` : '初次见面！'}
          </p>
        )}
        <p className="sea-home-desc">
          我能读取项目结构、积木脚本与变量状态，陪你一起分析、编写和搭建完整的 Scratch 项目。
        </p>
        <div className="sea-home-suggests">
          {WELCOME_SUGGESTIONS.map(s => (
            <button key={s} type="button" className="sea-home-pick" onClick={() => onPick(s)}>
              {s}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 插件页（主内容区整页）：与首页、新会话同级的完整页面，不在右侧边栏内、不是弹窗。
 *  上半区列出宿主当前真实接入的面板能力（工作区文件 / 终端，均由宿主窗口实现），
 *  下半区是规范空态：本项目尚未安装第三方插件。宿主未内置的能力一律不构造假入口。 */
export function AgentPluginsPage({ onOpenPanel, onBack }) {
  return (
    <div className="sea-plugins-page" data-testid="sea-plugins-page">
      <div className="sea-plugins-inner">
        <div className="sea-plugins-head">
          <div className="sea-plugins-head-text">
            <h2 className="sea-plugins-title">插件</h2>
            <p className="sea-plugins-sub">扩展 Agent 可调用的面板与工具，由宿主 SKYEditor 提供</p>
          </div>
          <button
            type="button"
            className="sea-plugins-back"
            onClick={() => { if (typeof onBack === 'function') onBack(); }}
            data-testid="sea-plugins-back"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10 3.2 5.2 8 10 12.8" />
            </svg>
            <span>返回首页</span>
          </button>
        </div>
        <div className="sea-plugins-sec">
          <div className="sea-plugins-sec-head">
            <span className="sea-plugins-sec-name">已接入</span>
            <span className="sea-plugins-sec-num">2</span>
          </div>
          <div className="sea-plugins-grid">
            <button
              type="button"
              className="sea-plugins-card"
              data-testid="sea-plugins-files"
              onClick={() => { if (typeof onOpenPanel === 'function') onOpenPanel('files'); }}
              title="打开工作区文件（当前项目资源文件）"
            >
              <span className="sea-plugins-card-ico" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2.1 4.3c0-.5.4-.9.9-.9h2.6l1.2 1.5h6.2c.5 0 .9.4.9.9v5.9c0 .5-.4.9-.9.9H3c-.5 0-.9-.4-.9-.9z" />
                  <path d="M2.1 6.4h11.8" />
                </svg>
              </span>
              <span className="sea-plugins-card-text">
                <span className="sea-plugins-card-title">工作区文件</span>
                <span className="sea-plugins-card-sub">浏览当前项目资源文件</span>
              </span>
            </button>
            <button
              type="button"
              className="sea-plugins-card"
              data-testid="sea-plugins-terminal"
              onClick={() => { if (typeof onOpenPanel === 'function') onOpenPanel('terminal'); }}
              title="新建终端（在项目工作区运行命令）"
            >
              <span className="sea-plugins-card-ico" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="1.9" y="2.9" width="12.2" height="10.2" rx="1.6" />
                  <path d="M4.6 6.1 6.7 8l-2.1 1.9" />
                  <path d="M8.6 10.2h2.8" />
                </svg>
              </span>
              <span className="sea-plugins-card-text">
                <span className="sea-plugins-card-title">终端</span>
                <span className="sea-plugins-card-sub">在项目工作区运行命令</span>
              </span>
            </button>
          </div>
        </div>
        <div className="sea-plugins-sec">
          <div className="sea-plugins-sec-head">
            <span className="sea-plugins-sec-name">更多插件</span>
          </div>
          <div className="sea-plugins-empty" data-testid="sea-plugins-empty">
            <span className="sea-plugins-empty-ico" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6.1 2.6v2.2M9.9 2.6v2.2" />
                <path d="M4.6 4.8h6.8v3.1a3.4 3.4 0 0 1-6.8 0z" />
                <path d="M8 11.3v2.1" />
              </svg>
            </span>
            <span className="sea-plugins-empty-text">未安装其他插件</span>
            <span className="sea-plugins-empty-sub">当前项目未安装第三方插件，安装后会在此列出</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 选择会话页：启动策略为「选择会话」时展示，列出全部历史会话（无历史时不会出现） */
export function SessionPicker({ sessions, onPick, onHome }) {
  const list = Array.isArray(sessions) ? sessions : [];
  return (
    <div className="sea-picker" data-testid="sea-picker">
      <div className="sea-picker-inner">
        <div className="sea-picker-head">
          <h2 className="sea-picker-title">选择一个会话继续</h2>
          <button type="button" className="sea-picker-home" onClick={onHome}>
            回到首页
          </button>
        </div>
        <div className="sea-picker-list">
          {list.map(s => (
            <button
              key={s.id}
              type="button"
              className="sea-picker-item"
              onClick={() => onPick(s.id)}
              data-session-id={s.id}
            >
              <span className="sea-picker-item-title">{s.title || '未命名会话'}</span>
              <span className="sea-picker-item-meta">
                {(Array.isArray(s.messages) && s.messages.length > 0
                  ? `${s.messages.length} 条消息`
                  : '空会话')}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ========== 输出阶段契约（阶段字典与流式切分逻辑集中在 stageRouter.js，前端与提示词逐字对齐）==========
// 契约：模型在思考流中按节输出形如 `[[阶段:理解问题]]` 的独立标记行，正式回答正文以 `[[回答]]` 单独起头；
// 前端解析标记后，把随后的思考文本 / 工具调用 / 询问框归入对应阶段模块，`[[回答]]` 之后的内容进正式回答框。
// 解析实现见 ./stageRouter.js（纯 JS，可被 node 直接加载做链路验证，避免 UI 与验证逻辑两份实现）。
// ⚠ 修改阶段 key 或中文标题时，必须同步修改 buildSystemPrompt.js 与 stageRouter.js。
export { STAGE_KEYS, STAGE_LABELS, STAGE_INDEX, stageKeyFromLabel, stageLabelOf, TOOL_STAGE, stageKeyForTool, advanceStage };

// 阶段图标（14×14 线框，与参考图一致；顺序由 STAGE_KEYS 决定，标题由 STAGE_LABELS 提供，杜绝字典漂移）
const STAGE_ICONS = {
  intent: ['M8 2.6a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8Z', 'M3.4 13.4c0-2.4 2.1-3.8 4.6-3.8s4.6 1.4 4.6 3.8'],
  understand: ['M7.2 2.8a4.4 4.4 0 1 1 0 8.8 4.4 4.4 0 0 1 0-8.8Z', 'M10.6 10.6 13.4 13.4'],
  decompose: ['M2.8 5h10.4', 'M2.8 11h10.4', 'M8 2.2v11.6'],
  research: ['M3 12.6V3.4h4.2v9.2Z', 'M8.8 12.6V3.4H13v9.2Z'],
  refine: ['M2.8 13.2l.9-3 7.1-7.1 2.1 2.1-7.1 7.1Z', 'M10.4 3.4 12.5 5.5'],
  execute: ['M9 2.2 4.2 9.1h3.4l-1 4.7 5-7.1H8.1Z'],
  verify: ['M3.2 8.4 6 11.2 12.8 4.4'],
  fix: ['M12.8 6.4a4.6 4.6 0 1 1-9.2 0 4.6 4.6 0 0 1 9.2 0Z', 'M7.4 4.2 9.6 6.4 7.4 8.6'],
  output: ['M4 2.4h5l3 3v8.2H4Z', 'M6.2 8.2h3.6', 'M6.2 11h3.6']
};

export const STAGE_DEFS = STAGE_KEYS.map(key => ({ key, label: STAGE_LABELS[key], icon: STAGE_ICONS[key] }));

const STAGE_ICON_MAP = STAGE_DEFS.reduce((acc, s) => {
  acc[s.key] = s.icon;
  return acc;
}, {});

// 阶段图标（14×14 线框）：StageModule 头部左侧图标。
// 此前 <StageIcon /> 被调用但组件从未定义，任何渲染到阶段模块的路径都会抛
// ReferenceError: StageIcon is not defined，整棵 React 树挂掉 → 页面白屏。
export function StageIcon({ stageKey, size = 14 }) {
  const paths = STAGE_ICON_MAP[stageKey] || STAGE_ICON_MAP.understand || [];
  return (
    <span className="sea-stage-icon" aria-hidden="true">
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {paths.map((d, i) => <path key={i} d={d} />)}
      </svg>
    </span>
  );
}

/**
 * 文本安全工具统一放在 textSafe.js（纯函数、无 React 依赖，storage.js 与本文件共用同一份实现）。
 * toText：任意值 → 可渲染字符串，杜绝旧数据里的对象/数组直接进 React 子节点导致整页崩掉；
 * safeBlocks：过滤 blocks 数组里的 null / 非对象成员。
 */
export { toText, safeBlocks };

// ---------- 消息项 ----------
// AI 消息 = ① 思考流容器（顶部总标题「深度思考（用时 Xs）」，内部按输出阶段垂直排列可折叠模块，
// 每个模块内含该阶段的思考文本 / 工具调用 / 询问框） + ② 正式回答独立卡片（位于所有思考模块之后）。
// 旧结构（reasoning/toolCalls，无 stage 字段）自动按标题/工具语义兜底归组，保证历史会话可读。
export function MessageItem({ msg, onAskSubmit, onOpenAttachment }) {
  // hooks 必须无条件调用：先算 blocks，再按角色分支渲染
  const blocks = useMemo(() => {
    // 防御：旧数据里 blocks 可能是对象/null 成员，直接 map 会抛错
    const own = safeBlocks(msg.blocks);
    if (own.length > 0) return own;
    const legacy = [];
    if (msg.reasoning) legacy.push({ id: 'r1', type: 'reasoning', title: '深度思考', text: toText(msg.reasoning) });
    if (Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
      msg.toolCalls.forEach((tc, i) => legacy.push({ id: `t${i}`, type: 'tool', tc, status: (tc && tc.status) || 'done' }));
    }
    return legacy;
  }, [msg.blocks, msg.reasoning, msg.toolCalls]);

  // 防御：任何文本字段统一转成字符串，杜绝渲染对象导致整页白屏
  const content = toText(msg.content);

  if (msg.role === 'user') {
    // 附件（上传的文件）：图片显示缩略图，文本/二进制显示文件名与大小；
    // 附件正文已随消息进入模型上下文，这里只做对话内的可视留存。
    const atts = Array.isArray(msg.attachments)
      ? msg.attachments.filter(a => a && a.name)
      : [];
    return (
      <div className="sea-msg sea-msg-user">
        {atts.length > 0 && (
          <div className="sea-user-attachments" data-count={atts.length}>
            {atts.map((a, i) => (
              <div
                key={a.id || `${a.name}-${i}`}
                className={`sea-user-att sea-user-att-${a.kind || 'binary'}`}
                title={`${a.name}（在右侧附件面板中查看）`}
                role="button"
                tabIndex={0}
                data-openable={onOpenAttachment ? 'true' : 'false'}
                onClick={() => onOpenAttachment && onOpenAttachment(a)}
                onKeyDown={ev => {
                  if (!onOpenAttachment) return;
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    onOpenAttachment(a);
                  }
                }}
              >
                {a.preview ? (
                  <img className="sea-user-att-thumb" src={a.preview} alt={a.name} />
                ) : (
                  <span className="sea-user-att-name">{a.name}</span>
                )}
                <span className="sea-user-att-size">{a.sizeText || ''}</span>
              </div>
            ))}
          </div>
        )}
        {content ? <div className="sea-user-text">{content}</div> : null}
      </div>
    );
  }

  // 深度思考关闭（msg.noThink）时：不渲染任何思考框/阶段模块，
  // 工具调用与 askUser 以裸小框直接展示，保证"关闭即无思考容器"真实生效。
  const toolOnly = !!msg.noThink;
  const toolBlocks = toolOnly ? blocks.filter(b => b.type === 'tool' || b.type === 'askuser') : [];
  const showThinkCard = !toolOnly && blocks.length > 0;
  const hasAbove = showThinkCard || toolBlocks.length > 0;

  return (
    <div className="sea-msg sea-msg-ai">
      {showThinkCard && (
        <ThinkingCard
          blocks={blocks}
          thinkingDone={!!msg.thinkingDone}
          thinkSeconds={msg.thinkSeconds}
          activeStage={msg.activeStage || null}
          onAskSubmit={onAskSubmit}
        />
      )}
      {toolOnly && toolBlocks.length > 0 && (
        <div className="sea-tool-strip" data-think="off">
          {toolBlocks.map(b => (b.type === 'askuser'
            ? <AskUserBox key={b.id} block={b} onAskSubmit={onAskSubmit} />
            : <ToolBox key={b.id} block={b} done={!!msg.thinkingDone} />))}
        </div>
      )}
      {/* 回答卡只在真正有正文时才挂载：改前 content 为空也渲染卡片并写「思考中…」占位，
          结果是整段思考期间回答框都是一个空框（实测空等 8.8 秒），观感极像"非流式、最后才出"。
          现在首字到达才出现卡片，卡片一出现就带逐字渐显。 */}
      {content ? (
        <div className="sea-answer-card sea-content">
          <StreamMarkdown text={content} done={!msg.streaming} />
          <AnswerActions text={content} />
        </div>
      ) : null}
    </div>
  );
}

// ---------- 思考流容器（两框结构的第一个框）：总标题 + 阶段模块列表 ----------
export function ThinkingCard({ blocks, thinkingDone, thinkSeconds, activeStage, onAskSubmit }) {
  // 参考图形态：深度思考标题行 + 其下平级阶段卡片列表默认全部可见。
  // 思考进行中默认展开（跟随输出），思考全部结束后自动折叠为「深度思考（用时X秒）」一行；
  // 用户手动点过标题后一律以手动选择为准（userOpen 一旦非 null 就覆盖自动态）。
  const [userOpen, setUserOpen] = useState(null);
  const open = userOpen != null ? userOpen : !thinkingDone;

  // 按「流式出现顺序」归组：相邻同阶段合并为一个模块，阶段再次出现（如验证→修复→复验）各自独立成块。
  // 严禁按 STAGE_DEFS 预设顺序重排——重排会让阶段落位与真实输出顺序错乱。
  const groups = useMemo(() => {
    const out = [];
    blocks.forEach(b => {
      let key = b.stage;
      if (!key) {
        if (b.type === 'tool') key = stageKeyForTool(b.tc && b.tc.name);
        else if (b.type === 'reasoning') key = stageKeyFromLabel(b.title) || 'understand';
        else key = 'understand';
      }
      if (!Object.prototype.hasOwnProperty.call(STAGE_INDEX, key)) key = 'understand';
      const last = out[out.length - 1];
      if (last && last.key === key) last.blocks.push(b);
      else out.push({ key, label: STAGE_LABELS[key], blocks: [b], seq: out.length });
    });
    return out;
  }, [blocks]);

  // 当前进行中的阶段组序号：同名阶段（如两次「验证结果」）只高亮最近出现的那一组
  const activeSeq = groups.reduce((acc, g) => (g.key === activeStage ? g.seq : acc), -1);

  // 标题文案对齐参考图：完成后「深度思考（用时3秒）」中文单位、无多余空格；思考中「深度思考中…」
  const titleText = thinkingDone
    ? `深度思考（用时${thinkSeconds != null ? thinkSeconds : 1}秒）`
    : '深度思考中…';

  return (
    <div className={`sea-thinking-card sea-thinking-flow${thinkingDone ? ' sea-thinking-done' : ' sea-thinking-running'}`}>
      <button
        type="button"
        className={`sea-think-head${open ? ' sea-think-head-open' : ''}`}
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
      >
        {/* 左侧常驻图标：完成后为 SKY 折面标（八面体折面壳 + 三条汇聚棱线，与品牌标同源笔画），思考中为 spinner */}
        <span className="sea-think-icon" aria-hidden="true">
          {thinkingDone ? (
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
              <path d="M7 1.6 11.9 4.4v5.2L7 12.4 2.1 9.6V4.4z" />
              <path d="M7 7v5.4M7 7l4.9-2.6M7 7 2.1 4.4" />
            </svg>
          ) : (
            <span className="sea-think-spinner" />
          )}
        </span>
        <span className="sea-think-title">{titleText}</span>
        <span className="sea-think-arrow" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 12 12">
            <path d="M3 4.5 L6 7.5 L9 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      <div className={`sea-collapse sea-think-body${open ? ' sea-collapse-open' : ''}`}>
        <div className="sea-collapse-inner">
          <div className="sea-stage-list">
            {groups.map(g => (
              <StageModule
                // key 带上出现序号：流程 A 的「验证结果」会出现两次，只用阶段名做 key 会重复，
                // 导致 React 复用同一节点、二次验证块被吞掉或内容串台
                key={`${g.key}-${g.seq}`}
                stageKey={g.key}
                label={g.label}
                blocks={g.blocks}
                // 高亮只落在"最近一次出现的同名阶段"上，否则修复前后的两个「验证结果」会同时显示「进行中」
                active={!thinkingDone && activeStage === g.key && activeSeq === g.seq}
                thinkingDone={thinkingDone}
                onAskSubmit={onAskSubmit}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- 阶段模块：思考流容器内的单个可折叠阶段（分析用户意图 / 理解问题 / … / 整理输出）----------
export function StageModule({ stageKey, label, blocks, active, thinkingDone, onAskSubmit }) {
  const [userOpen, setUserOpen] = useState(null);
  // 参考图形态：阶段卡片默认为单行折叠态（左侧图标 + 标题 + 已完成 + 右箭头），进行中的阶段自动展开
  const open = userOpen != null ? userOpen : !!active;
  return (
    <div className={`sea-stage${active ? ' sea-stage-active' : ''}`} data-stage={stageKey}>
      <button
        type="button"
        className={`sea-stage-head${open ? ' sea-stage-head-open' : ''}`}
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
      >
        <StageIcon stageKey={stageKey} />
        <span className="sea-stage-title">{label}</span>
        {active ? (
          <span className="sea-stage-state sea-stage-state-active">进行中</span>
        ) : (
          thinkingDone && <span className="sea-stage-state">已完成</span>
        )}
        <span className="sea-stage-arrow" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 12 12">
            <path d="M4.5 3 L7.5 6 L4.5 9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      <div className={`sea-collapse sea-stage-body${open ? ' sea-collapse-open' : ''}`}>
        <div className="sea-collapse-inner">
          <div className="sea-stage-inner">
            {blocks.map(b => {
              if (b.type === 'reasoning') {
                return (
                  <div key={b.id} className="sea-stage-text">
                    {toText(b.text)}
                  </div>
                );
              }
              if (b.type === 'tool') {
                return <ToolBox key={b.id} block={b} done={thinkingDone} />;
              }
              if (b.type === 'askuser') {
                return <AskUserBox key={b.id} block={b} onAskSubmit={onAskSubmit} />;
              }
              return null;
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- 大框内的小矩形框（可展开/收起，折叠后显示标题与摘要） ----------
// done=true（思考完成）时小框自动折叠；思考进行中自动展开。用户可手动切换覆盖自动状态。
export function SubBox({ block, onAskSubmit, done }) {
  switch (block.type) {
    case 'reasoning':
      return <ReasoningBox block={block} done={done} />;
    case 'tool':
      return <ToolBox block={block} done={done} />;
    case 'askuser':
      return <AskUserBox block={block} onAskSubmit={onAskSubmit} />;
    default:
      return null;
  }
}

// ---------- 思考小框（分析用户意图 / 深度思考；接管前后会分成两个独立小框，同一大框内） ----------
const REASONING_COLLAPSE_CHARS = 600;
export function ReasoningBox({ block, done }) {
  const [userOpen, setUserOpen] = useState(null); // null=跟随自动（默认展开；用户手动折叠后按手动状态）
  const [expanded, setExpanded] = useState(false);
  // 思考框默认展开：收到思考文本即展开显示内容，思考完成后保持展开（完整可读），
  // 用户可手动点击切换折叠/展开（userOpen 覆盖默认态）。
  const open = userOpen != null ? userOpen : true;
  const text = toText(block.text);
  const long = text.length > REASONING_COLLAPSE_CHARS;
  const showText = long && !expanded ? `${text.slice(0, REASONING_COLLAPSE_CHARS)}…` : text;
  const title = toText(block.title) || '深度思考';
  return (
    <div className="sea-sub-box sea-reasoning-box">
      <button
        type="button"
        className="sea-sub-toggle"
        onClick={() => setUserOpen(!open)}
        title={long ? '思考内容较长，可展开/收起' : ''}
      >
        <span className="sea-sub-arrow">{open ? '▾' : '▸'}</span>
        <span className="sea-sub-title">{title}</span>
        {text && <span className="sea-sub-summary">{block.summary || ''}</span>}
        {long && <span className="sea-reasoning-long">（内容较长）</span>}
      </button>
      <div className={`sea-collapse${open ? ' sea-collapse-open' : ''}`}>
        <div className="sea-collapse-inner">
          <div className="sea-reasoning-text">{showText}</div>
          {long && !expanded && (
            <button type="button" className="sea-reasoning-expand" onClick={() => setExpanded(true)}>
              展开全部
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- 工具语义化名称：工具调用展示不再千篇一律"工具调用"，而是"查看项目""添加积木"等可读名称 ----------
const TOOL_LABELS = {
  captureProjectContent: '查看项目',
  getProjectOverview: '查看项目概览',
  getTargetScripts: '查看积木脚本',
  getVariables: '查看变量',
  getCostumes: '查看造型',
  getSounds: '查看声音',
  captureStage: '舞台截图',
  createSnapshot: '保存快照',
  restoreSnapshot: '回滚快照',
  getStageState: '查看舞台状态',
  setBlockField: '修改积木字段',
  setBlockMutation: '修改积木定义',
  addBlocks: '添加积木',
  addCustomBlock: '添加自定义积木',
  deleteBlocks: '删除积木',
  getCustomBlocks: '查看自定义积木',
  setVariableValue: '设置变量值',
  addCostumeFromSvg: '添加SVG造型',
  updateCostumeSvg: '更新造型',
  listExtensions: '查看扩展',
  loadExtension: '加载扩展',
  askUser: '询问用户'
};

function toolLabel(name) {
  return TOOL_LABELS[name] || name || '调用工具';
}

// ---------- 工具记录小框（标题为工具语义化名称；BlocksCard 作为展开内容） ----------
export function ToolBox({ block, done }) {
  const tc = block.tc;
  const [userOpen, setUserOpen] = useState(null); // null=跟随自动（思考中展开，思考完成折叠）
  const open = userOpen != null ? userOpen : (done ? false : true);
  const status = tc ? tc.status : block.status;
  const title = toolLabel(tc ? tc.name : block.title);
  const summary = block.summary || toolSummary(tc);
  const isError = status === 'error' || (tc && tc.error);
  return (
    <div className={`sea-sub-box sea-tool-box${isError ? ' sea-tool-box-error' : ''}`}>
      <button
        type="button"
        className="sea-sub-toggle"
        onClick={() => setUserOpen(!open)}
      >
        <span className="sea-sub-arrow">{open ? '▾' : '▸'}</span>
        <span className={`sea-sub-status sea-sub-status-${status}`}>
          {status === 'running' ? '⚙' : (isError ? '✗' : '✓')}
        </span>
        <span className="sea-sub-title">{title}</span>
        {summary && <span className="sea-sub-summary">{summary}</span>}
      </button>
      <div className={`sea-collapse${open ? ' sea-collapse-open' : ''}`}>
        <div className="sea-collapse-inner">
          <div className="sea-sub-body">
            {tc && <ShotList artifacts={tc.artifacts} />}
            {tc && Array.isArray(tc.blocks) && tc.blocks.length > 0 ? (
              <BlocksCard tc={tc} />
            ) : (
              tc && <ToolCallRow tc={tc} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function toolSummary(tc) {
  if (!tc) return '';
  if (tc.error) return '失败';
  if (tc.addedCount != null) return `添加 ${tc.addedCount} 块积木`;
  if (tc.deleted && Array.isArray(tc.deleted)) {
    const ok = tc.deleted.filter(d => d.deleted).length;
    return `删除 ${ok} 块积木`;
  }
  if (Array.isArray(tc.artifacts) && tc.artifacts.some(a => a && a.type === 'image')) return '舞台截图';
  if (tc.ok) return '完成';
  return '';
}

// ---------- 工具截图（M0-06）：缩略图 + 点击放大 ----------
export function ShotCard({ artifact }) {
  const [open, setOpen] = useState(false);
  const src = artifact && (artifact.dataUrl || artifact.url);
  if (!src) return null;
  return (
    <div className="sea-shot-card">
      <button type="button" className="sea-shot-thumb-btn" onClick={() => setOpen(true)} title="点击放大">
        <img className="sea-shot-thumb" src={src} alt="舞台截图" />
      </button>
      <div className="sea-shot-meta">舞台截图 · 点击放大</div>
      {open && (
        <div
          className="sea-shot-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="舞台截图"
          onClick={() => setOpen(false)}
        >
          <img
            className="sea-shot-full"
            src={src}
            alt="舞台截图（放大）"
            onClick={e => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}

function ShotList({ artifacts }) {
  if (!Array.isArray(artifacts)) return null;
  const images = artifacts.filter(a => a && a.type === 'image' && (a.dataUrl || a.url));
  if (!images.length) return null;
  return (
    <div className="sea-shot-list">
      {images.map((a, i) => (
        <ShotCard key={i} artifact={a} />
      ))}
    </div>
  );
}

// ---------- 对话内选择框小框（askUser 工具）：选项 + 提交 + 自定义输入，提交后折叠 ----------
export function AskUserBox({ block, onAskSubmit }) {
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(true);
  const submitted = block.status === 'submitted';
  // IME 中文输入拦截（与 InputBar 同一规范）：选字中/选字结束 500ms 内的回车不提交
  const lastCompositionEndRef = useRef(0);
  const handleAskKey = e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      const composing = e.nativeEvent && e.nativeEvent.isComposing;
      if (composing || e.keyCode === 229 || Date.now() - lastCompositionEndRef.current < 500) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      if (custom.trim()) submit(custom.trim());
    }
  };
  const handleAskCompositionEnd = () => {
    lastCompositionEndRef.current = Date.now();
  };

  const submit = value => {
    if (busy || submitted) return;
    setBusy(true);
    if (onAskSubmit) onAskSubmit(block.id, value);
  };

  // 已提交：折叠展示，标题保留问题，摘要显示用户答案
  if (submitted) {
    return (
      <div className="sea-sub-box sea-ask-box sea-ask-submitted">
        <button type="button" className="sea-sub-toggle" onClick={() => setOpen(!open)}>
          <span className="sea-sub-arrow">{open ? '▾' : '▸'}</span>
          <span className="sea-sub-title">选择（已提交）</span>
          {block.summary && <span className="sea-sub-summary">你的回答：{toText(block.summary)}</span>}
        </button>
        <div className={`sea-collapse${open ? ' sea-collapse-open' : ''}`}>
          <div className="sea-collapse-inner">
            <div className="sea-sub-body sea-ask-body">
              <div className="sea-ask-question">{toText(block.question)}</div>
              <div className="sea-ask-answer">已提交：{toText(block.summary)}</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="sea-sub-box sea-ask-box">
      <div className="sea-ask-header">
        <span className="sea-sub-arrow">▾</span>
        <span className="sea-sub-title">需要你确认</span>
      </div>
      <div className="sea-sub-body sea-ask-body">
        <div className="sea-ask-question">{toText(block.question)}</div>
        {Array.isArray(block.options) && block.options.length > 0 && (
          <div className="sea-ask-options">
            {block.options.map((opt, i) => (
              <button key={i} type="button" className="sea-ask-option" onClick={() => submit(toText(opt))}>
                {toText(opt)}
              </button>
            ))}
          </div>
        )}
        <div className="sea-ask-custom">
          <input
            type="text"
            className="sea-ask-input"
            value={custom}
            onChange={e => setCustom(e.target.value)}
            placeholder="或者输入自定义内容…"
            onKeyDown={handleAskKey}
            onCompositionEnd={handleAskCompositionEnd}
          />
          <button
            type="button"
            className="sea-ask-submit"
            disabled={busy || !custom.trim()}
            onClick={() => submit(custom.trim())}
          >
            提交
          </button>
        </div>
        <div className="sea-ask-hint">选择一项或输入内容后提交，AI 将根据你的回答继续工作。</div>
      </div>
    </div>
  );
}

// ---------- 工具调用行（错误态展示；展开内容用） ----------
// 折叠标题显示中文语义名（ToolBox 的 toolLabel），展开内容显示原英文工具名，
// 中文语义名作为灰色小字附注，满足"标题中文、展开英文原标签"的展示要求。
export function ToolCallRow({ tc }) {
  const status = tc.status || 'done';
  const label = toolLabel(tc.name);
  const nameZh = tc.name && tc.name !== label ? label : '';
  if (status === 'error') {
    return (
      <div className="sea-tool sea-tool-error">
        <span className="sea-tool-status sea-tool-error-status">✗</span>
        <span className="sea-tool-name" title={tc.name}>{truncateFilename(tc.name, 28)}</span>
        {nameZh && <span className="sea-tool-name-zh">{nameZh}</span>}
        <code className="sea-tool-args" title={tc.args}>{truncateFilename(tc.args, 120)}</code>
        {tc.error && <div className="sea-tool-error-msg">错误：{tc.error}</div>}
      </div>
    );
  }
  if (Array.isArray(tc.blocks) && tc.blocks.length > 0) {
    return <BlocksCard tc={tc} />;
  }
  return (
    <div className="sea-tool">
      <span className={`sea-tool-status sea-tool-${status}`}>
        {status === 'running' ? '⚙' : '✓'}
      </span>
      <span className="sea-tool-name" title={tc.name}>{truncateFilename(tc.name, 28)}</span>
      {nameZh && <span className="sea-tool-name-zh">{nameZh}</span>}
      <code className="sea-tool-args" title={tc.args}>{truncateFilename(tc.args, 120)}</code>
    </div>
  );
}

// ---------- 积木操作结果卡片（按 topLevel 脚本分组，可折叠） ----------
export function BlocksCard({ tc }) {
  const [open, setOpen] = useState(false);
  const blocks = tc.blocks || [];
  const topLevel = blocks.filter(b => b.topLevel);
  const nested = blocks.filter(b => !b.topLevel);
  const groups = [
    ...topLevel.map((b, i) => ({ title: `脚本 ${i + 1}（入口：${b.zh || b.opcode}）`, list: chainOf(b, blocks) })),
    ...(nested.length > 0 ? [{ title: '附属积木（嵌套/参数）', list: nested }] : [])
  ];
  return (
    <div className="sea-blocks-card">
      <button type="button" className="sea-blocks-toggle" onClick={() => setOpen(!open)}>
        {open ? '▾ ' : '▸ '}积木操作完成：本次添加 {tc.addedCount != null ? tc.addedCount : blocks.length} 块
        {topLevel.length > 1 ? `，共 ${topLevel.length} 个独立脚本` : ''}
      </button>
      <div className={`sea-collapse${open ? ' sea-collapse-open' : ''}`}>
        <div className="sea-collapse-inner">
          <div className="sea-blocks-body">
            {groups.map((g, gi) => (
              <div key={gi} className="sea-blocks-group">
                <div className="sea-blocks-group-title">{g.title}</div>
                <div className="sea-blocks-list">
                  {g.list.map((b, bi) => (
                    <div key={bi} className="sea-block-item">
                      <code className="sea-block-opcode">{b.opcode}</code>
                      <span className="sea-block-zh">{b.zh || b.opcode}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// 展开 topLevel 块的脚本链（next 串联），并标出分支输入
function chainOf(head, blocks) {
  const byId = {};
  blocks.forEach(b => { byId[b.id] = b; });
  const chain = [head];
  let cur = head;
  let guard = 0;
  while (cur && cur.next != null && byId[cur.next] && guard < 200) {
    cur = byId[cur.next];
    chain.push(cur);
    guard += 1;
  }
  return chain;
}

function shorten(s, n) {
  const str = s == null ? '' : String(s);
  return str.length > n ? `${str.slice(0, n)}…` : str;
}

// 长文件名中间省略（可复用）：保留完整扩展名后缀（如 .pdf / .docx / .xlsx），
// 中间用省略号截断；无扩展名或后缀过长时退化为尾部省略。
// 展示时配合 CSS 兜底（overflow/ellipsis/white-space）与 title 完整名悬浮提示。
export function truncateFilename(name, maxLen = 28) {
  const str = name == null ? '' : String(name);
  if (str.length <= maxLen) return str;
  const dot = str.lastIndexOf('.');
  const ext = dot > 0 ? str.slice(dot) : '';
  if (dot <= 0 || ext.length > 12) {
    return `${str.slice(0, Math.max(1, maxLen - 1))}…`;
  }
  const head = Math.max(1, maxLen - ext.length - 1);
  return `${str.slice(0, head)}…${ext}`;
}

// ---------- 悬浮接管横条（顶部居中，工作期间显示；与 ChatSession 暂停/恢复/结束真实联动） ----------
export function AgentTakeoverBar({ visible, paused, onTakeover, onEnd }) {
  if (!visible) return null;
  const bar = (
    <div className={`sea-takeover-bar${paused ? ' sea-takeover-paused' : ''}`}>
      <span className="sea-takeover-text">
        {paused ? '已暂停，请操作项目，完成后点「恢复」继续' : 'Agent 正在读取/操作你的项目，请尽量不要操作项目内容'}
      </span>
      <button
        type="button"
        className="sea-takeover-btn sea-takeover-toggle"
        onClick={onTakeover}
        title={paused ? '恢复 Agent 继续工作' : '暂停 Agent，由你操作项目'}
      >
        {paused ? '恢复' : '接管'}
      </button>
      <button
        type="button"
        className="sea-takeover-btn sea-takeover-end"
        onClick={onEnd}
        title="中止当前请求并清理工作状态"
      >
        结束
      </button>
    </div>
  );
  // 用 Portal 渲染到 document.body：窗口外壳拖动会对 .sea-window 祖先施加 transform，
  // 若横幅仍在窗口内，position:fixed 会退化为相对窗口定位并跟随拖动跑到标题栏。
  return createPortal(bar, document.body);
}

// ---------- 输入栏（大圆角矩形） ----------
// 布局：圆角矩形内上方为已选附件条（有附件时出现）、下方为输入区 + 左胶囊 + 右「上传文件 / 发送」圆形按钮。
// 右下第一枚圆钮是**真实的上传文件**（打开系统文件选择器），不再承载模型设置菜单；
// 设置入口已移到左侧栏底部横条按钮（见 SessionList 底部）。
export function InputBar({
  value, onChange, onSend, onStop, streaming,
  // 两枚胶囊为受控组件：状态由 AIWindow 持有并持久化，真实参与请求参数与工具集
  deepThink = false, smartSearch = false, onToggleDeepThink, onToggleSmartSearch,
  // 附件：受控列表 + 选择/移除回调（文件由 AIWindow 侧读取并进入本轮请求上下文）
  attachments = [], onAddFiles, onRemoveAttachment, attachBusy = false
}) {
  const inputRef = useRef(null);
  const fileRef = useRef(null);
  const toggleDeepThink = () => { if (onToggleDeepThink) onToggleDeepThink(!deepThink); };
  const toggleSmartSearch = () => { if (onToggleSmartSearch) onToggleSmartSearch(!smartSearch); };
  // 打开系统文件选择器（真实 <input type=file>，非模拟点击）
  const openFilePicker = () => {
    if (fileRef.current) {
      fileRef.current.value = '';
      fileRef.current.click();
    }
  };
  const handlePick = e => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length && onAddFiles) onAddFiles(files);
    if (e.target) e.target.value = '';
  };
  const handleDrop = e => {
    e.preventDefault();
    const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
    if (files.length && onAddFiles) onAddFiles(files);
  };
  // IME 中文输入拦截：选字中（isComposing / keyCode 229）回车不发送；
  // 并记录"选字刚结束"时间戳，选字结束后 500ms 内的回车同样拦截（候选词上屏防误发）
  const lastCompositionEndRef = useRef(0);
  // 单行自适应高度：先归零读 scrollHeight，再用实际 line-height 反推行数，
  // 空态与单行文字都落到「1 行」的同一像素高度（杜绝空态两行、输入一行反而更高的一行误差累积）；
  // 仅真实换行使行数增加时才增长，超过上限（MAX_INPUT_HEIGHT，与 CSS max-height 一致）转为内部滚动。
  const MAX_INPUT_HEIGHT = 156;
  const autoResize = () => {
    const el = inputRef.current;
    if (!el) return;
    const cs = window.getComputedStyle(el);
    const lineHeight = parseFloat(cs.lineHeight) || 26;
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const borderTop = parseFloat(cs.borderTopWidth) || 0;
    const borderBottom = parseFloat(cs.borderBottomWidth) || 0;
    // 置零后测量：上一次的内联 height 不参与本次计算
    el.style.height = '0px';
    const inner = el.scrollHeight - padTop - padBottom - borderTop - borderBottom;
    const lines = Math.max(1, Math.round(inner / lineHeight));
    const boxHeight = lines * lineHeight + padTop + padBottom + borderTop + borderBottom;
    el.style.height = `${Math.min(boxHeight, MAX_INPUT_HEIGHT)}px`;
    el.style.overflowY = boxHeight > MAX_INPUT_HEIGHT ? 'auto' : 'hidden';
  };
  // 挂载、发送后清空、切换会话等任何 value 变更后重新校正（受控组件在渲染后才有新尺寸）
  useEffect(() => { autoResize(); }, [value]);
  const handleKey = e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      const composing = e.nativeEvent && e.nativeEvent.isComposing;
      if (composing || e.keyCode === 229 || Date.now() - lastCompositionEndRef.current < 500) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      onSend();
    }
  };
  const handleCompositionEnd = () => {
    lastCompositionEndRef.current = Date.now();
  };
  return (
    <div
      className="sea-inputbar"
      data-deep-think={deepThink ? 'on' : 'off'}
      data-smart-search={smartSearch ? 'on' : 'off'}
    >
      <div className="sea-inputbar-capsule" onDrop={handleDrop} onDragOver={e => e.preventDefault()}>
        {/* 真实文件选择器：右下圆钮点击即触发，支持多选；也可把文件直接拖进输入框 */}
        <input
          ref={fileRef}
          type="file"
          multiple
          className="sea-file-input"
          onChange={handlePick}
          data-testid="sea-file-input"
          aria-hidden="true"
          tabIndex={-1}
        />
        {attachments.length > 0 && (
          <div className="sea-attach-list" data-count={attachments.length}>
            {attachments.map(a => (
              <div key={a.id} className={`sea-attach-chip sea-attach-${a.kind}`} title={`${a.name}（${a.sizeText || ''}）`}>
                {a.kind === 'image' && a.preview ? (
                  <img className="sea-attach-thumb" src={a.preview} alt={a.name} />
                ) : (
                  <span className="sea-attach-icon" aria-hidden="true">
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9.5 1.8H4.4a1 1 0 0 0-1 1v10.4a1 1 0 0 0 1 1h7.2a1 1 0 0 0 1-1V5.1Z" />
                      <path d="M9.4 1.9v3.2h3.1" />
                    </svg>
                  </span>
                )}
                <span className="sea-attach-meta">
                  <span className="sea-attach-name">{a.name}</span>
                  <span className="sea-attach-size">{a.sizeText || ''}{a.truncated ? ' · 已截断' : ''}{a.error ? ' · 未读取' : ''}</span>
                </span>
                <button
                  type="button"
                  className="sea-attach-remove"
                  title="移除附件"
                  aria-label={`移除附件 ${a.name}`}
                  onClick={() => onRemoveAttachment && onRemoveAttachment(a.id)}
                >
                  ✕
                </button>
              </div>
            ))}
            {attachBusy && <span className="sea-attach-busy">读取中…</span>}
          </div>
        )}
        <textarea
          ref={inputRef}
          className="sea-input"
          value={value}
          onChange={e => {
            onChange(e.target.value);
            autoResize();
          }}
          onKeyDown={handleKey}
          onCompositionEnd={handleCompositionEnd}
          placeholder="给 SkyEditor Agent 发送消息，Enter 发送 / Shift+Enter 换行"
          rows={1}
        />
        <div className="sea-inputbar-toolbar">
          <button
            type="button"
            className={`sea-pill${deepThink ? ' sea-pill-on' : ''}`}
            onClick={toggleDeepThink}
            data-pill="deep-think"
            data-state={deepThink ? 'on' : 'off'}
            title={deepThink ? '深度思考：已开启（本轮走思考流）' : '深度思考：已关闭（本轮不请求思考流）'}
            aria-pressed={deepThink}
            aria-label={`深度思考：${deepThink ? '已开启' : '已关闭'}`}
          >
            {/* 图标：SKY 折面标体系（双层折面壳 = 深），与品牌标同源笔画 */}
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 1.5 13.9 4.6v6.8L8 14.5 2.1 11.4V4.6z" />
              <path d="M8 4.9 11.2 6.7v3.6L8 12.1 4.8 10.3V6.7z" />
            </svg>
            <span>深度思考</span>
          </button>
          <button
            type="button"
            className={`sea-pill${smartSearch ? ' sea-pill-on' : ''}`}
            onClick={toggleSmartSearch}
            data-pill="smart-search"
            data-state={smartSearch ? 'on' : 'off'}
            title={smartSearch ? '智能搜索：已开启（检索类工具参与本轮）' : '智能搜索：已关闭（本轮不提供检索类工具）'}
            aria-pressed={smartSearch}
            aria-label={`智能搜索：${smartSearch ? '已开启' : '已关闭'}`}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="8" cy="8" r="5.8" />
              <path d="M2.4 8h11.2M8 2.2c1.7 1.6 2.6 3.6 2.6 5.8S9.7 12.2 8 13.8C6.3 12.2 5.4 10.2 5.4 8S6.3 3.8 8 2.2Z" />
            </svg>
            <span>智能搜索</span>
          </button>
          <span className="sea-inputbar-spacer" />
          {/* 右下第一枚圆钮：真实上传文件（打开系统文件选择器）；设置已移出，不再有弹出菜单 */}
          <button
            type="button"
            className="sea-btn sea-btn-attach"
            title="上传文件（txt / md / 代码 / 图片等）"
            aria-label="上传文件"
            onClick={openFilePicker}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M11.6 6.1 6.7 11a2.3 2.3 0 0 1-3.3-3.3l5.3-5.3a1.8 1.8 0 0 1 2.6 2.6l-5.3 5.3a.9.9 0 0 1-1.3-1.3l4.6-4.6" />
            </svg>
          </button>
          {streaming ? (
            <button type="button" className="sea-btn sea-btn-stop" onClick={() => onStop()} title="停止">
              <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><rect x="3" y="3" width="8" height="8" rx="1.6" /></svg>
            </button>
          ) : (
            <button type="button" className="sea-btn sea-btn-send" onClick={() => onSend()} title="发送" aria-label="发送">
              <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 13V3M4 6.8 8 2.8l4 4" />
              </svg>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- 右侧附件预览栏（本轮新增）：默认收起为右侧窄条，展开后汇集本会话的图片与文件 ----------
// 数据全部来自真实附件对象（消息上挂载的 msg.attachments + 输入框待发附件）：
//   image  -> 带 dataUrl 预览，可缩略图 / 面板内大图；
//   text   -> 带正文，可内联预览并在新标签打开 / 下载；
//   binary -> 仅元信息（名称 / 类型 / 大小），如实提示无内联预览，不做任何虚构内容。
const ATT_DOC_PATH = 'M9.1 1.9H4.7A1.2 1.2 0 0 0 3.5 3.1v9.8a1.2 1.2 0 0 0 1.2 1.2h6.6a1.2 1.2 0 0 0 1.2-1.2V5.1z';
const ATT_DOC_FOLD = 'M9.1 1.9v3.2h3.4';

function attTypeLabel(a) {
  const name = String(a && a.name ? a.name : '');
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1).toUpperCase();
  const mime = String(a && a.mime ? a.mime : '');
  if (mime) {
    const sub = mime.split('/').pop();
    if (sub) return sub.toUpperCase();
  }
  return '文件';
}

// 是否具备浏览器端可打开的本体（图片 dataUrl / 文本正文）；二进制仅元信息，返回 false
function attHasBody(a) {
  if (!a) return false;
  if (a.preview) return true;
  return typeof a.text === 'string' && a.text.length > 0;
}

function attBodyUrl(a) {
  try {
    if (a && a.preview) return a.preview;
    if (a && typeof a.text === 'string' && a.text.length > 0) {
      return URL.createObjectURL(new Blob([a.text], { type: a.mime || 'text/plain' }));
    }
  } catch (e) {
    return null;
  }
  return null;
}

export function AttachmentPanel({ items, open, onToggle, focus, leaving, onOpenPanel, view = 'home', onViewChange }) {
  const rows = useMemo(() => (Array.isArray(items)
    ? items.filter(a => a && a.name).map((a, i) => ({ att: a, key: String(a.id || `att-${i}-${a.name}`) }))
    : []), [items]);
  const imageRows = useMemo(() => rows.filter(r => r.att.kind === 'image' && !!r.att.preview), [rows]);
  const fileRows = useMemo(() => rows.filter(r => !(r.att.kind === 'image' && !!r.att.preview)), [rows]);
  const [previewKey, setPreviewKey] = useState(null);
  const [detailKey, setDetailKey] = useState(null);
  const [activeKey, setActiveKey] = useState(null);
  // 侧栏两视图（由外部受控：右栏首页卡片与对话内附件点击共同驱动）：
  // home = 侧栏首页（工作区文件 / 新建终端 / 浏览器 / 附件四个真实能力入口）；
  // att  = 当前会话附件列表。
  // 插件不在右栏：它是主内容区的完整页面（见 AgentPluginsPage）。
  const panelView = view === 'att' ? 'att' : 'home';
  const setPanelView = next => { if (typeof onViewChange === 'function') onViewChange(next); };
  // 宿主确实没有的能力（内置浏览器）只给明确空态说明，不做假入口
  const [homeNotice, setHomeNotice] = useState(null);
  // 进入态：先以 0 宽挂载一帧，下一帧再切到目标宽度，让宽度/透明度全程走 transition。
  // 不用 @keyframes 做展开：动画 forwards 填充会长期占住 width，收起时 transition 无法插值。
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (!open) { setEntered(false); return undefined; }
    setEntered(false);
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => setEntered(true));
    });
    return () => { window.cancelAnimationFrame(raf1); window.cancelAnimationFrame(raf2); };
  }, [open]);

  // 收起面板时内部预览一并复位，避免下次展开停留在旧大图 / 旧详情
  useEffect(() => {
    if (!open) {
      setPreviewKey(null); setDetailKey(null); setActiveKey(null);
      setHomeNotice(null);
    }
  }, [open]);

  const previewRow = previewKey ? (rows.find(r => r.key === previewKey) || null) : null;
  const detailRow = detailKey ? (rows.find(r => r.key === detailKey) || null) : null;

  // 由对话内点击附件进入时按目标定位：图片直达大图，文本/二进制直达详情，并高亮该条目。
  // focus 为 { item, seq }，seq 变化即视为一次新的“点开”请求，同一附件重复点击也会重新定位。
  useEffect(() => {
    if (!open || !focus || !focus.item) return undefined;
    const f = focus.item;
    const row = rows.find(r => (f.id && r.att.id === f.id)
      || (r.att.name === f.name && (f.size == null || r.att.size === f.size)));
    if (!row) return undefined;
    setPanelView('att');
    setHomeNotice(null);
    setActiveKey(row.key);
    if (row.att.kind === 'image' && row.att.preview) { setDetailKey(null); setPreviewKey(row.key); }
    else { setPreviewKey(null); setDetailKey(row.key); }
    const t = window.setTimeout(() => {
      const el = document.querySelector(`[data-att-key="${row.key}"]`);
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
    }, 80);
    return () => window.clearTimeout(t);
  }, [open, focus, rows]);

  // Esc 仅退出面板内部的大图 / 详情，不拦截其它按键
  useEffect(() => {
    if (!previewKey && !detailKey) return undefined;
    const onKey = e => {
      if (e.key === 'Escape') { setPreviewKey(null); setDetailKey(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewKey, detailKey]);

  const handleOpenNewTab = row => {
    const url = attBodyUrl(row.att);
    if (!url) return;
    window.open(url, '_blank', 'noopener');
    if (!row.att.preview) setTimeout(() => URL.revokeObjectURL(url), 8000);
  };

  const handleDownload = row => {
    const url = attBodyUrl(row.att);
    if (!url) return;
    const el = document.createElement('a');
    el.href = url;
    el.download = row.att.name || 'attachment';
    document.body.appendChild(el);
    el.click();
    el.remove();
    if (!row.att.preview) setTimeout(() => URL.revokeObjectURL(url), 8000);
  };

  const total = rows.length;

  // 收起态不再挂载任何纵向窄条 / 占位元素：面板整体不渲染，对话区直接占满右侧可用宽度。
  // 展开仅由对话区右上角的开合按钮、以及点击对话内附件两条路径驱动。
  if (!open) return null;

  return (
    <aside className="sea-attpanel" data-open="true" data-leaving={leaving ? 'true' : 'false'}
      data-entering={!entered && !leaving ? 'true' : 'false'} aria-label="侧栏">
      <div className="sea-attpanel-body">
          <div className="sea-attpanel-head">
            <span className="sea-attpanel-head-ico" aria-hidden="true">
              {panelView === 'home' ? (
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2.5 7.3 8 2.8l5.5 4.5" />
                  <path d="M4.2 6.5v6.2a.9.9 0 0 0 .9.9h5.8a.9.9 0 0 0 .9-.9V6.5" />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 1.9 13.6 5v6L8 14.1 2.4 11V5z" />
                  <path d="M2.6 5.1 8 8l5.4-2.9M8 8v6" />
                </svg>
              )}
            </span>
            <span className="sea-attpanel-title">
              {panelView === 'home' ? '侧栏' : '附件'}
              {panelView === 'att' && total > 0 && <span className="sea-attpanel-num">{total}</span>}
            </span>
            {panelView !== 'home' ? (
              <button
                type="button"
                className="sea-attpanel-homebtn"
                onClick={() => setPanelView('home')}
                title="返回侧栏主页"
                aria-label="返回侧栏主页"
                data-testid="sea-sidehome-back"
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10 3.2 5.2 8 10 12.8" />
                </svg>
              </button>
            ) : null}
            <button
              type="button"
              className="sea-attpanel-collapse"
              onClick={onToggle}
              title="收起面板"
              aria-expanded="true"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6 3.2 10.8 8 6 12.8" />
              </svg>
            </button>
          </div>
          <div className="sea-attpanel-scroll">
            {panelView === 'home' ? (
              <div className="sea-sidehome" data-testid="sea-sidebar-home">
                <div className="sea-sidehome-list">
                  <button
                    type="button"
                    className="sea-home-card"
                    data-testid="sea-sidehome-files"
                    onClick={() => {
                      setHomeNotice(null);
                      if (typeof onOpenPanel === 'function') onOpenPanel('files');
                    }}
                    title="打开工作区文件（当前项目资源文件）"
                  >
                    <span className="sea-home-ico" aria-hidden="true">
                      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2.1 4.3c0-.5.4-.9.9-.9h2.6l1.2 1.5h6.2c.5 0 .9.4.9.9v5.9c0 .5-.4.9-.9.9H3c-.5 0-.9-.4-.9-.9z" />
                        <path d="M2.1 6.4h11.8" />
                      </svg>
                    </span>
                    <span className="sea-home-text">
                      <span className="sea-home-title">工作区文件</span>
                      <span className="sea-home-sub">浏览当前项目资源文件</span>
                    </span>
                    <span className="sea-home-key" aria-hidden="true">Ctrl P</span>
                  </button>
                  <button
                    type="button"
                    className="sea-home-card"
                    data-testid="sea-sidehome-terminal"
                    onClick={() => {
                      setHomeNotice(null);
                      if (typeof onOpenPanel === 'function') onOpenPanel('terminal');
                    }}
                    title="新建终端（在项目工作区运行命令）"
                  >
                    <span className="sea-home-ico" aria-hidden="true">
                      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="1.9" y="2.9" width="12.2" height="10.2" rx="1.6" />
                        <path d="M4.6 6.1 6.7 8l-2.1 1.9" />
                        <path d="M8.6 10.2h2.8" />
                      </svg>
                    </span>
                    <span className="sea-home-text">
                      <span className="sea-home-title">新建终端</span>
                      <span className="sea-home-sub">在项目工作区运行命令</span>
                    </span>
                    <span className="sea-home-key" aria-hidden="true">Ctrl `</span>
                  </button>
                  <button
                    type="button"
                    className="sea-home-card sea-home-card-muted"
                    data-testid="sea-sidehome-browser"
                    onClick={() => {
                      // 宿主未内置网页浏览器：明确空态说明，不弹假面板（宿主侧也不响应 browser）
                      setHomeNotice('当前项目未内置浏览器，暂无法打开');
                    }}
                    title="浏览器（当前项目未内置）"
                  >
                    <span className="sea-home-ico" aria-hidden="true">
                      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="8" cy="8" r="6.1" />
                        <path d="M1.9 8h12.2" />
                        <path d="M8 1.9c1.8 1.7 2.7 3.8 2.7 6.1S9.8 12.4 8 14.1C6.2 12.4 5.3 10.3 5.3 8S6.2 3.6 8 1.9z" />
                      </svg>
                    </span>
                    <span className="sea-home-text">
                      <span className="sea-home-title">浏览器</span>
                      <span className="sea-home-sub">当前项目未内置</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="sea-home-card"
                    data-testid="sea-sidehome-attach"
                    onClick={() => setPanelView('att')}
                    title="附件（查看当前会话的图片与文件）"
                  >
                    <span className="sea-home-ico" aria-hidden="true">
                      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M8 1.9 13.6 5v6L8 14.1 2.4 11V5z" />
                        <path d="M2.6 5.1 8 8l5.4-2.9M8 8v6" />
                      </svg>
                    </span>
                    <span className="sea-home-text">
                      <span className="sea-home-title">附件</span>
                      <span className="sea-home-sub">{total > 0 ? `当前会话 ${total} 个附件` : '当前会话暂无附件'}</span>
                    </span>
                  </button>
                </div>
                {homeNotice && (
                  <div className="sea-home-notice" data-testid="sea-sidehome-notice" role="status">{homeNotice}</div>
                )}
              </div>
            ) : total === 0 ? (
              <div className="sea-attpanel-empty">
                当前会话还没有附件
                <span>发送图片或文件后会自动汇集到这里</span>
              </div>
            ) : (
              <>
                {imageRows.length > 0 && (
                  <section className="sea-attpanel-sec">
                    <div className="sea-attpanel-sec-title">
                      <span className="sea-attpanel-sec-ico" aria-hidden="true">
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="2.2" y="3" width="11.6" height="10" rx="2" />
                          <path d="M2.6 10.6 6 7.4l2.6 2.4 1.7-1.5 3.1 2.6" />
                          <circle cx="10.4" cy="6" r="1.1" />
                        </svg>
                      </span>
                      <span className="sea-attpanel-sec-name">图片</span>
                      <span className="sea-attpanel-sec-num">{imageRows.length}</span>
                    </div>
                    <div className="sea-attpanel-grid">
                      {imageRows.map(row => (
                        <button
                          type="button"
                          key={row.key}
                          className="sea-attpanel-thumb"
                          data-att-key={row.key}
                          data-active={activeKey === row.key || previewKey === row.key ? 'true' : 'false'}
                          onClick={() => { setActiveKey(row.key); setPreviewKey(row.key); }}
                          title={`${row.att.name}（查看大图）`}
                        >
                          <img className="sea-attpanel-thumb-img" src={row.att.preview} alt={row.att.name} loading="lazy" />
                          <span className="sea-attpanel-thumb-name">{row.att.name}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                {fileRows.length > 0 && (
                  <section className="sea-attpanel-sec">
                    <div className="sea-attpanel-sec-title">
                      <span className="sea-attpanel-sec-ico" aria-hidden="true">
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M9 1.9H4.6a1.6 1.6 0 0 0-1.6 1.6v9a1.6 1.6 0 0 0 1.6 1.6h6.8a1.6 1.6 0 0 0 1.6-1.6V5.5z" />
                          <path d="M9 1.9v3.6h4" />
                        </svg>
                      </span>
                      <span className="sea-attpanel-sec-name">文件</span>
                      <span className="sea-attpanel-sec-num">{fileRows.length}</span>
                    </div>
                    <ul className="sea-attpanel-files">
                      {fileRows.map(row => (
                        <li key={row.key}>
                          <button
                            type="button"
                            className="sea-attpanel-file"
                            data-att-key={row.key}
                            data-active={activeKey === row.key || detailKey === row.key ? 'true' : 'false'}
                            onClick={() => { setActiveKey(row.key); setDetailKey(row.key); }}
                            title={`${row.att.name}（打开）`}
                          >
                            <span className="sea-attpanel-file-icon" aria-hidden="true">
                              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                                <path d={ATT_DOC_PATH} />
                                <path d={ATT_DOC_FOLD} />
                              </svg>
                            </span>
                            <span className="sea-attpanel-file-main">
                              <span className="sea-attpanel-file-name">{row.att.name}</span>
                              <span className="sea-attpanel-file-meta">{attTypeLabel(row.att)} · {row.att.sizeText || '大小未知'}</span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </>
            )}
          </div>
          {previewRow && (
            <div className="sea-attpanel-viewer">
              <div className="sea-attpanel-viewer-head">
                <button type="button" className="sea-attpanel-back" onClick={() => setPreviewKey(null)} title="返回列表">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10 3.2 5.2 8 10 12.8" />
                  </svg>
                </button>
                <span className="sea-attpanel-viewer-name" title={previewRow.att.name}>{previewRow.att.name}</span>
                <button type="button" className="sea-attpanel-act" onClick={() => handleDownload(previewRow)} title="下载原图">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M8 2.6v8.2M4.8 7.8 8 11l3.2-3.2M3.2 13.2h9.6" />
                  </svg>
                </button>
              </div>
              <div className="sea-attpanel-viewer-body">
                <img className="sea-attpanel-viewer-img" src={previewRow.att.preview} alt={previewRow.att.name} />
              </div>
              <div className="sea-attpanel-viewer-foot">{attTypeLabel(previewRow.att)} · {previewRow.att.sizeText || '大小未知'}</div>
            </div>
          )}
          {detailRow && (
            <div className="sea-attpanel-viewer">
              <div className="sea-attpanel-viewer-head">
                <button type="button" className="sea-attpanel-back" onClick={() => setDetailKey(null)} title="返回列表">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10 3.2 5.2 8 10 12.8" />
                  </svg>
                </button>
                <span className="sea-attpanel-viewer-name" title={detailRow.att.name}>{detailRow.att.name}</span>
                {attHasBody(detailRow.att) && (
                  <button type="button" className="sea-attpanel-act" onClick={() => handleOpenNewTab(detailRow)} title="在新标签打开">
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9.4 2.6h4v4M13.4 2.6 7.6 8.4M11.6 9.6v3.2a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1h3.2" />
                    </svg>
                  </button>
                )}
                {attHasBody(detailRow.att) && (
                  <button type="button" className="sea-attpanel-act" onClick={() => handleDownload(detailRow)} title="下载文件">
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M8 2.6v8.2M4.8 7.8 8 11l3.2-3.2M3.2 13.2h9.6" />
                    </svg>
                  </button>
                )}
              </div>
              <div className="sea-attpanel-viewer-body">
                <div className="sea-attpanel-meta">
                  <div><span>类型</span><b>{attTypeLabel(detailRow.att)}</b></div>
                  <div><span>大小</span><b>{detailRow.att.sizeText || '—'}</b></div>
                  <div><span>形式</span><b>{detailRow.att.mime || '未提供'}</b></div>
                </div>
                {typeof detailRow.att.text === 'string' && detailRow.att.text.length > 0 ? (
                  <>
                    <div className="sea-attpanel-text-head">
                      <span>文本内容预览</span>
                      <span>{detailRow.att.truncated ? '附件过长，仅显示前段正文' : `共 ${detailRow.att.text.length} 字`}</span>
                    </div>
                    <pre className="sea-attpanel-text">{detailRow.att.text.slice(0, 6000)}</pre>
                  </>
                ) : (
                  <div className="sea-attpanel-note">
                    {detailRow.att.kind === 'image'
                      ? '该图片的缩略图仅存在于当前会话内存，重新打开会话后不再保留，这里只展示文件元信息。'
                      : '该格式为二进制文件，浏览器端没有可内联预览的文本，这里只展示文件元信息。'}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
    </aside>
  );
}

// ---------- 阅读排版设置（正文字号 / 行间距）----------
// 正文排版全部由 CSS 变量驱动（--sea-font-size / --sea-line-height），此处只提供默认值与取值范围，
// 用户调整后由 AIWindow 写入 CSS 变量（实时预览）并持久化到 localStorage。
// 定义本体在 storage.js（本地存储校验复用同一份），此处仅对外转出，保持既有引用路径不变。
export { DEFAULT_TYPO, TYPO_LIMITS, normalizeTypo };

// ---------- Agent-设置 独立窗口（skyeditor-agent 自绘：可拖动独立小窗口，非 scratch-gui 主题窗口架构） ----------
const NAMING_LANGUAGE_OPTIONS = [
  { value: 'auto', label: '视情况（推荐）', desc: '默认中文，涉及英文专有名词/算法名时使用英文，需要兼顾时中英混合' },
  { value: 'zh', label: '中文', desc: '变量、广播、自定义积木等一律使用中文名称' },
  { value: 'en', label: '英文', desc: '一律使用英文名称，保持 Scratch 社区惯例（小写/下划线）' },
  { value: 'mixed', label: '中英混合', desc: '主体概念用中文，技术/缩写概念用英文' }
];

// 设置面板走编辑器统一窗口：窗口 id 与默认几何
const AGENT_SETTINGS_WINDOW_ID = 'sky-agent-settings';
const AGENT_SETTINGS_SIZE = { width: 660, height: 470 };

const START_PAGE_OPTIONS = [
  { value: 'home', label: '打开首页', desc: '每次都从首页开始，需要时再手动进入某个会话' },
  { value: 'last', label: '上次会话', desc: '自动继续上一次关闭时的会话（默认）' },
  { value: 'picker', label: '选择会话', desc: '先列出历史会话，由你挑选这次要进入哪一个' }
];

const SETTINGS_TABS = [
  { id: 'general', label: '启动与首页' },
  { id: 'model', label: '模型设置' },
  { id: 'behavior', label: 'Agent 行为' },
  { id: 'typography', label: '阅读排版' }
];

/**
 * Agent 设置面板（统一窗口内容区）。
 * focusKey='startPage' 时自动切到「启动与首页」并高亮默认启动页分组 —— 供首页浮动通知里的「此处」直达。
 */
export function AgentSettingsWindow({ agent, onChange, onClose, typo, onTypoChange, onResetTypo, focusKey, focusNonce }) {
  const [tab, setTab] = useState(focusKey === 'startPage' ? 'general' : (focusKey ? 'general' : 'model'));
  // 目标分组高亮环：短时高亮后自动褪去，不干扰后续操作
  const [focusGroup, setFocusGroup] = useState(focusKey || null);
  const set = patch => onChange({ ...agent, ...patch });
  const currentProvider = PROVIDERS.find(p => p.id === agent.provider) || PROVIDERS[0];
  const naming = agent.namingLanguage || 'auto';
  const startPage = START_PAGES.indexOf(agent.startPage) >= 0 ? agent.startPage : 'last';
  // 阅读排版（字号/行间距）：受控于上层 AIWindow，拖动即通过 CSS 变量实时预览
  const typoValue = normalizeTypo(typo);
  const setTypo = patch => {
    if (onTypoChange) onTypoChange(normalizeTypo({ ...typoValue, ...patch }));
  };
  const resetTypo = () => {
    if (onResetTypo) onResetTypo();
    else if (onTypoChange) onTypoChange({ ...DEFAULT_TYPO });
  };

  // 外部（首页浮动通知）点击「此处」→ 定位到默认启动页设置项并高亮
  useEffect(() => {
    if (!focusKey) return undefined;
    setTab('general');
    setFocusGroup(focusKey);
    const timer = window.setTimeout(() => setFocusGroup(null), 2400);
    return () => window.clearTimeout(timer);
  }, [focusKey, focusNonce]);

  // ===== 接入编辑器统一窗口（SKYEditor 主题窗口）=====
  // 面板 DOM 交给 scratch-gui 的 sky-addon-window-bridge，由宿主 sky-addon-window-host
  // 用 ThemedWindow 渲染：SKY 主题下是 Win11 窗口壳（标题栏/三按钮/拖拽/缩放/系统菜单/
  // 焦点置顶全部由外壳提供），TurboWarp 主题下是官方 Modal 弹窗。
  // agent 侧不再自绘任何窗口壳，也不处理拖动、缩放、最大化与关闭动画。
  const bodyRef = useRef(null);
  if (!bodyRef.current && typeof document !== 'undefined') bodyRef.current = document.createElement('div');
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const body = bodyRef.current;
    const bridge = typeof window !== 'undefined' ? window.__skyAddonWindow : null;
    if (!body || !bridge || typeof bridge.mount !== 'function') return undefined;
    // 面板容器填满窗口内容区（宿主 slot 是 flex 纵向容器）
    Object.assign(body.style, {
      display: 'flex',
      flexDirection: 'column',
      flex: '1 1 auto',
      minHeight: '0',
      height: '100%',
      width: '100%'
    });
    bridge.mount({
      id: AGENT_SETTINGS_WINDOW_ID,
      title: 'Agent 设置',
      width: AGENT_SETTINGS_SIZE.width,
      height: AGENT_SETTINGS_SIZE.height,
      body,
      onClose: () => {
        if (closeRef.current) closeRef.current();
      }
    });
    // 修复双滚动条：给宿主窗口内容区打「禁滚动」类，让滚动只发生在 .sea-set-body 一个容器里。
    // （CSS 里另有 .win11-body:has(.sea-set) 兜底，这里显式加类兼容不支持 :has 的内核。）
    let hostBody = null;
    let rafId = 0;
    const markHost = () => {
      hostBody = body.closest ? body.closest('[class*="win11-body"]') : null;
      if (hostBody) hostBody.classList.add('sea-win-body-fit');
    };
    if (typeof window !== 'undefined' && window.requestAnimationFrame) {
      rafId = window.requestAnimationFrame(markHost);
    } else {
      markHost();
    }
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (hostBody) hostBody.classList.remove('sea-win-body-fit');
      bridge.unmount(AGENT_SETTINGS_WINDOW_ID);
    };
  }, []);

  const panel = (
    <div
      className="sea-set"
      data-testid="sea-settings"
      data-sky-scrollbar-wrap="1"
      data-sea-scrollroot="1"
    >
      {/* 顶部分段导航：单一横向 tab 条，替掉旧版左栏，内容区因此获得完整宽度 */}
      <div className="sea-set-head">
        <div className="sea-set-tabs" role="tablist" aria-label="Agent 设置分组">
          {SETTINGS_TABS.map(t => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`sea-set-tab${tab === t.id ? ' is-active' : ''}`}
              onClick={() => setTab(t.id)}
              data-testid={`sea-set-tab-${t.id}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="sea-set-body">
        {tab === 'general' ? (
          <section className="sea-set-section">
            <div className="sea-set-section-head">
              <h3 className="sea-set-section-title">默认启动页</h3>
              <p className="sea-set-section-desc">
                决定每次打开 Agent 时先看到什么。历史会话为空时，无论选哪项都会打开首页。
              </p>
            </div>
            <div
              className={`sea-set-choices${focusGroup === 'startPage' ? ' is-focus' : ''}`}
              data-testid="sea-startpage-group"
            >
              {START_PAGE_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  className={`sea-set-choice${startPage === opt.value ? ' is-active' : ''}`}
                  aria-pressed={startPage === opt.value}
                  onClick={() => set({ startPage: opt.value })}
                  data-testid={`sea-startpage-${opt.value}`}
                >
                  <span className="sea-set-choice-radio" aria-hidden="true" />
                  <span className="sea-set-choice-text">
                    <span className="sea-set-choice-label">
                      {opt.label}
                      {opt.value === 'last' ? <span className="sea-set-tag">默认</span> : null}
                    </span>
                    <span className="sea-set-choice-desc">{opt.desc}</span>
                  </span>
                  <span className="sea-set-choice-check" aria-hidden="true">
                    <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.9" viewBox="0 0 12 12">
                      <path d="M2.5 6.4 4.9 8.8 9.5 3.6" />
                    </svg>
                  </span>
                </button>
              ))}
            </div>
            <p className="sea-set-hint">
              当前选择：{START_PAGE_OPTIONS.filter(o => o.value === startPage).map(o => o.label)[0] || '上次会话'}。
              设置即时生效，下次打开 Agent 时按此执行。
            </p>
          </section>
        ) : tab === 'model' ? (
          <section className="sea-set-section">
            <div className="sea-set-section-head">
              <h3 className="sea-set-section-title">模型服务</h3>
              <p className="sea-set-section-desc">
                Key 仅保存在本地浏览器 localStorage，只用于直连服务商 API，不上传任何第三方服务器。
              </p>
            </div>
            <div className="sea-set-card">
              <label className="sea-field">
                <span>服务商</span>
                <select
                  value={agent.provider}
                  onChange={e => {
                    const p = PROVIDERS.find(x => x.id === e.target.value);
                    set({ provider: p.id, baseUrl: p.defaultBaseUrl, modelName: (p.models && p.models[0]) || '' });
                  }}
                >
                  {PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label className="sea-field">
                <span>API 地址</span>
                <input
                  type="text"
                  value={agent.baseUrl}
                  onChange={e => set({ baseUrl: e.target.value })}
                  placeholder={currentProvider.defaultBaseUrl || 'https://…'}
                />
              </label>
              <label className="sea-field">
                <span>模型名称</span>
                <input
                  type="text"
                  value={agent.modelName}
                  onChange={e => set({ modelName: e.target.value })}
                  placeholder="deepseek-chat"
                />
              </label>
              <label className="sea-field">
                <span>API Key</span>
                <input
                  type="password"
                  value={agent.apiKey}
                  onChange={e => set({ apiKey: e.target.value })}
                  placeholder="sk-…"
                />
              </label>
            </div>
            <label className="sea-set-switch">
              <span className="sea-set-switch-text">
                <span className="sea-set-switch-label">当前模型支持原生深度思考</span>
                <span className="sea-set-switch-desc">开启后深度思考直接展示模型自带思考链，否则走伪深度思考（先分析再回答）。</span>
              </span>
              <input
                type="checkbox"
                checked={!!agent.deepThinkSupported}
                onChange={e => set({ deepThinkSupported: e.target.checked })}
              />
              <span className="sea-set-switch-track" aria-hidden="true"><i /></span>
            </label>
          </section>
        ) : tab === 'behavior' ? (
          <section className="sea-set-section">
            <div className="sea-set-section-head">
              <h3 className="sea-set-section-title">命名语言</h3>
              <p className="sea-set-section-desc">
                控制 Agent 创建的自定义积木、变量、列表、广播等名称使用的语言。
              </p>
            </div>
            <div className="sea-naming-group">
              {NAMING_LANGUAGE_OPTIONS.map(opt => (
                <label key={opt.value} className={`sea-naming-option${naming === opt.value ? ' sea-naming-active' : ''}`}>
                  <input
                    type="radio"
                    name="namingLanguage"
                    checked={naming === opt.value}
                    onChange={() => set({ namingLanguage: opt.value })}
                  />
                  <span className="sea-naming-label">{opt.label}</span>
                  <span className="sea-naming-desc">{opt.desc}</span>
                </label>
              ))}
            </div>
            <p className="sea-set-hint">
              此设置会写入系统提示词并立即生效；如在当前对话里直接指定了命名方式，以最新指令为准。
            </p>
          </section>
        ) : (
          <section className="sea-set-section">
            <div className="sea-set-section-head">
              <h3 className="sea-set-section-title">阅读排版</h3>
              <p className="sea-set-section-desc">
                调整对话正文字号与行间距，拖动即实时预览；设置保存在本地浏览器，刷新后保持。
              </p>
            </div>
            <div className="sea-set-card">
              <div className="sea-typo-field">
                <div className="sea-typo-label">
                  <span>正文字号</span>
                  <span className="sea-typo-value">{typoValue.fontSize} px</span>
                </div>
                <input
                  type="range"
                  className="sea-typo-range"
                  min={TYPO_LIMITS.fontSize.min}
                  max={TYPO_LIMITS.fontSize.max}
                  step={TYPO_LIMITS.fontSize.step}
                  value={typoValue.fontSize}
                  onChange={e => setTypo({ fontSize: Number(e.target.value) })}
                />
                <div className="sea-typo-scale"><span>13</span><span>15</span><span>18</span></div>
              </div>
              <div className="sea-typo-field">
                <div className="sea-typo-label">
                  <span>行间距</span>
                  <span className="sea-typo-value">{typoValue.lineHeight.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  className="sea-typo-range"
                  min={TYPO_LIMITS.lineHeight.min}
                  max={TYPO_LIMITS.lineHeight.max}
                  step={TYPO_LIMITS.lineHeight.step}
                  value={typoValue.lineHeight}
                  onChange={e => setTypo({ lineHeight: Number(e.target.value) })}
                />
                <div className="sea-typo-scale"><span>1.35</span><span>1.55</span><span>1.90</span></div>
              </div>
              <div
                className="sea-typo-preview"
                style={{ fontSize: `${typoValue.fontSize}px`, lineHeight: typoValue.lineHeight }}
              >
                预览：这是 AI 回答正文的显示效果，字号与行距会同步应用到对话内容区，可拖动滑杆实时对比。
              </div>
              <div className="sea-typo-actions">
                <button type="button" className="sea-typo-reset" onClick={resetTypo}>
                  恢复默认（{DEFAULT_TYPO.fontSize}px / {DEFAULT_TYPO.lineHeight}）
                </button>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );

  // 统一窗口可用时面板被宿主搬进窗口内容区；宿主缺失的极端场景下只渲染面板本身，
  // 绝不重建自绘窗口壳（避免两套窗口并存）。
  const portalTarget = bodyRef.current || (typeof document !== 'undefined' ? document.body : null);
  if (!portalTarget) return null;
  return createPortal(panel, portalTarget);
}

// 兼容旧导出名（无引用方时保留语义）
export { AgentSettingsWindow as SettingsPanel };