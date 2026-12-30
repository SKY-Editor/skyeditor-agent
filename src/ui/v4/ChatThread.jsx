/**
 * SKY Agent v4 UI — 对话消息流（v3 会话渲染）
 * 消息类型：user（气泡 + 附件）/ assistant（已思考折叠 + Markdown 流 + 回答操作）/
 *           tool（可展开工具卡：状态、耗时、参数、结果）/ ui（生成式 UI 卡）。
 * 样式复用 theme.css 既有的 .sag-msg / .sag-think / .sag-tool / .sag-answer。
 */
import React, { memo, useEffect, useState } from 'react';
import UIComponentCard from './UiCard.jsx';
import SkyCard from './SkyCard.jsx';
import AskCard from './AskCard.jsx';
import { extractSkyCardSegments, clipSkyCardSegments } from '../../v3/ui/skyCardSyntax.js';
import { Icon, StreamMarkdown, AnswerActions, CopyButton, formatMsgTime } from './primitives.jsx';
import { toolLabel } from './agentActivity.js';
import { assignThinkModes, formatDeepThinkTitle } from './thinkingView.js';

export { toolLabel };

function prettyJson(value) {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value === 'string') {
        try {
            return JSON.stringify(JSON.parse(value), null, 2);
        } catch (e) {
            return value;
        }
    }
    try {
        return JSON.stringify(value, null, 2);
    } catch (e) {
        return String(value);
    }
}

function parseArgs(args) {
    if (!args) return null;
    if (typeof args === 'object') return args;
    try {
        const parsed = JSON.parse(args);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (e) {
        return null;
    }
}

export function toolSummary(message) {
    const args = parseArgs(message && message.args);
    if (args) {
        const hint = args.path || args.query || args.target || args.id || args.name || args.capability || args.type;
        if (typeof hint === 'string' && hint) return hint;
    }
    const raw = typeof (message && message.args) === 'string' ? message.args : '';
    return raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
}

function formatDuration(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.max(1, Math.round(ms))} 毫秒`;
    return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} 秒`;
}

/**
 * R40/R41：顶部唯一的「深度思考」折叠（每条 AI 回复只出现一次，带唯一计时）。
 *   - 用户发送后立即显示等待态（active=true 且思考文本尚未到达），标题计时 + 转圈 + 分割线；
 *   - 思考进行中：「深度思考 已思考 12秒」+ 分割线，默认展开实时计时；
 *   - 完成后折叠为「已完成 用时 12秒」+ 分割线，点击标题行展开/收起；
 *   - 等待态正文显示轻量占位「正在思考…」，不出现空白思考框；无等待且无内容时完全不渲染。
 */
export function ThinkingFold({ text, done, thinkMs, startedAt, active = false }) {
    const [userOpen, setUserOpen] = useState(null);
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (done) return undefined;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 250);
        return () => clearInterval(timer);
    }, [done]);
    const hasText = typeof text === 'string' && text.trim() !== '';
    const waiting = !hasText && !!active && !done;
    if (!hasText && !waiting) return null;
    const open = userOpen != null ? userOpen : !done;
    const title = formatDeepThinkTitle({done, thinkMs, startedAt, now});
    return (
        <div
            className={`sag-think${done ? ' is-done' : ' is-running'}`}
            data-testid="sag-think"
            data-running={done ? 'false' : 'true'}
            data-waiting={waiting ? 'true' : 'false'}
        >
            <button
                type="button"
                className="sag-think-head"
                aria-expanded={open}
                onClick={() => setUserOpen(!open)}
            >
                {!done ? (
                    <span className="sag-think-ico" aria-hidden="true">
                        <span className="sag-spin" data-testid="sag-think-spin" />
                    </span>
                ) : null}
                <span className="sag-think-title" data-testid="sag-think-title">{title}</span>
                <span className="sag-think-chevron"><Icon name="chevronDown" size={13} /></span>
            </button>
            {open ? (
                <div className="sag-think-body">
                    {hasText ? (
                        <div className="sag-think-text">{text}</div>
                    ) : (
                        <div className="sag-think-waiting" data-testid="sag-think-waiting">正在思考…</div>
                    )}
                </div>
            ) : null}
        </div>
    );
}

/**
 * R40/R42：正文中的「思考」片段——统一只显示「思考」、不带时间；
 * 与工具调用行同等待遇：加载时左侧转圈、完成后左侧勾选、右侧展开箭头，
 * 完成后默认折叠，点击展开/收起；无内容时不渲染。
 */
export function InlineThought({ text, done }) {
    const [userOpen, setUserOpen] = useState(null);
    const hasText = typeof text === 'string' && text.trim() !== '';
    if (!hasText) return null;
    const open = userOpen != null ? userOpen : !done;
    return (
        <div
            className={`sag-thought${done ? ' is-done' : ' is-running'}`}
            data-testid="sag-thought"
            data-running={done ? 'false' : 'true'}
            data-state={done ? 'done' : 'running'}
        >
            <button
                type="button"
                className="sag-thought-head"
                aria-expanded={open}
                onClick={() => setUserOpen(!open)}
                data-testid="sag-thought-toggle"
            >
                <span className="sag-thought-state" data-testid="sag-thought-state" aria-hidden="true">
                    {!done ? (
                        <span className="sag-spin" data-testid="sag-thought-spin" />
                    ) : (
                        <span className="sag-thought-check" data-testid="sag-thought-check">
                            <Icon name="check" size={13} />
                        </span>
                    )}
                </span>
                <span className="sag-thought-title" data-testid="sag-thought-title">思考</span>
                <span className="sag-thought-state-text" data-testid="sag-thought-state-text">
                    {done ? '完成' : '思考中…'}
                </span>
                <span className="sag-thought-chevron" data-testid="sag-thought-chevron">
                    <Icon name="chevronRight" size={12} />
                </span>
            </button>
            {open ? (
                <div className="sag-thought-body">
                    <div className="sag-think-text">{text}</div>
                </div>
            ) : null}
        </div>
    );
}

/** 工具调用卡：默认折叠成一行，点击展开参数与结果 */
export function ToolCard({ message }) {
    const [open, setOpen] = useState(false);
    const status = message.status || 'done';
    const isError = status === 'error';
    const title = toolLabel(message.name);
    const summary = toolSummary(message);
    const duration = formatDuration(message.durationMs);
    const stateText = status === 'running' ? '执行中…' : (isError ? '失败' : (duration ? `完成 · ${duration}` : '完成'));
    const argsText = prettyJson(message.args);
    const resultText = message.rawResult !== undefined ? prettyJson(message.rawResult) : prettyJson(message.resultText);
    return (
        <div className={`sag-tool${isError ? ' is-error' : ''}${status === 'running' ? ' is-running' : ''}`} data-testid="sag-tool" data-status={status}>
            <button
                type="button"
                className="sag-tool-toggle"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                data-testid="sag-tool-toggle"
            >
                <span className="sag-tool-state">
                    {status === 'running' ? <span className="sag-spin" /> : <Icon name={isError ? 'error' : 'check'} size={13} />}
                </span>
                <span className="sag-tool-label">{title}</span>
                {summary ? <span className="sag-tool-summary">{summary}</span> : null}
                <span className="sag-tool-state-text">{stateText}</span>
                <span className="sag-tool-chevron"><Icon name="chevronRight" size={12} /></span>
            </button>
            {open && (
                <div className="sag-tool-body">
                    <div className="sag-tool-detail">
                        <span className="sag-tool-detail-key">工具</span>
                        <code className="sag-tool-detail-val">{message.name}</code>
                    </div>
                    {message.code ? (
                        <div className="sag-tool-detail">
                            <span className="sag-tool-detail-key">错误码</span>
                            <code className="sag-tool-detail-val">{message.code}{message.errorMessage ? ` · ${message.errorMessage}` : ''}</code>
                        </div>
                    ) : null}
                    {argsText ? (
                        <div className="sag-tool-section">
                            <span className="sag-tool-section-title">参数</span>
                            <pre className="sag-tool-pre">{argsText}</pre>
                        </div>
                    ) : null}
                    {resultText ? (
                        <div className="sag-tool-section">
                            <span className="sag-tool-section-title">结果</span>
                            <pre className="sag-tool-pre">{resultText}</pre>
                        </div>
                    ) : null}
                </div>
            )}
        </div>
    );
}

function UserMessage({ message, onOpenAttachment, onEditMessage, busy }) {
    const atts = Array.isArray(message.attachments) ? message.attachments.filter(a => a && a.name) : [];
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(message.content || '');
    useEffect(() => {
        if (!editing) setDraft(message.content || '');
    }, [message.content, editing]);
    const timeText = formatMsgTime(message.createdAt);
    const canEdit = typeof onEditMessage === 'function' && !!message.content;
    const submitEdit = async () => {
        const next = draft.trim();
        if (!next || busy || !canEdit) return;
        const ok = await onEditMessage(message.id, next);
        if (ok !== false) setEditing(false);
    };
    return (
        <div className="sag-msg sag-msg--user" data-testid="sag-msg-user">
            {atts.length > 0 && (
                <div className="sag-user-atts" data-count={atts.length}>
                    {atts.map((a, i) => (
                        <div
                            key={a.id || `${a.name}-${i}`}
                            className="sag-user-att"
                            title={`${a.name}（在右侧附件面板中查看）`}
                            role="button"
                            tabIndex={0}
                            onClick={() => { if (onOpenAttachment) onOpenAttachment(a); }}
                            onKeyDown={ev => {
                                if (!onOpenAttachment) return;
                                if (ev.key === 'Enter' || ev.key === ' ') {
                                    ev.preventDefault();
                                    onOpenAttachment(a);
                                }
                            }}
                        >
                            {a.preview
                                ? <img src={a.preview} alt={a.name} />
                                : <span className="sag-att-chip-ico"><Icon name="file" size={14} /></span>}
                            <span className="sag-user-att-name">{a.name}</span>
                            <span className="sag-user-att-size">{a.sizeText || ''}</span>
                        </div>
                    ))}
                </div>
            )}
            {editing ? (
                <div className="sag-user-edit" data-testid="sag-user-editor">
                    <textarea
                        className="sag-user-edit-input"
                        data-testid="sag-user-edit-input"
                        value={draft}
                        rows={Math.min(8, Math.max(2, String(draft).split('\n').length))}
                        autoFocus
                        disabled={!!busy}
                        onChange={e => setDraft(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditing(false);
                                setDraft(message.content || '');
                            } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                submitEdit();
                            }
                        }}
                    />
                    <div className="sag-user-edit-bar">
                        <button
                            type="button"
                            className="sag-btn sag-btn--ghost sag-btn--sm"
                            data-testid="sag-user-edit-cancel"
                            onClick={() => { setEditing(false); setDraft(message.content || ''); }}
                        >
                            取消
                        </button>
                        <button
                            type="button"
                            className="sag-btn sag-btn--primary sag-btn--sm"
                            data-testid="sag-user-edit-save"
                            disabled={!!busy || !draft.trim()}
                            onClick={submitEdit}
                        >
                            保存并重新发送
                        </button>
                    </div>
                </div>
            ) : (
                <>
                    {message.content ? <div className="sag-user-bubble">{message.content}</div> : null}
                    <div className="sag-user-meta" data-testid="sag-user-actions">
                        {timeText ? <span className="sag-msg-time" data-testid="sag-user-time">{timeText}</span> : null}
                        {message.content ? <CopyButton text={message.content} /> : null}
                        {canEdit ? (
                            <button
                                type="button"
                                className="sag-act-btn"
                                data-testid="sag-user-edit"
                                title={busy ? '当前正在回复，暂时不能修改' : '修改'}
                                aria-label="修改"
                                disabled={!!busy}
                                onClick={() => setEditing(true)}
                            >
                                <Icon name="edit" size={14} />
                            </button>
                        ) : null}
                    </div>
                </>
            )}
        </div>
    );
}

const AssistantMessage = memo(function AssistantMessage({
    message,
    thinkMode = 'none',
    onEditorAction,
    onOpenSettings,
    resolveEditorAction,
    onForkMessage,
    busy
}) {
    const done = !message.pending;
    const hasContent = typeof message.content === 'string' && message.content.trim() !== '';
    const thinkingActive = !done && !!message.thinkingActive && !message.reasoningDone;
    const parsed = hasContent ? extractSkyCardSegments(message.content) : { segments: [], pendingCard: false };
    // R40：卡片是最终输出——丢弃卡片之后的尾随文本，保留卡片前简短说明与卡片本身
    const segments = hasContent ? clipSkyCardSegments(parsed.segments) : [];
    const hasCard = segments.some(segment => segment.type === 'card');
    const showPendingCard = parsed.pendingCard && !hasCard;
    const visibleText = segments
        .filter(segment => segment.type === 'text')
        .map(segment => segment.text)
        .join('')
        .trim();
    return (
        <div className="sag-msg sag-msg--ai" data-testid="sag-msg-ai">
            {thinkMode === 'deep' ? (
                <ThinkingFold
                    text={message.reasoning || ''}
                    done={!thinkingActive}
                    thinkMs={message.thinkMs}
                    startedAt={message.startedAt}
                    active={thinkingActive}
                />
            ) : null}
            {thinkMode === 'inline' ? (
                <InlineThought
                    text={message.reasoning || ''}
                    done={!thinkingActive}
                />
            ) : null}
            {hasContent ? (
                <div className="sag-answer">
                    {segments.map((segment, index) => {
                        if (segment.type === 'card') {
                            return (
                                <SkyCard
                                    key={`skycard-${index}`}
                                    card={segment.card}
                                    error={segment.error}
                                    raw={segment.raw}
                                    onInvoke={onEditorAction}
                                    onOpenSettings={onOpenSettings}
                                    resolveAction={resolveEditorAction}
                                />
                            );
                        }
                        return (
                            <StreamMarkdown
                                key={`md-${index}`}
                                text={segment.text}
                                done={done && !message.stopped}
                            />
                        );
                    })}
                    {showPendingCard ? (
                        <div className="sag-skycard-pending" data-testid="sag-skycard-pending" role="status">
                            正在生成功能卡片…
                        </div>
                    ) : null}
                    {done ? (
                        <AnswerActions
                            text={visibleText}
                            usage={message.usage}
                            provider={message.provider}
                            model={message.model}
                            finishedAt={message.finishedAt}
                            forkDisabled={!!busy}
                            onFork={() => { if (typeof onForkMessage === 'function') onForkMessage(message.id); }}
                        />
                    ) : null}
                </div>
            ) : null}
            {message.stopped ? <div className="sag-msg-stopped">已停止生成</div> : null}
        </div>
    );
});

export default function ChatThread({
    messages,
    onPrompt,
    onUIAction,
    onCancelPending,
    onOpenAttachment,
    onEditorAction,
    onOpenSettings,
    onAskAnswer,
    resolveEditorAction,
    onForkMessage,
    onEditMessage,
    chatBusy
}) {
    const list = Array.isArray(messages) ? messages : [];
    const thinkModes = assignThinkModes(list);
    return (
        <>
            {list.map(message => {
                if (!message) return null;
                if (message.role === 'ui') {
                    const pending = message.pendingConfirm;
                    return (
                        <UIComponentCard
                            key={message.id}
                            component={message.component}
                            onAction={(actionId, values) => {
                                if (onUIAction) onUIAction(message.id, message.component, actionId, values);
                            }}
                            onPrompt={prompt => { if (onPrompt) onPrompt(prompt); }}
                            busyActionId={message.busyActionId}
                            result={message.result}
                            resolveEditorAction={resolveEditorAction}
                            onOpenSettings={onOpenSettings}
                            onInvoke={onEditorAction}
                            onConfirmPending={() => {
                                if (pending && onUIAction) {
                                    onUIAction(message.id, message.component, pending.actionId, pending.values, { confirm: true });
                                }
                            }}
                            onCancelPending={() => { if (onCancelPending) onCancelPending(message.id); }}
                        />
                    );
                }
                if (message.role === 'tool') {
                    if (message.name === 'ui.ask') {
                        return <AskCard key={message.id} message={message} onAnswer={onAskAnswer} />;
                    }
                    return <ToolCard key={message.id} message={message} />;
                }
                if (message.role === 'user') {
                    return (
                        <UserMessage
                            key={message.id}
                            message={message}
                            onOpenAttachment={onOpenAttachment}
                            onEditMessage={onEditMessage}
                            busy={!!chatBusy}
                        />
                    );
                }
                if (message.role === 'assistant') {
                    return (
                        <AssistantMessage
                            key={message.id}
                            message={message}
                            thinkMode={thinkModes.get(message.id) || 'none'}
                            onEditorAction={onEditorAction}
                            onOpenSettings={onOpenSettings}
                            resolveEditorAction={resolveEditorAction}
                            onForkMessage={onForkMessage}
                            busy={!!chatBusy}
                        />
                    );
                }
                return null;
            })}
        </>
    );
}