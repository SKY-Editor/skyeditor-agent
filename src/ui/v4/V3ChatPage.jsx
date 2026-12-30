/**
 * SKY Agent v4 UI — v3 对话页（直接消费 window.__SKY_AGENT_V3__.stack）
 * 事件流：text → 流式文本；tool-start / tool-result → 工具卡片；ui → 生成式 UI 卡片；
 * usage → Token 用量；error / notice → 错误与循环上限提示。
 * 工作区抽屉复用 RightPanel 的 WorkspaceView（file.listTree / file.read / file.reveal + 引用到对话）。
 * 会话恢复、多窗口锁（E_WINDOW_BUSY）、聊天锁释放等 R5 逻辑与旧版一致。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import UIComponentCard from './UiCard.jsx';
import { WorkspaceView } from './RightPanel.jsx';
import { Icon } from './primitives.jsx';
import { sessionToChatView } from '../../v3/storage/sessionStore.js';

const normalizeError = (error, fallbackCode) => {
    if (!error) return { code: fallbackCode, message: '未知错误' };
    if (typeof error === 'string') return { code: fallbackCode, message: error };
    return { code: error.code || fallbackCode, message: error.message || String(error) };
};

const summarize = value => {
    try {
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        return text.length > 320 ? `${text.slice(0, 320)}…` : text;
    } catch (error) {
        return String(value);
    }
};

const newId = prefix => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

export default function V3ChatPage({ onBack, onOpenSettings }) {
    const [stack, setStack] = useState(null);
    const [messages, setMessages] = useState([]);
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState('');
    const [usage, setUsage] = useState(null);
    const [wsOpen, setWsOpen] = useState(false);
    const [referenced, setReferenced] = useState([]);
    const [ready, setReady] = useState(false);
    const [peerBusy, setPeerBusy] = useState(false);
    const [peerCount, setPeerCount] = useState(0);
    const [remoteRevision, setRemoteRevision] = useState(null);
    const abortRef = useRef(null);
    const busyRef = useRef(false);
    const listRef = useRef(null);
    const sessionIdRef = useRef(`v3-chat-${Date.now()}`);

    useEffect(() => {
        let alive = true;
        let timer = 0;
        const pick = () => {
            const candidate = typeof window !== 'undefined' && window.__SKY_AGENT_V3__
                ? window.__SKY_AGENT_V3__.stack
                : null;
            if (candidate && alive) {
                setStack(candidate);
                window.clearInterval(timer);
                return true;
            }
            return false;
        };
        if (!pick()) timer = window.setInterval(pick, 300);
        return () => {
            alive = false;
            window.clearInterval(timer);
            if (abortRef.current) abortRef.current.abort();
        };
    }, []);

    useEffect(() => {
        const el = listRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [messages]);

    // 进入页面时恢复最近一次持久化会话（消息 / 工具卡 / UI 卡 / 用量）
    useEffect(() => {
        if (!stack) return undefined;
        let cancelled = false;
        const restore = async () => {
            try {
                if (stack.persistence && typeof stack.persistence.latest === 'function') {
                    const session = await stack.persistence.latest();
                    if (!cancelled && session && Array.isArray(session.messages) && session.messages.length > 0) {
                        sessionIdRef.current = session.id;
                        setMessages(current => (current.length > 0 ? current : sessionToChatView(session)));
                        if (session.usage) setUsage(session.usage);
                    }
                }
            } catch (err) {
                console.warn('[sky-agent-v3] 会话恢复失败:', err);
            } finally {
                if (!cancelled) setReady(true);
            }
        };
        restore();
        return () => { cancelled = true; };
    }, [stack]);

    // 订阅多窗口通道事件（在线窗口数 / 聊天锁 / 远程 revision）
    useEffect(() => {
        const channel = stack && stack.channel;
        if (!channel) return undefined;
        const refreshPeers = () => {
            try { setPeerCount(channel.getPeers().length); } catch (err) { /* ignore */ }
        };
        const syncBusy = () => {
            try { setPeerBusy(Boolean(channel.isChatLockedByOther(sessionIdRef.current))); } catch (err) { setPeerBusy(false); }
        };
        const offs = [
            channel.on('peers', refreshPeers),
            channel.on('peer-joined', refreshPeers),
            channel.on('peer-left', refreshPeers),
            channel.on('chat-lock', info => {
                if (info && info.owner !== channel.windowId) syncBusy();
            }),
            channel.on('chat-release', () => syncBusy()),
            channel.on('revision', info => {
                if (info && Number.isFinite(info.revision)) setRemoteRevision(info.revision);
            })
        ];
        refreshPeers();
        syncBusy();
        return () => {
            offs.forEach(off => { if (typeof off === 'function') off(); });
        };
    }, [stack]);

    const startNewSession = useCallback(() => {
        if (busyRef.current) return;
        sessionIdRef.current = `v3-chat-${Date.now()}`;
        setMessages([]);
        setUsage(null);
        setError(null);
        setNotice('');
        setRemoteRevision(null);
        if (stack && stack.channel && typeof stack.channel.isChatLockedByOther === 'function') {
            setPeerBusy(Boolean(stack.channel.isChatLockedByOther(sessionIdRef.current)));
        }
    }, [stack]);

    const updateAssistant = useCallback(updater => {
        setMessages(current => current.map(message =>
            (message.role === 'assistant' && message.pending ? updater(message) : message)
        ));
    }, []);

    const toggleReference = useCallback(file => {
        if (!file || !file.path) return;
        setReferenced(current => {
            if (current.some(item => item.path === file.path)) {
                return current.filter(item => item.path !== file.path);
            }
            return [...current, { path: file.path, name: file.name || file.path }];
        });
    }, []);

    const sendText = useCallback(async rawText => {
        const text = String(rawText || '').trim();
        if (!text || busyRef.current || !stack || !ready) return;
        const channel = stack.channel;
        if (channel && typeof channel.acquireChatLock === 'function') {
            const acquired = channel.acquireChatLock(sessionIdRef.current);
            if (!acquired) {
                setError({ code: 'E_WINDOW_BUSY', message: '正在另一窗口回复此会话，请等待对方完成后再发送。' });
                setPeerBusy(true);
                return;
            }
        }
        const refs = referenced.slice();
        const finalText = refs.length > 0
            ? `${text}\n\n【引用工作区文件】\n${refs.map(item => `- ${item.name}（${item.path}）`).join('\n')}`
            : text;
        const selection = refs.length > 0 ? { type: 'workspace-files', files: refs } : undefined;

        setInput('');
        setError(null);
        setNotice('');
        setBusy(true);
        busyRef.current = true;
        const userMessage = { id: newId('u'), role: 'user', content: text };
        const assistantMessage = { id: newId('a'), role: 'assistant', content: '', pending: true };
        setMessages(current => [...current, userMessage, assistantMessage]);
        if (refs.length > 0) setReferenced([]);

        const controller = new AbortController();
        abortRef.current = controller;
        try {
            for await (const chunk of stack.runtime.chat({
                sessionId: sessionIdRef.current,
                text: finalText,
                ...(selection ? { selection } : {}),
                signal: controller.signal
            })) {
                if (chunk.type === 'text' && chunk.delta) {
                    updateAssistant(message => ({ ...message, content: message.content + chunk.delta }));
                } else if (chunk.type === 'tool-start') {
                    setMessages(current => [...current, {
                        id: newId('t'),
                        role: 'tool',
                        toolCallId: chunk.toolCall && chunk.toolCall.id,
                        name: chunk.capability || (chunk.toolCall && chunk.toolCall.name),
                        args: chunk.toolCall ? chunk.toolCall.arguments : '',
                        status: 'running'
                    }]);
                } else if (chunk.type === 'tool-result') {
                    const targetId = chunk.toolCall && chunk.toolCall.id;
                    const targetCapability = chunk.toolCall && chunk.toolCall.capability;
                    setMessages(current => current.map(message => {
                        if (message.role !== 'tool') return message;
                        const matched = targetId
                            ? message.toolCallId === targetId
                            : (message.status === 'running' && message.name === targetCapability);
                        if (!matched) return message;
                        return {
                            ...message,
                            status: chunk.toolCall && chunk.toolCall.ok ? 'done' : 'error',
                            result: summarize(chunk.result),
                            code: chunk.toolCall && chunk.toolCall.error ? chunk.toolCall.error.code : ''
                        };
                    }));
                } else if (chunk.type === 'ui' && chunk.ui) {
                    setMessages(current => [...current, {
                        id: newId('ui'),
                        role: 'ui',
                        component: chunk.ui,
                        result: null,
                        busyActionId: null,
                        pendingConfirm: null
                    }]);
                } else if (chunk.type === 'usage') {
                    setUsage(stack.meter ? stack.meter.getSessionUsage() : null);
                } else if (chunk.type === 'error') {
                    setError(normalizeError(chunk.error, 'MODEL_REQUEST_FAILED'));
                } else if (chunk.type === 'notice') {
                    setNotice(chunk.message || chunk.code || '');
                }
            }
        } catch (err) {
            if (!controller.signal.aborted) {
                setError(normalizeError(err, 'MODEL_STREAM_FAILED'));
            }
        } finally {
            busyRef.current = false;
            setBusy(false);
            abortRef.current = null;
            updateAssistant(message => ({ ...message, pending: false }));
            if (stack.meter) setUsage(stack.meter.getSessionUsage());
            if (channel && typeof channel.releaseChatLock === 'function') {
                try { channel.releaseChatLock(sessionIdRef.current); } catch (err) { /* TTL 自动过期 */ }
            }
        }
    }, [stack, referenced, updateAssistant, ready]);

    const send = () => sendText(input);

    const dispatchUIAction = useCallback(async (messageId, component, actionId, values, options = {}) => {
        if (!stack || !component) return;
        setMessages(current => current.map(message => (
            message.id === messageId ? { ...message, busyActionId: actionId, pendingConfirm: null } : message
        )));
        let result;
        try {
            result = await stack.runtime.dispatchUIEvent({
                component,
                componentId: component.id,
                actionId,
                values,
                sessionId: sessionIdRef.current,
                baseRev: stack.kernel.getRevision(),
                ...(options.confirm ? { confirm: async () => true } : {})
            });
        } catch (err) {
            result = { ok: false, error: normalizeError(err, 'INTERNAL') };
        }
        if (result && result.ok && result.kind === 'prompt' && typeof result.prompt === 'string') {
            setMessages(current => current.map(message => (
                message.id === messageId ? { ...message, busyActionId: null, result } : message
            )));
            sendText(result.prompt);
            return;
        }
        const needConfirm = !!(result && !result.ok && result.error && result.error.code === 'E_CONFIRM_REQUIRED');
        setMessages(current => current.map(message => (
            message.id === messageId
                ? {
                    ...message,
                    busyActionId: null,
                    result,
                    pendingConfirm: needConfirm ? { actionId, values } : null
                }
                : message
        )));
    }, [stack, sendText]);

    const stop = () => {
        if (abortRef.current) abortRef.current.abort();
        busyRef.current = false;
        setBusy(false);
    };

    const onKeyDown = event => {
        if (event.key === 'Enter' && !event.shiftKey) {
            const composing = event.nativeEvent && event.nativeEvent.isComposing;
            if (composing || event.keyCode === 229) return;
            event.preventDefault();
            send();
        }
    };

    const disabled = !stack || busy || peerBusy || !ready;
    const placeholder = !stack
        ? 'Agent 内核尚未就绪…'
        : (!ready
            ? '正在恢复会话…'
            : (peerBusy ? '另一窗口正在回复此会话…' : '输入指令，Enter 发送，Shift+Enter 换行'));

    return (
        <div className="sag-v3chat" data-testid="sag-v3-chat">
            <div className="sag-v3chat-bar">
                <button type="button" className="sag-btn sag-btn--sm" onClick={onBack}>
                    <Icon name="chevronLeft" size={13} />返回
                </button>
                <span className="sag-v3chat-bar-title">对话 <span className="sag-tag">v3 内核</span></span>
                <button
                    type="button"
                    className="sag-btn sag-btn--sm"
                    onClick={startNewSession}
                    disabled={!stack || busy}
                    title="新建会话（历史会话仍保留在本地存储里）"
                >
                    <Icon name="plus" size={13} />新对话
                </button>
                <button
                    type="button"
                    className={`sag-btn sag-btn--sm${wsOpen ? ' is-on' : ''}`}
                    aria-pressed={wsOpen}
                    onClick={() => setWsOpen(open => !open)}
                    data-testid="sag-v3-workspace-toggle"
                >
                    <Icon name="folder" size={13} />工作区
                </button>
                {onOpenSettings ? (
                    <button type="button" className="sag-btn sag-btn--sm" onClick={onOpenSettings}>
                        <Icon name="model" size={13} />模型接入
                    </button>
                ) : null}
            </div>

            <div className="sag-v3chat-main">
                {wsOpen && stack ? (
                    <aside className="sag-right" data-testid="sag-v3-workspace">
                        <div className="sag-right-head">
                            <span className="sag-right-tab is-active">工作区</span>
                            <span className="sag-right-spacer" />
                            <button
                                type="button"
                                className="sag-iconbtn"
                                onClick={() => setWsOpen(false)}
                                title="收起工作区"
                                aria-label="收起工作区"
                            >
                                <Icon name="close" size={15} />
                            </button>
                        </div>
                        <WorkspaceView stack={stack} referenced={referenced} onToggleReference={toggleReference} />
                    </aside>
                ) : null}

                <div className="sag-v3chat-col">
                    <div className="sag-v3chat-scroll" ref={listRef}>
                        <div className="sag-v3chat-inner">
                            {messages.length === 0 ? (
                                <div className="sag-v3chat-empty">
                                    <strong>Agent v3 对话</strong>
                                    <span>走真实上下文、模型与工具循环。先确认「模型接入」已配置默认模型。</span>
                                </div>
                            ) : null}
                            {messages.map(message => {
                                if (message.role === 'ui') {
                                    const pending = message.pendingConfirm;
                                    return (
                                        <UIComponentCard
                                            key={message.id}
                                            component={message.component}
                                            onAction={(actionId, values) => dispatchUIAction(message.id, message.component, actionId, values)}
                                            onPrompt={prompt => sendText(prompt)}
                                            busyActionId={message.busyActionId}
                                            result={message.result}
                                            onConfirmPending={() => {
                                                if (pending) {
                                                    dispatchUIAction(message.id, message.component, pending.actionId, pending.values, { confirm: true });
                                                }
                                            }}
                                            onCancelPending={() => setMessages(current => current.map(item => (
                                                item.id === message.id ? { ...item, pendingConfirm: null, result: null } : item
                                            )))}
                                        />
                                    );
                                }
                                if (message.role === 'tool') {
                                    return (
                                        <div key={message.id} className={`sag-v3tool is-${message.status}`}>
                                            <div className="sag-v3tool-head">
                                                <span className="sag-v3tool-name">{message.name}</span>
                                                <span className="sag-v3tool-state">
                                                    {message.status === 'running' ? '执行中…' : (message.status === 'done' ? '完成' : `失败${message.code ? ` · ${message.code}` : ''}`)}
                                                </span>
                                            </div>
                                            {message.args ? <pre className="sag-v3tool-pre">{message.args}</pre> : null}
                                            {message.result ? <pre className="sag-v3tool-pre">{message.result}</pre> : null}
                                        </div>
                                    );
                                }
                                return (
                                    <div key={message.id} className={`sag-v3msg is-${message.role}`}>
                                        <div className="sag-v3msg-role">{message.role === 'user' ? '你' : 'Agent'}</div>
                                        <div className="sag-v3msg-body">
                                            {message.content || (message.pending ? '思考中…' : '')}
                                        </div>
                                    </div>
                                );
                            })}
                            {error ? (
                                <div className="sag-v3-error" role="alert">
                                    <strong>{error.code}</strong>
                                    <span>{error.message}</span>
                                    {error.code === 'E_MODEL_NOT_CONFIGURED' && onOpenSettings ? (
                                        <button type="button" className="sag-btn sag-btn--primary sag-btn--sm" onClick={onOpenSettings}>
                                            去配置模型
                                        </button>
                                    ) : null}
                                </div>
                            ) : null}
                            {notice ? <div className="sag-v3-notice">{notice}</div> : null}
                            {peerBusy ? (
                                <div className="sag-v3-notice" role="status">
                                    正在另一窗口回复此会话，本窗口暂时只读；完成后可继续发送。
                                </div>
                            ) : null}
                            {remoteRevision !== null ? (
                                <div className="sag-v3-notice" role="status">
                                    另一窗口已更新项目（revision {remoteRevision}）；继续写入前请让 Agent 重新读取目标内容。
                                </div>
                            ) : null}
                        </div>
                    </div>

                    <div className="sag-v3-foot">
                        <span className="sag-muted">
                            {usage ? `本会话 ${usage.totalTokens.toLocaleString()} tokens · ${usage.requests} 次` : '尚未产生用量'}
                            {' · '}会话 {sessionIdRef.current.slice(-6)}
                            {peerCount > 0 ? ` · 多窗口 ${peerCount + 1}` : ''}
                        </span>
                    </div>

                    {referenced.length > 0 ? (
                        <div className="sag-v3-refs">
                            <span>已引用 {referenced.length} 个工作区文件：</span>
                            {referenced.map(item => (
                                <span key={item.path} className="sag-ref-chip" title={item.path}>
                                    {item.name}
                                    <button
                                        type="button"
                                        aria-label={`移除 ${item.name}`}
                                        onClick={() => toggleReference(item)}
                                    >
                                        <Icon name="close" size={10} />
                                    </button>
                                </span>
                            ))}
                        </div>
                    ) : null}

                    <div className="sag-v3-composer">
                        <div className="sag-v3-composer-box">
                            <textarea
                                className="sag-v3-composer-input"
                                value={input}
                                onChange={event => setInput(event.target.value)}
                                onKeyDown={onKeyDown}
                                placeholder={placeholder}
                                rows={2}
                                disabled={disabled}
                            />
                            {busy ? (
                                <button type="button" className="sag-round-btn sag-round-btn--stop" onClick={stop} title="停止" aria-label="停止">
                                    <Icon name="stop" size={16} />
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    className="sag-round-btn sag-round-btn--send"
                                    onClick={send}
                                    disabled={!stack || !ready || peerBusy || input.trim() === ''}
                                    title="发送"
                                    aria-label="发送"
                                >
                                    <Icon name="send" size={16} />
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}