/**
 * SKY Agent v4 UI — v3 会话控制器（新会话体系，完全替代旧版 ChatSession / localStorage v1 会话）
 * ---------------------------------------------------------------------------
 * 唯一真源：window.__SKY_AGENT_V3__.stack（kernel 会话 + sessionStore 持久化 + runtime 工具循环）。
 * 职责：
 *   - 会话列表：恢复（v2 存储）、新建草稿、切换、重命名、置顶、删除、自动命名、最后会话记忆
 *   - 对话流：user / assistant（Markdown + reasoning 折叠）/ tool（可展开参数与结果）/ ui（生成式 UI 卡）
 *   - 状态：usage / error / notice / 多窗口聊天锁 / 远程 revision
 *   - 模型选择：读取 registry.listModels()，切换默认路由并写回 modelStore
 * 所有会话数据都落到 `sky-agent-sessions-v2`；旧 v1 会话由宿主启动时通过 migrateLegacySessions 迁移为 legacy-* 会话。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { composeUserContent, MAX_FILES } from '../attachments.js';
import { normalizeChatMode } from '../../v3/shared/chatModes.js';
import { sessionToChatView } from '../../v3/storage/sessionStore.js';
import { saveModelConfig } from '../../v3/model/modelStore.js';
import {
    getModelReasoningLevels,
    loadReasoningPrefs,
    selectReasoningLevel
} from './reasoningPrefs.js';
import {
    createPermissionPolicy,
    normalizePermissionMode,
    getPermissionMode,
    DEFAULT_PERMISSION_MODE
} from '../../v3/shared/permissions.js';
import {
    loadAgentProjects,
    saveAgentProjects,
    getAgentProjectById,
    setActiveAgentProject,
    createAgentProject,
    updateAgentProject,
    deleteAgentProject,
    getScratchBindingStatus
} from './agentProjects.js';
import {
    getSessionRun,
    hasSessionRun,
    listRunningSessionIds,
    subscribeSessionRuns,
    startSessionRun,
    updateSessionRun,
    finishSessionRun
} from './sessionRunRegistry.js';
import { loadPluginSettings } from './pluginSettings.js';

export const LAST_SESSION_KEY = 'sky-agent-last-session-v3';
export const SESSION_TITLE_MAX = 10;
export const SESSION_RENAME_MAX = 40;
const MESSAGE_ATT_TEXT_LIMIT = 4000;
const NAMING_SYSTEM_PROMPT = '你是会话命名助手。请根据用户的第一条对话内容，为这段对话生成一个简短的中文标题，要求：概括对话主题、不超过 10 个字符、不加引号标点与任何解释。只输出标题本身。';

let seq = 0;
function uid(prefix) {
    seq += 1;
    return `${prefix || 'm'}-${Date.now().toString(36)}-${seq}`;
}

function readLastSessionId() {
    try {
        return localStorage.getItem(LAST_SESSION_KEY) || '';
    } catch (e) {
        return '';
    }
}
function writeLastSessionId(id) {
    try {
        if (id) localStorage.setItem(LAST_SESSION_KEY, id);
        else localStorage.removeItem(LAST_SESSION_KEY);
    } catch (e) {
        /* 隐私模式忽略 */
    }
}

export function normalizeError(error, fallbackCode) {
    if (!error) return { code: fallbackCode || 'UNKNOWN', message: '未知错误' };
    if (typeof error === 'string') return { code: fallbackCode || 'UNKNOWN', message: error };
    return { code: error.code || fallbackCode || 'UNKNOWN', message: error.message || String(error) };
}

/** R32：首页信息流预览文案：取最近一条用户/助手文本，剥离代码块与 Markdown 标记后截断 */
export function sessionPreviewText(messages) {
    if (!Array.isArray(messages)) return '';
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i];
        if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
        let raw = '';
        if (typeof m.content === 'string') raw = m.content;
        else if (Array.isArray(m.content)) {
            raw = m.content
                .map(part => (part && typeof part.text === 'string' ? part.text : ''))
                .filter(Boolean)
                .join(' ');
        }
        if (!raw.trim()) continue;
        const clean = raw
            .replace(/```[\s\S]*?```/g, ' [代码] ')
            .replace(/[#>*_`~]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (!clean) continue;
        return clean.length > 110 ? `${clean.slice(0, 110)}…` : clean;
    }
    return '';
}

function summarizeResult(value) {
    try {
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        const safe = typeof text === 'string' ? text : String(text);
        return safe.length > 400 ? `${safe.slice(0, 400)}…` : safe;
    } catch (error) {
        return String(value);
    }
}

/** R10：本轮用量规范化（inputTokens 含 cachedTokens，与 DSH 浮层口径一致） */
function normalizeTokenUsage(usage) {
    if (!usage || typeof usage !== 'object') return null;
    const inputTokens = Math.max(0, Number(usage.inputTokens) || 0);
    const outputTokens = Math.max(0, Number(usage.outputTokens) || 0);
    const cachedTokens = Math.max(0, Number(usage.cachedTokens) || 0);
    return { inputTokens, outputTokens, cachedTokens };
}

/** 把 sessionToChatView 的视图项规范成对话组件使用的消息形状 */
function normalizeStoredView(item) {
    if (!item || typeof item !== 'object') return null;
    if (item.role === 'user') {
        return {
            id: item.id,
            role: 'user',
            content: item.content || '',
            ...(Array.isArray(item.attachments) && item.attachments.length > 0 ? {attachments: item.attachments} : {}),
            ...(Number(item.createdAt) > 0 ? {createdAt: Number(item.createdAt)} : {})
        };
    }
    if (item.role === 'assistant') {
        const reasoning = typeof item.reasoning === 'string' ? item.reasoning : '';
        const thinkMs = Number(item.thinkMs);
        return {
            id: item.id,
            role: 'assistant',
            content: item.content || '',
            reasoning,
            pending: false,
            reasoningDone: reasoning.trim() !== '',
            thinkMs: Number.isFinite(thinkMs) && thinkMs > 0 ? thinkMs : null,
            ...(Number(item.finishedAt) > 0 ? {finishedAt: Number(item.finishedAt)} : {}),
            ...(item.usage && typeof item.usage === 'object' ? {usage: item.usage} : {}),
            ...(item.provider ? {provider: String(item.provider)} : {}),
            ...(item.model ? {model: String(item.model)} : {})
        };
    }
    if (item.role === 'tool') {
        return {
            id: item.id,
            role: 'tool',
            toolCallId: item.toolCallId || '',
            name: item.name || 'tool',
            args: item.args || '',
            status: item.status || 'done',
            resultText: item.result || '',
            rawResult: item.rawResult || null,
            code: item.code || '',
            pending: false
        };
    }
    if (item.role === 'ui') {
        return {
            id: item.id,
            role: 'ui',
            component: item.component,
            result: null,
            busyActionId: null,
            pendingConfirm: null
        };
    }
    return null;
}

function stripMessageForSession(assistant) {
    const usage = assistant && assistant.usage && typeof assistant.usage === 'object' ? {
        inputTokens: Number(assistant.usage.inputTokens) || 0,
        outputTokens: Number(assistant.usage.outputTokens) || 0,
        cachedTokens: Number(assistant.usage.cachedTokens) || 0
    } : null;
    return {
        role: 'assistant',
        content: assistant.content || '',
        ...(assistant.reasoning ? { reasoning: assistant.reasoning } : {}),
        ...(Number(assistant.thinkMs) > 0 ? { thinkMs: Number(assistant.thinkMs) } : {}),
        ...(Number(assistant.finishedAt) > 0 ? { finishedAt: Number(assistant.finishedAt) } : {}),
        ...(usage ? { usage } : {}),
        ...(assistant.provider ? { provider: String(assistant.provider) } : {}),
        ...(assistant.model ? { model: String(assistant.model) } : {})
    };
}

/** 把 UI 消息前缀还原为持久化 session.messages（分支兜底路径） */
function chatViewToSessionMessages(viewPrefix) {
    const out = [];
    const list = Array.isArray(viewPrefix) ? viewPrefix : [];
    for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        if (!item || typeof item !== 'object') continue;
        if (item.role === 'user') {
            const attachments = Array.isArray(item.attachments)
                ? item.attachments.map(({preview, ...rest}) => rest)
                : [];
            const images = Array.isArray(item.attachments)
                ? item.attachments.filter(a => a && a.kind === 'image' && a.preview).map(a => a.preview)
                : [];
            const contentParts = images.length > 0
                ? [{type: 'text', text: item.content || ''}, ...images.map(url => ({type: 'image_url', image_url: {url}}))]
                : undefined;
            out.push({
                role: 'user',
                content: item.content || '',
                ...(attachments.length > 0 ? { attachments } : {}),
                ...(contentParts ? { contentParts } : {}),
                ...(Number(item.createdAt) > 0 ? { createdAt: Number(item.createdAt) } : {})
            });
        } else if (item.role === 'assistant') {
            const hasContent = typeof item.content === 'string' && item.content.trim() !== '';
            const hasReasoning = typeof item.reasoning === 'string' && item.reasoning.trim() !== '';
            if (!hasContent && !hasReasoning) continue;
            const usage = normalizeTokenUsage(item.usage);
            out.push({
                role: 'assistant',
                content: item.content || '',
                ...(hasReasoning ? { reasoning: item.reasoning } : {}),
                ...(Number(item.thinkMs) > 0 ? { thinkMs: Number(item.thinkMs) } : {}),
                ...(Number(item.finishedAt) > 0 ? { finishedAt: Number(item.finishedAt) } : {}),
                ...(usage ? { usage } : {}),
                ...(item.provider ? { provider: String(item.provider) } : {}),
                ...(item.model ? { model: String(item.model) } : {})
            });
        } else if (item.role === 'tool') {
            const next = list[i + 1];
            const payload = {
                ok: item.status !== 'error',
                ...(item.resultText ? { result: item.resultText } : {}),
                ...(item.code ? { error: { code: item.code, message: item.errorMessage || '' } } : {})
            };
            if (next && next.role === 'ui' && next.component) payload.ui = next.component;
            out.push({
                role: 'tool',
                toolCallId: item.toolCallId || '',
                toolName: String(item.name || 'tool').replace('.', '__'),
                content: JSON.stringify(payload)
            });
        }
    }
    return out;
}

/** 在 kernel 消息里定位目标助手气泡，返回其下标（失败 -1） */
function findKernelAssistantCutoff(kernelMessages, viewPrefix) {
    const km = Array.isArray(kernelMessages) ? kernelMessages : [];
    let k = 0;
    let targetIdx = -1;
    for (const vm of viewPrefix) {
        if (!vm || typeof vm !== 'object') continue;
        if (vm.role === 'user') {
            const content = String(vm.content || '');
            let matched = false;
            for (let i = k; i < km.length; i += 1) {
                if (km[i] && km[i].role === 'user' && String(km[i].content || '') === content) {
                    k = i + 1;
                    matched = true;
                    break;
                }
            }
            if (!matched) {
                // 带引用/附件时内核用户消息文本与气泡文本不同，按顺序对齐下一条用户消息
                for (let i = k; i < km.length; i += 1) {
                    if (km[i] && km[i].role === 'user') {
                        k = i + 1;
                        break;
                    }
                }
            }
        } else if (vm.role === 'assistant') {
            const content = String(vm.content || '').trim();
            if (!content) continue;
            for (let i = k; i < km.length; i += 1) {
                if (km[i] && km[i].role === 'assistant' && String(km[i].content || '').trim() === content) {
                    k = i + 1;
                    targetIdx = i;
                    break;
                }
            }
        } else if (vm.role === 'tool') {
            for (let i = k; i < km.length; i += 1) {
                if (!km[i] || km[i].role !== 'tool') continue;
                const sameId = vm.toolCallId && km[i].toolCallId === vm.toolCallId;
                const sameName = !vm.toolCallId && String(km[i].toolName || km[i].name || '').replace('__', '.') === vm.name;
                if (sameId || sameName) {
                    k = i + 1;
                    break;
                }
            }
        }
    }
    return targetIdx;
}

/** 轮询 window.__SKY_AGENT_V3__.stack（宿主的 window effect 晚于 AgentApp 挂载） */
export function useAgentStack() {
    const [stack, setStack] = useState(null);
    useEffect(() => {
        if (stack) return undefined;
        let alive = true;
        const pick = () => {
            const candidate = typeof window !== 'undefined' && window.__SKY_AGENT_V3__
                ? window.__SKY_AGENT_V3__.stack
                : null;
            if (candidate && alive) {
                setStack(candidate);
                return true;
            }
            return false;
        };
        if (pick()) return undefined;
        const timer = window.setInterval(() => {
            if (pick()) window.clearInterval(timer);
        }, 250);
        return () => {
            alive = false;
            window.clearInterval(timer);
        };
    }, [stack]);
    return stack;
}

export function flattenWorkspaceTree(tree, prefix = '') {
    const out = [];
    const visit = node => {
        if (!node || typeof node !== 'object') return;
        if (node.kind === 'folder') {
            (Array.isArray(node.children) ? node.children : []).forEach(visit);
            return;
        }
        const path = node.id || (prefix ? `${prefix}/${node.name}` : node.name);
        if (path) out.push({ path: String(path), name: node.name || String(path) });
    };
    if (tree && tree.kind === 'folder') {
        (Array.isArray(tree.children) ? tree.children : []).forEach(visit);
    } else if (tree) {
        visit(tree);
    }
    return out;
}

export default function useV3Sessions(stack, { maxTitle = SESSION_TITLE_MAX } = {}) {
    const [metas, setMetas] = useState([]);
    const [activeId, setActiveId] = useState(null);
    const [messages, setMessages] = useState([]);
    const [busy, setBusy] = useState(false);
    // R17：当前会话实时工作阶段（与后台 run.activity 同步，用于持续工作指示与输入框状态）
    const [activity, setActivity] = useState(null);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState('');
    const [usage, setUsage] = useState(null);
    // R44：会话统计（模型/工具耗时、TTFT、TPS、上下文构成），随 session.stats 持久化
    const [sessionStats, setSessionStats] = useState(null);
    const sessionStatsRef = useRef(null);
    sessionStatsRef.current = sessionStats;
    const [referenced, setReferenced] = useState([]);
    const [peerBusy, setPeerBusy] = useState(false);
    const [peerCount, setPeerCount] = useState(0);
    const [remoteRevision, setRemoteRevision] = useState(null);
    const [modelInfo, setModelInfo] = useState({ models: [], current: '', label: '', vision: false, reasoningLevels: [], contextWindow: 0 });
    // R8：Agent 工作区项目（独立于文件管理器）+ 当前会话权限模式 + 编辑器打开项目快照
    const [workspaceState, setWorkspaceState] = useState(() => loadAgentProjects());
    const [draftProjectId, setDraftProjectId] = useState(() => {
        const initial = loadAgentProjects();
        return initial.activeProjectId;
    });
    const [openProjectsState, setOpenProjectsState] = useState({projects: [], activeProjectId: null, busy: false});
    const [permissionMode, setPermissionModeState] = useState(DEFAULT_PERMISSION_MODE);
    const [runningIds, setRunningIds] = useState(() => listRunningSessionIds());
    // 运行中的会话元数据（切换/后台完成后用于刷新列表与权限校验）
    const sessionMetaRef = useRef(new Map());
    const workspaceStateRef = useRef(workspaceState);
    workspaceStateRef.current = workspaceState;
    const draftProjectIdRef = useRef(draftProjectId);
    draftProjectIdRef.current = draftProjectId;
    const openProjectsRef = useRef(openProjectsState);
    openProjectsRef.current = openProjectsState;
    const permissionModeRef = useRef(permissionMode);
    permissionModeRef.current = permissionMode;
    const activeProjectIdRef = useRef(workspaceState.activeProjectId);
    activeProjectIdRef.current = workspaceState.activeProjectId;
    const refreshMetasRef = useRef(null);
    const mountedRef = useRef(true);
    useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

    /* ── R8：工作区项目 / 编辑器打开项目 / 权限策略 ─────── */

    // 会话只解析自身归属的有效项目；不存在的归属/无归属返回 null，不回退到当前选中项目
    const resolveWorkspaceForSession = useCallback(sessionId => {
        const currentStack = stackRef.current;
        let session = null;
        if (currentStack && currentStack.kernel && sessionId) {
            try { session = currentStack.kernel.getSession(sessionId); } catch (e) { session = null; }
        }
        if (!session || !session.workspaceProjectId) return null;
        return getAgentProjectById(workspaceStateRef.current, session.workspaceProjectId) || null;
    }, []);

    const resolvePermissionForSession = useCallback(sessionId => {
        const currentStack = stackRef.current;
        let session = null;
        if (currentStack && currentStack.kernel && sessionId) {
            try { session = currentStack.kernel.getSession(sessionId); } catch (e) { session = null; }
        }
        if (session && session.permissionMode) return normalizePermissionMode(session.permissionMode);
        if (sessionId && sessionId === activeIdRef.current) return normalizePermissionMode(permissionModeRef.current);
        return DEFAULT_PERMISSION_MODE;
    }, []);

    useEffect(() => {
        if (!stack) return undefined;
        const host = stack.kernel && stack.kernel.host;
        const editor = host && host.editor;
        if (!editor) return undefined;
        const sync = snap => {
            setOpenProjectsState(snap && typeof snap === 'object' ? {
                projects: Array.isArray(snap.projects) ? snap.projects.map(p => ({...p})) : [],
                activeProjectId: snap.activeProjectId || null,
                busy: !!snap.busy
            } : {projects: [], activeProjectId: null, busy: false});
        };
        if (typeof editor.getOpenProjects === 'function') {
            try { sync(editor.getOpenProjects()); } catch (e) { /* ignore */ }
        }
        if (typeof editor.subscribeOpenProjects === 'function') {
            let off = null;
            try { off = editor.subscribeOpenProjects(sync); } catch (e) { off = null; }
            return () => { if (typeof off === 'function') off(); };
        }
        return undefined;
    }, [stack]);

    useEffect(() => {
        if (!stack || !stack.kernel || typeof stack.kernel.setPolicyResolver !== 'function') return undefined;
        // 策略解析器在窗口关闭后仍保留在 kernel 上（后台运行需继续受权限门禁约束）；
        // 每次判定都实时读取 localStorage 项目配置与编辑器打开项目快照，避免闭窗期间状态过期。
        stack.kernel.setPolicyResolver(({sessionId}) => {
            const currentStack = stackRef.current;
            let wsState = workspaceStateRef.current;
            try { wsState = loadAgentProjects(); } catch (e) { /* 使用内存快照 */ }
            let snap = openProjectsRef.current || {};
            try {
                const liveEditor = currentStack && currentStack.kernel && currentStack.kernel.host && currentStack.kernel.host.editor;
                if (liveEditor && typeof liveEditor.getOpenProjects === 'function') {
                    snap = liveEditor.getOpenProjects() || snap;
                }
            } catch (e) { /* 使用最近一次快照 */ }
            let session = null;
            try {
                if (currentStack && currentStack.kernel && sessionId) session = currentStack.kernel.getSession(sessionId);
            } catch (e) { session = null; }
            const wsId = session ? (session.workspaceProjectId || '') : (wsState.activeProjectId || '');
            const ws = wsId ? getAgentProjectById(wsState, wsId) : null;
            let mode = DEFAULT_PERMISSION_MODE;
            if (session && session.permissionMode) mode = normalizePermissionMode(session.permissionMode);
            else if (sessionId && sessionId === activeIdRef.current) mode = normalizePermissionMode(permissionModeRef.current);
            const list = Array.isArray(snap.projects) ? snap.projects : [];
            const active = list.find(p => p && p.id === snap.activeProjectId) || null;
            return createPermissionPolicy({
                mode,
                workspaceProject: ws,
                boundScratchProject: ws ? ws.scratchProject : null,
                activeScratchProject: active
            });
        });
        return undefined;
    }, [stack]);

    useEffect(() => {
        setRunningIds(listRunningSessionIds());
        let rafId = 0;
        let pendingRun = null;
        const applyRunUpdate = run => {
            if (!run) return;
            setMessages(Array.isArray(run.messages) ? run.messages.slice() : []);
            setError(run.error || null);
            setNotice(run.notice || '');
            if (run.usage) setUsage(run.usage);
            setSessionStats(run.stats || null);
            setActivity(run.activity || null);
        };
        const cancelPending = () => {
            if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
            rafId = 0;
            pendingRun = null;
        };
        const applyPending = () => {
            rafId = 0;
            const run = pendingRun;
            pendingRun = null;
            if (!run || run.sessionId !== activeIdRef.current) return;
            applyRunUpdate(run);
        };
        const off = subscribeSessionRuns(evt => {
            if (!evt || !evt.sessionId) return;
            if (evt.type === 'start' || evt.type === 'end') {
                setRunningIds(listRunningSessionIds());
            }
            if (evt.sessionId === activeIdRef.current) {
                const run = getSessionRun(evt.sessionId) || evt.run;
                if (evt.type === 'update' && run) {
                    // R41：流式分片合帧刷新（每帧最多一次），避免每个 token 触发整页重渲染拖慢输出
                    pendingRun = run;
                    if (rafId) return;
                    if (typeof requestAnimationFrame === 'function') {
                        rafId = requestAnimationFrame(applyPending);
                    } else {
                        applyPending();
                    }
                } else if (evt.type === 'end' && run) {
                    cancelPending();
                    applyRunUpdate(run);
                    setBusy(false);
                }
            }
            if (evt.type === 'start' || evt.type === 'end') {
                if (refreshMetasRef.current) refreshMetasRef.current();
            }
        });
        return () => {
            cancelPending();
            off();
        };
    }, []);

    const selectWorkspaceProject = useCallback(projectId => {
        const current = workspaceStateRef.current;
        const target = getAgentProjectById(current, projectId);
        if (!target) return false;
        const next = saveAgentProjects(setActiveAgentProject(current, projectId));
        workspaceStateRef.current = next;
        activeProjectIdRef.current = next.activeProjectId;
        setWorkspaceState(next);
        setDraftProjectId(next.activeProjectId);
        return true;
    }, []);

    /** 把当前会话（或当前草稿）归属到指定 Agent 项目（用户主动选择，后续轮次生效） */
    const assignActiveSessionProject = useCallback(async projectId => {
        const current = workspaceStateRef.current;
        if (!getAgentProjectById(current, projectId)) return false;
        const next = saveAgentProjects(setActiveAgentProject(current, projectId));
        workspaceStateRef.current = next;
        activeProjectIdRef.current = next.activeProjectId;
        setWorkspaceState(next);
        setDraftProjectId(next.activeProjectId);
        const sid = activeIdRef.current;
        const currentStack = stackRef.current;
        if (sid && currentStack && currentStack.kernel) {
            try {
                let session = currentStack.kernel.getSession(sid);
                if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
                    session = await currentStack.persistence.loadSession(sid);
                }
                if (session) {
                    session.workspaceProjectId = projectId;
                    if (!session.permissionMode) session.permissionMode = normalizePermissionMode(permissionModeRef.current);
                    // R26：未发送的空草稿只留在内存中，不写入持久化；发送转正时由 runtime 统一落盘
                    if (!session.draft && currentStack.persistence && typeof currentStack.persistence.save === 'function') {
                        try { await currentStack.persistence.save(sid); } catch (e) { /* ignore */ }
                    }
                }
            } catch (e) { /* ignore */ }
        }
        if (refreshMetasRef.current) await refreshMetasRef.current();
        return true;
    }, []);

    const saveWorkspaceProject = useCallback(({id, name, scratchProject = null} = {}) => {
        const current = workspaceStateRef.current;
        let next;
        let saved;
        if (id) {
            next = updateAgentProject(current, id, {name, scratchProject});
            saved = getAgentProjectById(next, id);
        } else {
            next = createAgentProject(current, {name, scratchProject});
            saved = next.projects[0];
        }
        next = saveAgentProjects(next);
        workspaceStateRef.current = next;
        activeProjectIdRef.current = next.activeProjectId;
        setWorkspaceState(next);
        if (!id) setDraftProjectId(next.activeProjectId);
        // 绑定非激活的已打开项目时，请求编辑器切换激活（用户主动操作）
        if (saved && saved.scratchProject && saved.scratchProject.id) {
            const currentStack = stackRef.current;
            const editor = currentStack && currentStack.kernel && currentStack.kernel.host && currentStack.kernel.host.editor;
            const snap = openProjectsRef.current || {};
            if (editor && typeof editor.activateProject === 'function' && snap.activeProjectId !== saved.scratchProject.id) {
                const isOpen = (snap.projects || []).some(p => p && p.id === saved.scratchProject.id);
                if (isOpen) {
                    try { editor.activateProject(saved.scratchProject.id); } catch (e) { /* ignore */ }
                }
            }
        }
        return saved;
    }, []);

    /** 删除工作区项目：任何项目（包括最后一个）都可以删除；项目内的会话保留，只解除归属 */
    const removeWorkspaceProject = useCallback(async id => {
        const current = workspaceStateRef.current;
        if (!id || !getAgentProjectById(current, id)) return {ok: false, error: 'Agent 项目不存在'};
        const affectedIds = (metas || [])
            .filter(item => item && item.workspaceProjectId === id)
            .map(item => item.id);
        const next = saveAgentProjects(deleteAgentProject(current, id));
        workspaceStateRef.current = next;
        activeProjectIdRef.current = next.activeProjectId;
        setWorkspaceState(next);
        if (!getAgentProjectById(next, draftProjectIdRef.current)) setDraftProjectId(next.activeProjectId);

        const currentStack = stackRef.current;
        if (affectedIds.length > 0 && currentStack) {
            for (const sid of affectedIds) {
                try {
                    let session = currentStack.kernel ? currentStack.kernel.getSession(sid) : null;
                    if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
                        session = await currentStack.persistence.loadSession(sid);
                    }
                    if (!session || session.workspaceProjectId !== id) continue;
                    session.workspaceProjectId = '';
                    if (!session.draft && currentStack.persistence && typeof currentStack.persistence.save === 'function') {
                        try { await currentStack.persistence.save(sid); } catch (e) { /* ignore */ }
                    }
                } catch (e) { /* 单条会话解除归属失败不影响项目删除 */ }
            }
            await refreshMetas();
        }
        return {ok: true};
    }, [metas, refreshMetas]);

    const setPermissionMode = useCallback(async mode => {
        const next = normalizePermissionMode(mode);
        permissionModeRef.current = next;
        setPermissionModeState(next);
        const sid = activeIdRef.current;
        const currentStack = stackRef.current;
        if (sid && currentStack && currentStack.kernel) {
            try {
                let session = currentStack.kernel.getSession(sid);
                if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
                    session = await currentStack.persistence.loadSession(sid);
                }
                if (session) {
                    session.permissionMode = next;
                    if (!session.draft && currentStack.persistence && typeof currentStack.persistence.save === 'function') {
                        try { await currentStack.persistence.save(sid); } catch (e) { /* ignore */ }
                    }
                }
            } catch (e) { /* ignore */ }
        }
    }, []);

    const stackRef = useRef(stack);
    stackRef.current = stack;
    const activeIdRef = useRef(null);
    const messagesRef = useRef([]);
    messagesRef.current = messages;
    const readyRef = useRef(false);
    // R28：最近一次发送使用的对话模式（UI 卡片点击等内部续发沿用当前模式）
    const chatModeRef = useRef('default');
    const namingRef = useRef(new Set());
    const workspaceCacheRef = useRef(null);

    useEffect(() => { readyRef.current = ready; }, [ready]);

    const updatePeerBusy = useCallback(id => {
        const channel = stack && stack.channel;
        let locked = false;
        if (channel && typeof channel.isChatLockedByOther === 'function') {
            try { locked = Boolean(id && channel.isChatLockedByOther(id)); } catch (e) { locked = false; }
        }
        setPeerBusy(locked);
    }, [stack]);

    /* ── 会话列表 ───────────────────────────────────────── */

    const refreshMetas = useCallback(async () => {
        const currentStack = stackRef.current;
        if (!currentStack) return [];
        const list = [];
        const known = new Set();
        try {
            if (currentStack.kernel && currentStack.kernel.sessions && typeof currentStack.kernel.sessions.forEach === 'function') {
                currentStack.kernel.sessions.forEach(session => {
                    if (session && session.id) {
                        list.push(session);
                        known.add(session.id);
                    }
                });
            }
        } catch (e) { /* ignore */ }
        if (currentStack.persistence && typeof currentStack.persistence.list === 'function') {
            try {
                const stored = await currentStack.persistence.list();
                (stored || []).forEach(session => {
                    if (session && session.id && !known.has(session.id)) {
                        list.push(session);
                        known.add(session.id);
                    }
                });
            } catch (e) { /* ignore */ }
        }
        const next = list
            .map(session => {
                const msgCount = Array.isArray(session.messages) ? session.messages.length : 0;
                const archived = !!session.archived;
                const isDraft = !!session.draft && msgCount === 0;
                return {
                    id: session.id,
                    title: session.title || '',
                    // 归档会话不可置顶：兼容旧数据里同时带 pinned + archived 的会话
                    pinned: !!session.pinned && !archived,
                    archived,
                    isDraft,
                    createdAt: session.createdAt || 0,
                    updatedAt: session.updatedAt || session.createdAt || 0,
                    messageCount: msgCount,
                    preview: sessionPreviewText(session.messages),
                    legacy: !!session.legacy,
                    usage: session.usage || null,
                    // 只保留真实有效的项目归属；没有项目/项目已被删除的会话保持为空
                    workspaceProjectId: session.workspaceProjectId && getAgentProjectById(workspaceStateRef.current, session.workspaceProjectId)
                        ? session.workspaceProjectId
                        : '',
                    permissionMode: normalizePermissionMode(session.permissionMode || DEFAULT_PERMISSION_MODE)
                };
            })
            // R26：空的新会话草稿只存在于当前窗口内存中，也要显示在侧栏；普通零消息历史记录继续过滤
            .filter(item => item.messageCount > 0 || item.isDraft)
            .sort((a, b) => (Number(b.pinned ? 1 : 0) - Number(a.pinned ? 1 : 0)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
        setMetas(next);
        return next;
    }, []);
    refreshMetasRef.current = refreshMetas;

    /**
     * R26：关闭一个未发送内容的空草稿会话（从 kernel / 持久化移除）。
     * 只在会话带 draft 标记且没有任何消息时生效；有消息或已发送转正的会话不受影响。
     */
    const discardDraftSession = useCallback(async (options = {}) => {
        const currentStack = stackRef.current;
        if (!currentStack || !currentStack.kernel || !currentStack.kernel.sessions) return false;
        const targetId = options && options.id ? options.id : activeIdRef.current;
        if (!targetId) return false;
        let session = null;
        try { session = currentStack.kernel.getSession(targetId); } catch (e) { session = null; }
        if (!session || !session.draft) return false;
        if (Array.isArray(session.messages) && session.messages.length > 0) {
            // 防止误删已有内容：有消息的会话自动转为正式会话
            try { delete session.draft; } catch (e) { /* ignore */ }
            return false;
        }
        try { currentStack.kernel.sessions.delete(targetId); } catch (e) { /* ignore */ }
        try {
            if (currentStack.persistence && typeof currentStack.persistence.remove === 'function') {
                await currentStack.persistence.remove(targetId);
            }
        } catch (e) { /* ignore */ }
        if (activeIdRef.current === targetId) {
            activeIdRef.current = null;
            if (mountedRef.current) {
                setActiveId(null);
                setMessages([]);
                setUsage(null);
                setSessionStats(null);
                setError(null);
                setNotice('');
                setActivity(null);
                setBusy(false);
                setRemoteRevision(null);
                permissionModeRef.current = DEFAULT_PERMISSION_MODE;
                setPermissionModeState(DEFAULT_PERMISSION_MODE);
            }
            if (currentStack.meter && typeof currentStack.meter.setActiveSession === 'function') {
                try { currentStack.meter.setActiveSession('', null); } catch (e) { /* ignore */ }
            }
            updatePeerBusy(null);
            writeLastSessionId('');
        }
        if (mountedRef.current && !(options && options.skipRefresh)) {
            try { await refreshMetas(); } catch (e) { /* ignore */ }
        }
        return true;
    }, [refreshMetas, updatePeerBusy]);

    /** 清理已不存在的项目归属（保留对话，会话转入「未归属会话」）；不再把无归属旧会话自动归到当前项目 */
    const migrateSessionsToProjects = useCallback(async () => {
        const currentStack = stackRef.current;
        if (!currentStack) return;
        const projectState = workspaceStateRef.current;
        const needsCleanup = wsId => !!wsId && !getAgentProjectById(projectState, wsId);
        const ids = new Set();
        try {
            if (currentStack.kernel && currentStack.kernel.sessions) {
                currentStack.kernel.sessions.forEach((session, id) => {
                    if (session && needsCleanup(session.workspaceProjectId)) ids.add(id || session.id);
                });
            }
        } catch (e) { /* ignore */ }
        if (currentStack.persistence && typeof currentStack.persistence.list === 'function') {
            try {
                const stored = await currentStack.persistence.list();
                (stored || []).forEach(session => {
                    if (session && session.id && needsCleanup(session.workspaceProjectId)) ids.add(session.id);
                });
            } catch (e) { /* ignore */ }
        }
        for (const id of ids) {
            try {
                let session = currentStack.kernel.getSession(id);
                if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
                    session = await currentStack.persistence.loadSession(id);
                }
                if (!session || !needsCleanup(session.workspaceProjectId)) continue;
                // 归属的项目已不存在：清除旧归属（保留对话）；原本就没有归属的会话保持无归属
                session.workspaceProjectId = '';
                if (!session.permissionMode) session.permissionMode = DEFAULT_PERMISSION_MODE;
                if (currentStack.persistence && typeof currentStack.persistence.save === 'function') {
                    await currentStack.persistence.save(id);
                }
            } catch (e) { /* 单条失败不影响其它会话 */ }
        }
    }, []);

    useEffect(() => {
        if (!stack) return undefined;
        let cancelled = false;
        const timers = [];
        // R26：关闭窗口 / 重开时丢弃残留的未发送空草稿；草稿不属于历史会话
        const purgeMemoryDrafts = () => {
            try {
                const live = stackRef.current || stack;
                const kernel = live && live.kernel;
                if (!kernel || !kernel.sessions) return 0;
                const draftIds = [];
                kernel.sessions.forEach((session, key) => {
                    if (session && session.draft && !(Array.isArray(session.messages) && session.messages.length > 0)) {
                        draftIds.push(session.id || key);
                    }
                });
                draftIds.forEach(id => { try { kernel.sessions.delete(id); } catch (e) { /* ignore */ } });
                return draftIds.length;
            } catch (e) { return 0; }
        };
        purgeMemoryDrafts();
        (async () => {
            try {
                if (stack.persistence && typeof stack.persistence.restore === 'function') {
                    await stack.persistence.restore();
                }
            } catch (e) {
                console.warn('[sky-agent-v3] 会话恢复失败:', e);
            }
            if (cancelled) return;
            purgeMemoryDrafts();
            await migrateSessionsToProjects();
            if (cancelled) return;
            await refreshMetas();
            if (cancelled) return;
            setReady(true);
            // 宿主启动时对旧版 v1 会话的迁移是异步的：稍后再刷新两次，确保迁移出的 legacy-* 会话及时出现在侧栏
            timers.push(window.setTimeout(async () => {
                await migrateSessionsToProjects();
                await refreshMetas();
            }, 700));
            timers.push(window.setTimeout(async () => {
                await migrateSessionsToProjects();
                await refreshMetas();
            }, 2000));
        })();
        return () => {
            cancelled = true;
            timers.forEach(id => window.clearTimeout(id));
            purgeMemoryDrafts();
        };
    }, [stack, refreshMetas, migrateSessionsToProjects]);

    /* ── 模型信息 ───────────────────────────────────────── */

    const refreshModels = useCallback(() => {
        const currentStack = stackRef.current;
        if (!currentStack || !currentStack.registry) return;
        try {
            const models = currentStack.registry.listModels();
            let current = '';
            let label = '';
            let vision = false;
            let reasoningLevels = [];
            let contextWindow = 0;
            try {
                const resolved = currentStack.registry.resolve('default');
                current = resolved.ref;
                label = (resolved.model && (resolved.model.label || resolved.model.id)) || resolved.ref;
                vision = !!(resolved.model && resolved.model.capabilities && resolved.model.capabilities.vision);
                reasoningLevels = getModelReasoningLevels(resolved.model);
                contextWindow = Number(resolved.model && resolved.model.contextWindow) || 0;
            } catch (e) {
                current = (currentStack.registry.getRouting() || {}).default || '';
                label = '';
            }
            setModelInfo({ models, current, label, vision, reasoningLevels, contextWindow });
        } catch (e) {
            setModelInfo({ models: [], current: '', label: '', vision: false, reasoningLevels: [], contextWindow: 0 });
        }
    }, []);

    useEffect(() => {
        if (stack) refreshModels();
    }, [stack, refreshModels]);

    const selectModel = useCallback(ref => {
        const currentStack = stackRef.current;
        if (!currentStack || !currentStack.registry || !ref) return;
        try {
            currentStack.registry.setRouting({ default: ref });
            saveModelConfig({
                providers: currentStack.registry.listProviders({ safe: true }),
                routing: currentStack.registry.getRouting()
            });
            refreshModels();
        } catch (e) {
            setError(normalizeError(e, 'INPUT_INVALID'));
        }
    }, [refreshModels]);

    /* ── 打开 / 新建 / 删除会话 ─────────────────────────── */

    const openSession = useCallback(async id => {
        const currentStack = stackRef.current;
        if (!currentStack || !id) return null;
        // R26：切换到其它会话时，当前未发送内容的空草稿直接关闭
        if (activeIdRef.current && activeIdRef.current !== id) {
            let activeSession = null;
            try { activeSession = currentStack.kernel.getSession(activeIdRef.current); } catch (e) { activeSession = null; }
            if (activeSession && activeSession.draft) {
                await discardDraftSession();
            }
        }
        let session = null;
        try {
            session = currentStack.kernel.getSession(id);
        } catch (e) { session = null; }
        if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
            try { session = await currentStack.persistence.loadSession(id); } catch (e) { session = null; }
        }
        if (!session) {
            setError({ code: 'E_SESSION_NOT_FOUND', message: '会话不存在或已被删除' });
            return null;
        }
        // 归档会话不可访问：必须先取消归档（侧栏点击会给出提示）
        if (session.archived) return null;
        // 只清理已删除项目的失效归属；无归属会话保持独立，不自动补到当前项目
        let changed = false;
        if (session.workspaceProjectId && !getAgentProjectById(workspaceStateRef.current, session.workspaceProjectId)) {
            session.workspaceProjectId = '';
            changed = true;
        }
        if (!session.permissionMode) {
            session.permissionMode = DEFAULT_PERMISSION_MODE;
            changed = true;
        }
        if (changed && !session.draft && currentStack.persistence && typeof currentStack.persistence.save === 'function') {
            try { await currentStack.persistence.save(id); } catch (e) { /* ignore */ }
        }
        if (session.workspaceProjectId && session.workspaceProjectId !== activeProjectIdRef.current) {
            selectWorkspaceProject(session.workspaceProjectId);
        }
        activeIdRef.current = id;
        setActiveId(id);
        setRemoteRevision(null);
        const run = getSessionRun(id);
        if (currentStack.meter && typeof currentStack.meter.setActiveSession === 'function') {
            currentStack.meter.setActiveSession(id, (run && run.usage) || session.usage || null);
        }
        if (run) {
            setMessages(Array.isArray(run.messages) ? run.messages.slice() : []);
            setUsage(run.usage || session.usage || null);
            setSessionStats(run.stats || session.stats || null);
            setError(run.error || null);
            setNotice(run.notice || '');
            setActivity(run.activity || null);
            setBusy(true);
        } else {
            const view = sessionToChatView(session).map(normalizeStoredView).filter(Boolean);
            setMessages(view);
            setUsage(session.usage || null);
            setSessionStats(session.stats || null);
            setError(null);
            setNotice('');
            setActivity(null);
            setBusy(false);
        }
        permissionModeRef.current = normalizePermissionMode(session.permissionMode || DEFAULT_PERMISSION_MODE);
        setPermissionModeState(permissionModeRef.current);
        writeLastSessionId(session.draft ? '' : id);
        updatePeerBusy(id);
        return id;
    }, [discardDraftSession, selectWorkspaceProject, updatePeerBusy]);

    const newDraft = useCallback(() => {
        const currentStack = stackRef.current;
        const prevActive = activeIdRef.current;
        let removedDraft = false;
        if (currentStack && currentStack.kernel && prevActive) {
            let activeSession = null;
            try { activeSession = currentStack.kernel.getSession(prevActive); } catch (e) { activeSession = null; }
            if (activeSession && activeSession.draft && !(Array.isArray(activeSession.messages) && activeSession.messages.length > 0)) {
                try { currentStack.kernel.sessions.delete(prevActive); } catch (e) { /* ignore */ }
                try {
                    if (currentStack.persistence && typeof currentStack.persistence.remove === 'function') {
                        Promise.resolve(currentStack.persistence.remove(prevActive)).catch(() => {});
                    }
                } catch (e) { /* ignore */ }
                removedDraft = true;
            }
        }
        activeIdRef.current = null;
        setActiveId(null);
        setMessages([]);
        setUsage(null);
        setSessionStats(null);
        setError(null);
        setNotice('');
        setActivity(null);
        setBusy(false);
        setRemoteRevision(null);
        permissionModeRef.current = DEFAULT_PERMISSION_MODE;
        setPermissionModeState(DEFAULT_PERMISSION_MODE);
        if (currentStack && currentStack.meter && typeof currentStack.meter.setActiveSession === 'function') {
            currentStack.meter.setActiveSession('', null);
        }
        updatePeerBusy(null);
        writeLastSessionId('');
        if (removedDraft && mountedRef.current) {
            try { Promise.resolve(refreshMetas()).catch(() => {}); } catch (e) { /* ignore */ }
        }
    }, [refreshMetas, updatePeerBusy]);

    /**
     * R26：创建一个立即显示在侧栏的空草稿会话。
     * - projectId 为空：默认独立（未归属）会话，显示在所有会话最上方；
     * - projectId 有效：归属该项目，显示在该项目会话列表第一位；
     * 草稿只存在于内存中，发送首条消息后转为正式会话并落盘；未发送前切换/取消会被直接关闭。
     */
    const startDraftSession = useCallback(async (projectId = '') => {
        const currentStack = stackRef.current;
        if (!currentStack || !currentStack.kernel) return null;
        // 重新新建：先关闭上一个未发送的草稿，避免堆积多个空会话。
        // R27：替换草稿时合并为一次 metas 刷新，让旧草稿退场与新手稿入场在同一帧衔接，避免所属分组先收起再展开的闪动。
        await discardDraftSession({skipRefresh: true});
        try {
            const staleIds = [];
            const sessions = currentStack.kernel.sessions;
            if (sessions && typeof sessions.forEach === 'function') {
                sessions.forEach((session, key) => {
                    if (session && session.draft && !(Array.isArray(session.messages) && session.messages.length > 0)) {
                        staleIds.push(session.id || key);
                    }
                });
                for (const staleId of staleIds) {
                    if (staleId === activeIdRef.current) continue;
                    try { sessions.delete(staleId); } catch (e) { /* ignore */ }
                    try {
                        if (currentStack.persistence && typeof currentStack.persistence.remove === 'function') {
                            await currentStack.persistence.remove(staleId);
                        }
                    } catch (e) { /* ignore */ }
                }
            }
        } catch (e) { /* ignore */ }

        const targetProject = projectId ? getAgentProjectById(workspaceStateRef.current, projectId) : null;
        const wsId = targetProject ? targetProject.id : '';
        const sid = `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const now = Date.now();
        let session = null;
        try {
            session = currentStack.kernel.createSession({id: sid, title: '新会话'});
        } catch (e) { session = null; }
        if (!session) {
            if (mountedRef.current) {
                try { await refreshMetas(); } catch (e) { /* ignore */ }
            }
            return null;
        }
        session.draft = true;
        session.workspaceProjectId = wsId;
        session.permissionMode = DEFAULT_PERMISSION_MODE;
        session.createdAt = now;
        session.updatedAt = now;

        activeIdRef.current = sid;
        setActiveId(sid);
        setMessages([]);
        setUsage(null);
        setSessionStats(null);
        setError(null);
        setNotice('');
        setActivity(null);
        setBusy(false);
        setRemoteRevision(null);
        permissionModeRef.current = DEFAULT_PERMISSION_MODE;
        setPermissionModeState(DEFAULT_PERMISSION_MODE);
        if (currentStack.meter && typeof currentStack.meter.setActiveSession === 'function') {
            try { currentStack.meter.setActiveSession('', null); } catch (e) { /* ignore */ }
        }
        updatePeerBusy(null);
        writeLastSessionId('');

        if (targetProject) {
            const current = workspaceStateRef.current;
            let next = current;
            if (current.activeProjectId !== targetProject.id) {
                next = saveAgentProjects(setActiveAgentProject(current, targetProject.id));
                workspaceStateRef.current = next;
                activeProjectIdRef.current = next.activeProjectId;
                setWorkspaceState(next);
            }
            draftProjectIdRef.current = next.activeProjectId;
            setDraftProjectId(next.activeProjectId);
        } else {
            // 直接新建：独立未归属会话，不沿用之前的项目选择
            draftProjectIdRef.current = '';
            setDraftProjectId('');
        }
        await refreshMetas();
        return sid;
    }, [discardDraftSession, refreshMetas, updatePeerBusy]);

    /** 启动策略：newchat 新建独立空草稿并停在新建会话页；last 恢复最后会话（或最近更新）；picker 留在选择页；home 直接进首页信息流 */
    const bootstrap = useCallback(async startPage => {
        if (!stackRef.current) return { opened: null, picker: false, newchat: false };
        if (startPage === 'home') return { opened: null, picker: false, newchat: false };
        if (startPage === 'picker') return { opened: null, picker: true, newchat: false };
        if (startPage === 'newchat') {
            let draftId = null;
            try { draftId = await startDraftSession(''); } catch (e) { draftId = null; }
            return { opened: null, picker: false, newchat: !!draftId };
        }
        const lastId = readLastSessionId();
        let list = [];
        try {
            if (stackRef.current.persistence && typeof stackRef.current.persistence.list === 'function') {
                list = await stackRef.current.persistence.list();
            }
        } catch (e) { list = []; }
        // 归档会话不可恢复/访问；自动恢复只考虑未归档会话
        const filled = (list || []).filter(session => Array.isArray(session.messages) && session.messages.length > 0 && !session.archived);
        // 置顶优先，其次最近更新（persistence.list 已按 updatedAt 倒序）
        const sorted = filled.slice().sort((a, b) => (
            Number(!!b.pinned) - Number(!!a.pinned) || (b.updatedAt || 0) - (a.updatedAt || 0)
        ));
        const target = sorted.find(session => session.id === lastId) || sorted[0] || null;
        if (!target) return { opened: null, picker: false, newchat: false };
        const opened = await openSession(target.id);
        return { opened, picker: false, newchat: false };
    }, [openSession, startDraftSession]);

    const deleteSession = useCallback(async id => {
        const currentStack = stackRef.current;
        if (!currentStack || !id) return;
        // 后台运行中的会话：先中止并等待循环收尾，再删除，避免收尾时把会话写回
        const run = getSessionRun(id);
        if (run) {
            run.deleted = true;
            try { run.controller.abort(); } catch (e) { /* ignore */ }
            if (run.promise) {
                try { await run.promise; } catch (e) { /* ignore */ }
            }
        }
        namingRef.current.delete(id);
        if (currentStack.channel && typeof currentStack.channel.releaseChatLock === 'function') {
            try { currentStack.channel.releaseChatLock(id); } catch (e) { /* ignore */ }
        }
        let failed = false;
        try {
            if (currentStack.persistence && typeof currentStack.persistence.remove === 'function') {
                const removed = await currentStack.persistence.remove(id);
                if (removed === false) {
                    failed = true;
                    setError({ code: 'E_SESSION_DELETE_FAILED', message: '会话删除未能写入本地存储，请检查存储权限或空间后重试' });
                }
            } else if (currentStack.kernel && currentStack.kernel.sessions) {
                currentStack.kernel.sessions.delete(id);
            }
        } catch (e) {
            failed = true;
            setError(normalizeError(e, 'E_SESSION_DELETE_FAILED'));
        }
        if (activeIdRef.current === id) {
            activeIdRef.current = null;
            setActiveId(null);
            setMessages([]);
            setUsage(null);
            setSessionStats(null);
            setError(null);
            setNotice('');
            setActivity(null);
            setBusy(false);
            writeLastSessionId('');
            updatePeerBusy(null);
        }
        await refreshMetas();
        return !failed;
    }, [refreshMetas, updatePeerBusy]);

    const renameSession = useCallback(async (id, title) => {
        const currentStack = stackRef.current;
        if (!currentStack || !id) return;
        const next = String(title == null ? '' : title).replace(/\s+/g, ' ').trim().slice(0, SESSION_RENAME_MAX);
        if (!next) return;
        let session = currentStack.kernel.getSession(id);
        if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
            try { session = await currentStack.persistence.loadSession(id); } catch (e) { session = null; }
        }
        if (session) {
            session.title = next;
            if (!session.draft && currentStack.persistence && typeof currentStack.persistence.save === 'function') {
                try { await currentStack.persistence.save(id); } catch (e) { /* ignore */ }
            }
        }
        await refreshMetas();
    }, [refreshMetas]);

    const togglePinSession = useCallback(async id => {
        const currentStack = stackRef.current;
        if (!currentStack || !id) return;
        let session = currentStack.kernel.getSession(id);
        if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
            try { session = await currentStack.persistence.loadSession(id); } catch (e) { session = null; }
        }
        if (!session) return false;
        // 归档会话不可置顶（归档时已自动取消置顶）
        if (session.archived) return false;
        if (session.pinned) delete session.pinned;
        else session.pinned = true;
        if (!session.draft && currentStack.persistence && typeof currentStack.persistence.save === 'function') {
            try { await currentStack.persistence.save(id); } catch (e) { /* ignore */ }
        }
        await refreshMetas();
        return !!session.pinned;
    }, [refreshMetas]);

    const toggleArchiveSession = useCallback(async id => {
        const currentStack = stackRef.current;
        if (!currentStack || !id) return null;
        let session = currentStack.kernel.getSession(id);
        if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
            try { session = await currentStack.persistence.loadSession(id); } catch (e) { session = null; }
        }
        if (!session) return null;
        // R26：空草稿没有可归档内容，归档操作直接忽略（由外层按关闭草稿处理）
        if (session.draft) return null;
        const wasPinned = !!session.pinned && !session.archived;
        if (session.archived) {
            delete session.archived;
            // 旧数据若同时带 pinned + archived，取消归档时清理掉无效的置顶标记
            delete session.pinned;
        } else {
            session.archived = true;
            // 归档后会话不可置顶：归档前已置顶的自动取消置顶
            delete session.pinned;
        }
        if (currentStack.persistence && typeof currentStack.persistence.save === 'function') {
            try { await currentStack.persistence.save(id); } catch (e) { /* ignore */ }
        }
        await refreshMetas();
        return { id, archived: !!session.archived, wasPinned };
    }, [refreshMetas]);

    /** 撤销归档：恢复未归档状态；若归档前是置顶会话则同时恢复置顶 */
    const restoreArchivedSession = useCallback(async (id, restorePin = false) => {
        const currentStack = stackRef.current;
        if (!currentStack || !id) return null;
        let session = currentStack.kernel.getSession(id);
        if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
            try { session = await currentStack.persistence.loadSession(id); } catch (e) { session = null; }
        }
        if (!session) return null;
        if (session.archived) delete session.archived;
        if (restorePin) session.pinned = true;
        if (!session.draft && currentStack.persistence && typeof currentStack.persistence.save === 'function') {
            try { await currentStack.persistence.save(id); } catch (e) { /* ignore */ }
        }
        await refreshMetas();
        return { id, archived: !!session.archived, pinned: !!session.pinned };
    }, [refreshMetas]);

    /** 分叉会话：复制当前会话的消息为新会话（同工作区、同权限），返回新会话 ID */
    const forkSession = useCallback(async id => {
        const currentStack = stackRef.current;
        if (!currentStack || !id) return null;
        let source = currentStack.kernel.getSession(id);
        if (!source && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
            try { source = await currentStack.persistence.loadSession(id); } catch (e) { source = null; }
        }
        if (!source) return null;
        const stamp = Date.now();
        const newId = `chat-${stamp.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        let messages = [];
        try {
            messages = JSON.parse(JSON.stringify(Array.isArray(source.messages) ? source.messages : []));
        } catch (e) {
            messages = Array.isArray(source.messages) ? source.messages.slice() : [];
        }
        let turns = [];
        try {
            turns = JSON.parse(JSON.stringify(Array.isArray(source.turns) ? source.turns : []));
        } catch (e) {
            turns = [];
        }
        const baseTitle = String(source.title || '新会话').trim().slice(0, 36) || '新会话';
        const forked = {
            id: newId,
            title: `${baseTitle} 副本`,
            projectId: source.projectId || '',
            workspaceProjectId: source.workspaceProjectId && getAgentProjectById(workspaceStateRef.current, source.workspaceProjectId)
                ? source.workspaceProjectId
                : '',
            permissionMode: source.permissionMode || DEFAULT_PERMISSION_MODE,
            createdAt: stamp,
            updatedAt: stamp,
            messages,
            turns
        };
        if (currentStack.kernel && currentStack.kernel.sessions) {
            currentStack.kernel.sessions.set(newId, forked);
        }
        if (currentStack.persistence && typeof currentStack.persistence.save === 'function') {
            try { await currentStack.persistence.save(newId); } catch (e) { /* ignore */ }
        }
        await refreshMetas();
        return newId;
    }, [refreshMetas]);

    /** 从指定助手消息分支：新会话只保留到该条回答为止的上下文，并切到新会话 */
    const forkSessionFromMessage = useCallback(async messageId => {
        const currentStack = stackRef.current;
        const sid = activeIdRef.current;
        if (!currentStack || !sid || !messageId) return null;
        const view = Array.isArray(messagesRef.current) ? messagesRef.current : [];
        const targetIndex = view.findIndex(m => m && m.id === messageId && m.role === 'assistant');
        if (targetIndex < 0) return null;
        let source = currentStack.kernel.getSession(sid);
        if (!source && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
            try { source = await currentStack.persistence.loadSession(sid); } catch (e) { source = null; }
        }
        if (!source) return null;
        const viewPrefix = view.slice(0, targetIndex + 1);
        let messages = [];
        try {
            const kernelMessages = Array.isArray(source.messages) ? source.messages : [];
            const cutoff = findKernelAssistantCutoff(kernelMessages, viewPrefix);
            if (cutoff >= 0) messages = JSON.parse(JSON.stringify(kernelMessages.slice(0, cutoff + 1)));
            else messages = chatViewToSessionMessages(viewPrefix);
        } catch (e) {
            messages = chatViewToSessionMessages(viewPrefix);
        }
        if (!messages || messages.length === 0) return null;
        let turns = [];
        try {
            const allTurns = Array.isArray(source.turns) ? source.turns : [];
            const userCount = messages.filter(m => m && m.role === 'user').length;
            turns = JSON.parse(JSON.stringify(allTurns.slice(0, Math.max(0, userCount))));
        } catch (e) {
            turns = [];
        }
        const stamp = Date.now();
        const newId = `chat-${stamp.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const baseTitle = String(source.title || '新会话').trim().slice(0, 36) || '新会话';
        // 分支会话的会话级用量按实际保留的消息重新汇总
        let usage = null;
        for (const m of messages) {
            if (!m || m.role !== 'assistant') continue;
            const u = normalizeTokenUsage(m.usage);
            if (!u) continue;
            if (!usage) usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, requests: 0 };
            usage.inputTokens += u.inputTokens;
            usage.outputTokens += u.outputTokens;
            usage.cachedTokens += u.cachedTokens;
            usage.requests += 1;
        }
        if (usage) usage.totalTokens = usage.inputTokens + usage.outputTokens;
        const forked = {
            id: newId,
            title: `${baseTitle} 副本`,
            projectId: source.projectId || '',
            workspaceProjectId: source.workspaceProjectId && getAgentProjectById(workspaceStateRef.current, source.workspaceProjectId)
                ? source.workspaceProjectId
                : '',
            permissionMode: source.permissionMode || DEFAULT_PERMISSION_MODE,
            createdAt: stamp,
            updatedAt: stamp,
            messages,
            turns,
            ...(usage ? { usage } : {})
        };
        if (currentStack.kernel && currentStack.kernel.sessions) {
            currentStack.kernel.sessions.set(newId, forked);
        }
        if (currentStack.persistence && typeof currentStack.persistence.save === 'function') {
            try { await currentStack.persistence.save(newId); } catch (e) { /* ignore */ }
        }
        await refreshMetas();
        return newId;
    }, [refreshMetas]);

    /* ── 工作区文件引用 ─────────────────────────────────── */

    const toggleReference = useCallback(file => {
        if (!file || !file.path) return;
        setReferenced(current => {
            if (current.some(item => item.path === file.path)) {
                return current.filter(item => item.path !== file.path);
            }
            return [...current, { path: file.path, name: file.name || file.path }];
        });
    }, []);

    const listWorkspaceFiles = useCallback(async () => {
        const currentStack = stackRef.current;
        if (!currentStack || !currentStack.kernel || !currentStack.kernel.host) return [];
        const host = currentStack.kernel.host;
        try {
            let tree = null;
            // HostAdapter 暴露的是 workspace.getTree({depth})（内部走宿主注入的 getWorkspaceTree）
            if (host.workspace && typeof host.workspace.getTree === 'function') {
                tree = host.workspace.getTree({ depth: 4 });
            } else if (typeof host.getWorkspaceTree === 'function') {
                tree = host.getWorkspaceTree();
            }
            const list = flattenWorkspaceTree(tree).slice(0, 500);
            workspaceCacheRef.current = list;
            return list;
        } catch (e) {
            return workspaceCacheRef.current || [];
        }
    }, []);

    /* ── 多窗口通道 ─────────────────────────────────────── */

    useEffect(() => {
        const channel = stack && stack.channel;
        if (!channel) return undefined;
        const refreshPeers = () => {
            try { setPeerCount(channel.getPeers().length); } catch (e) { /* ignore */ }
        };
        const syncBusy = () => updatePeerBusy(activeIdRef.current);
        const offs = [
            channel.on('peers', refreshPeers),
            channel.on('peer-joined', refreshPeers),
            channel.on('peer-left', refreshPeers),
            channel.on('chat-lock', info => {
                if (!info || info.owner !== channel.windowId) syncBusy();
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
    }, [stack, updatePeerBusy]);

    /* ── 自动命名 ───────────────────────────────────────── */

    const autoName = useCallback(async (sessionId, sourceText) => {
        const currentStack = stackRef.current;
        if (!currentStack || namingRef.current.has(sessionId)) return;
        const source = String(sourceText || '').replace(/\s+/g, ' ').trim();
        if (!source) return;
        if (loadPluginSettings().autoNameSessions === false) return;
        namingRef.current.add(sessionId);
        try {
            let name = '';
            for await (const chunk of currentStack.chatClient.stream({
                model: 'default',
                system: NAMING_SYSTEM_PROMPT,
                messages: [{ role: 'user', content: source.slice(0, 500) }],
                tools: [],
                maxTokens: 48
            })) {
                if (chunk.type === 'text' && chunk.delta) name += chunk.delta;
            }
            const cleaned = name
                .replace(/[\s"'“”‘’「」《》【】#*`]+/g, '')
                .replace(/^[:：\-—]+|[:：\-—。.!！]+$/g, '')
                .slice(0, maxTitle);
            const live = currentStack.kernel.getSession(sessionId);
            if (cleaned && live) {
                live.title = cleaned;
                if (!live.draft && currentStack.persistence && typeof currentStack.persistence.save === 'function') {
                    try { await currentStack.persistence.save(sessionId); } catch (e) { /* ignore */ }
                }
                await refreshMetas();
            }
        } catch (e) {
            // 命名失败：保留兜底标题
        } finally {
            namingRef.current.delete(sessionId);
        }
    }, [maxTitle, refreshMetas]);

    /* ── 发送（v3 工具循环全流程） ──────────────────────── */

    const send = useCallback(async (rawText, options = {}) => {
        const currentStack = stackRef.current;
        if (!currentStack || !readyRef.current) return false;
        const text = String(rawText == null ? '' : rawText).trim();
        const atts = (Array.isArray(options.attachments) ? options.attachments : [])
            .filter(a => a && a.name)
            .slice(0, MAX_FILES);
        if (!text && atts.length === 0) return false;

        const channel = currentStack.channel;
        const makeSessionId = () => `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const activeSessionId = activeIdRef.current;
        let activeSessionNow = null;
        if (activeSessionId) {
            try { activeSessionNow = currentStack.kernel.getSession(activeSessionId); } catch (e) { activeSessionNow = null; }
        }
        // R26：侧栏中已显示的空草稿在发送首条消息时原地转正，沿用同一个会话 ID
        const activeDraft = activeSessionNow && activeSessionNow.draft && !(Array.isArray(activeSessionNow.messages) && activeSessionNow.messages.length > 0)
            ? activeSessionNow
            : null;
        const isNew = !!activeDraft || !!options.newSession || !activeSessionId;
        const sid = activeDraft && (!options.sessionId || options.sessionId === activeDraft.id)
            ? activeDraft.id
            : (isNew ? (options.sessionId || makeSessionId()) : activeSessionId);
        if (hasSessionRun(sid)) return false;

        // 开启/继续对话必须归属于一个有效的 Agent 项目：
        // 独立草稿使用自己已选中的项目（默认无归属）；其它新会话使用明确选中的项目；已有会话只认自身归属的项目
        let ws = null;
        if (activeDraft && sid === activeDraft.id) {
            ws = activeDraft.workspaceProjectId
                ? getAgentProjectById(workspaceStateRef.current, activeDraft.workspaceProjectId)
                : null;
        } else if (isNew) {
            ws = getAgentProjectById(workspaceStateRef.current, draftProjectIdRef.current || activeProjectIdRef.current);
        } else {
            ws = resolveWorkspaceForSession(sid);
        }
        if (!ws || !ws.id) {
            const hasBoundDraft = !!activeDraft || !isNew;
            setError({
                code: 'E_WORKSPACE_PROJECT_REQUIRED',
                message: hasBoundDraft
                    ? '当前会话没有归属项目，请先在输入框上方选择或创建一个项目，再继续对话。'
                    : '还没有 Agent 项目，请先创建一个项目再开始对话。'
            });
            return false;
        }
        const mode = normalizePermissionMode(permissionModeRef.current);
        const modeMeta = getPermissionMode(mode);
        // R28：对话模式（default | creator），随本轮请求传入 AgentRuntime 并影响系统提示
        const chatMode = normalizeChatMode(options.chatMode || chatModeRef.current);
        chatModeRef.current = chatMode;

        // 受限权限模式发送前先校验绑定：必须绑定且当前激活对应的已打开 Scratch 项目
        const snap = openProjectsRef.current || {};
        const activeProject = (snap.projects || []).find(p => p && p.id === snap.activeProjectId) || null;
        if (mode !== 'full') {
            const bound = ws.scratchProject && ws.scratchProject.id ? ws.scratchProject : null;
            if (!bound) {
                setError({
                    code: 'E_PERMISSION_DENIED',
                    message: `当前权限为「${modeMeta.label}」，需要先在 Agent 项目「${ws.name}」中绑定一个已打开的 Scratch 项目；也可以切换为「完全权限」。`
                });
                return false;
            }
            if (!activeProject || String(activeProject.id) !== String(bound.id)) {
                setError({
                    code: 'E_PERMISSION_DENIED',
                    message: `当前权限为「${modeMeta.label}」，但绑定的 Scratch 项目「${bound.title || bound.id}」当前未在编辑器中激活；请切换到该项目，或改用「完全权限」。`
                });
                return false;
            }
        }

        if (channel && typeof channel.acquireChatLock === 'function') {
            let acquired = false;
            try { acquired = channel.acquireChatLock(sid); } catch (e) { acquired = false; }
            if (!acquired) {
                setError({ code: 'E_WINDOW_BUSY', message: '正在另一窗口回复此会话，请等待对方完成后再发送。' });
                setPeerBusy(true);
                return false;
            }
        }

        // 解析当前默认模型：决定是否随消息发送图片、以及本轮推理档位的 API 参数值
        let visionSupported = false;
        let reasoningEffort = '';
        try {
            const resolved = currentStack.registry ? currentStack.registry.resolve('default') : null;
            if (resolved && resolved.model) {
                visionSupported = !!(resolved.model.capabilities && resolved.model.capabilities.vision);
                const levels = getModelReasoningLevels(resolved.model);
                const picked = selectReasoningLevel(levels, loadReasoningPrefs(), resolved.ref, options.reasoningLevel);
                reasoningEffort = picked.value || '';
            }
        } catch (e) {
            visionSupported = false;
            reasoningEffort = '';
        }

        // 附件内容送入 v3：文本附件拼进文本上下文；图片附件在模型开启「图片」输入时生成多模态 contentParts
        const composed = composeUserContent(text, atts, visionSupported);
        const composedText = typeof composed === 'string'
            ? composed
            : (Array.isArray(composed) ? composed.filter(p => p && p.type === 'text').map(p => p.text).join('\n') : String(composed || ''));
        const refs = referenced.slice();
        const refText = refs.length > 0
            ? `\n\n【引用工作区文件】\n${refs.map(item => `- ${item.name}（${item.path}）`).join('\n')}`
            : '';
        const finalText = `${composedText}${refText}`;
        let finalContentParts;
        if (Array.isArray(composed)) {
            finalContentParts = composed.map(part => (
                part && part.type === 'text' ? { ...part, text: `${part.text || ''}${refText}` } : part
            ));
        }
        const selection = refs.length > 0 ? { type: 'workspace-files', files: refs } : undefined;

        const shownAtts = atts.map(a => {
            const raw = typeof a.text === 'string' ? a.text : '';
            const keepText = raw ? raw.slice(0, MESSAGE_ATT_TEXT_LIMIT) : '';
            return {
                id: a.id,
                name: a.name,
                size: a.size,
                sizeText: a.sizeText,
                kind: a.kind,
                mime: a.mime,
                preview: a.preview,
                ...(keepText ? { text: keepText } : {}),
                ...(a.truncated || raw.length > MESSAGE_ATT_TEXT_LIMIT ? { truncated: true } : {})
            };
        });
        // 运行时/持久化只保存附件元信息（不含 dataURL 预览）；图片本体在 contentParts 中
        const persistedAtts = shownAtts.map(({ preview, ...rest }) => rest);

        // 预建 / 取出 kernel 会话（runtime.chat 收尾会自动持久化到 sessionStore）
        let session = null;
        try { session = currentStack.kernel.getSession(sid); } catch (e) { session = null; }
        const hadMessages = !!(session && Array.isArray(session.messages) && session.messages.length > 0);
        const fallbackSource = atts.length > 0 ? `${atts[0].name}` : (text || '新会话');
        const fallbackTitle = fallbackSource.replace(/\s+/g, ' ').trim().slice(0, maxTitle) || '新会话';
        if (!session) {
            session = currentStack.kernel.createSession({ id: sid, title: fallbackTitle });
            if (!Array.isArray(session.messages)) session.messages = [];
            session.createdAt = Date.now();
            session.updatedAt = Date.now();
        } else {
            // R26：草稿发送首条消息即转为正式会话，移除 draft 标记并写入兜底标题（随后由自动命名更新）
            if (session.draft) {
                try { delete session.draft; } catch (e) { /* ignore */ }
                session.title = fallbackTitle;
            } else if (!session.title) {
                session.title = fallbackTitle;
            }
        }
        session.workspaceProjectId = ws && ws.id ? ws.id : '';
        session.permissionMode = mode;
        // 新会话从 0 开始累计本会话用量；已有会话沿用其持久化 usage
        if (currentStack.meter && typeof currentStack.meter.setActiveSession === 'function') {
            currentStack.meter.setActiveSession(sid, hadMessages ? (session.usage || null) : null);
        }

        const existingView = isNew
            ? []
            : sessionToChatView(session).map(normalizeStoredView).filter(Boolean);
        const turnStartedAt = Date.now();
        const userMsg = {
            id: uid('u'),
            role: 'user',
            content: text,
            createdAt: turnStartedAt,
            ...(shownAtts.length > 0 ? { attachments: shownAtts } : {})
        };
        const firstAssistant = {
            id: uid('a'),
            role: 'assistant',
            content: '',
            reasoning: '',
            pending: true,
            reasoningDone: false,
            thinkingActive: true,
            startedAt: turnStartedAt
        };
        const initialMessages = [...existingView, userMsg, firstAssistant];
        const initialActivity = { phase: 'thinking', step: 1, startedAt: turnStartedAt, phaseStartedAt: turnStartedAt };

        activeIdRef.current = sid;
        setActiveId(sid);
        writeLastSessionId(sid);
        setError(null);
        setNotice('');
        setBusy(true);
        setActivity(initialActivity);
        setMessages(initialMessages);
        if (refs.length > 0) setReferenced([]);

        const controller = new AbortController();
        const run = startSessionRun(sid, { messages: initialMessages, controller, activity: initialActivity, stats: sessionStatsRef.current || null });
        if (!run) {
            try { if (channel && typeof channel.releaseChatLock === 'function') channel.releaseChatLock(sid); } catch (e) { /* ignore */ }
            setBusy(false);
            setActivity(null);
            return false;
        }

        // 侧栏立刻出现新会话（带兜底标题）
        refreshMetas();
        if (!hadMessages) {
            // 首条消息：先让侧栏拿到最新会话记录，再异步请求模型命名
            setTimeout(() => { refreshMetas(); }, 60);
            autoName(sid, fallbackSource);
        }

        const patchMessages = updater => {
            updateSessionRun(sid, r => {
                try { r.messages = updater(Array.isArray(r.messages) ? r.messages : []); } catch (e) { /* ignore */ }
            });
        };
        // 工具执行完成（tool-result）后先保留运行态，等下一步模型请求真正开始
        // （step-start，模型收到工具结果）时再统一切换为完成/失败，避免转圈提前结束。
        const settleToolMessages = options => {
            const opts = options || {};
            patchMessages(list => {
                let changed = false;
                const next = list.map(m => {
                    if (!m || m.role !== 'tool') return m;
                    if (m.resultPending) {
                        changed = true;
                        return {
                            ...m,
                            status: m.resultOk ? 'done' : 'error',
                            resultPending: false
                        };
                    }
                    if (opts.forceFinish && m.status === 'running') {
                        changed = true;
                        return {
                            ...m,
                            status: 'error',
                            code: m.code || (opts.aborted ? 'E_CANCELLED' : ''),
                            errorMessage: m.errorMessage || (opts.aborted ? '已停止生成' : '工具未返回结果')
                        };
                    }
                    return m;
                });
                return changed ? next : list;
            });
        };

        let assistantId = firstAssistant.id;
        // 当前助手气泡的实时草稿：用于中止时把已生成的部分内容补写进会话
        let draft = { content: '', reasoning: '', reasoningStartedAt: 0 };
        let stepNum = 1;
        // R10：消息操作栏元信息（最后字符时间 / 本轮用量 / 模型）
        let lastTextAt = 0;
        let turnProvider = '';
        let turnModel = '';
        let turnUsage = null;
        let lastStepUsage = null;
        // R17：当前工作阶段去重键，避免流式分片每个 token 都触发一次状态更新
        let activityKey = 'thinking:1:';

        const setRunActivity = (phase, extra = {}) => {
            const step = Number(extra.step) || stepNum || 1;
            const toolCapability = extra.toolCapability || '';
            const key = `${phase}:${step}:${toolCapability}:${extra.toolOk === false ? 'err' : ''}`;
            if (key === activityKey) return;
            activityKey = key;
            const phaseStartedAt = Date.now();
            updateSessionRun(sid, r => {
                const prev = r.activity && typeof r.activity === 'object' ? r.activity : {};
                r.activity = {
                    ...prev,
                    ...extra,
                    phase,
                    step,
                    startedAt: prev.startedAt || turnStartedAt,
                    phaseStartedAt
                };
            });
        };

        const patchAssistant = (id, updater) => {
            if (!id) return;
            patchMessages(list => list.map(m => (m.id === id && m.role === 'assistant' ? updater(m) : m)));
        };
        const closeAssistant = () => {
            if (!assistantId) return;
            const target = assistantId;
            const now = Date.now();
            // 仅用于工具调用的步骤可能没有正文/思考：不要把空气泡留在消息流里
            if (!draft.content && !draft.reasoning) {
                patchMessages(list => list.filter(m => !(m.id === target && m.role === 'assistant' && !m.content && !m.reasoning)));
                assistantId = null;
                draft = { content: '', reasoning: '', reasoningStartedAt: 0 };
                lastTextAt = 0;
                lastStepUsage = null;
                return;
            }
            const finishedAt = lastTextAt || now;
            patchAssistant(target, m => ({
                ...m,
                pending: false,
                reasoningDone: true,
                thinkingActive: false,
                finishedAt: m.finishedAt || finishedAt,
                ...((m.model || turnModel) ? { model: m.model || turnModel } : {}),
                ...((m.provider || turnProvider) ? { provider: m.provider || turnProvider } : {}),
                ...(!m.usage && (lastStepUsage || turnUsage) ? { usage: m.usage || lastStepUsage || turnUsage } : {}),
                ...(m.reasoning && !m.thinkMs
                    ? { thinkMs: Math.max(1, Math.round((now - (m.startedAt || m.reasoningStartedAt || now)) / 1000)) }
                    : {})
            }));
            assistantId = null;
            draft = { content: '', reasoning: '', reasoningStartedAt: 0 };
            lastTextAt = 0;
            lastStepUsage = null;
        };

        // 后台运行：Promise 存进 registry，切换会话/页面/关闭窗口都不中止；仅 stop() 中止当前会话
        const pluginSettings = loadPluginSettings();
        run.promise = (async () => {
            try {
                for await (const chunk of currentStack.runtime.chat({
                    sessionId: sid,
                    text: finalText,
                    ...(finalContentParts ? { contentParts: finalContentParts } : {}),
                    ...(persistedAtts.length > 0 ? { attachments: persistedAtts } : {}),
                    ...(reasoningEffort ? { reasoningEffort } : {}),
                    ...(selection ? { selection } : {}),
                    chatMode,
                    maxSteps: pluginSettings.loopMaxSteps,
                    maxToolRepeat: pluginSettings.toolRepeatLimit,
                    signal: controller.signal
                })) {
                    if (controller.signal.aborted) break;
                    if (!chunk || typeof chunk !== 'object') continue;
                    if (chunk.provider) turnProvider = String(chunk.provider);
                    if (chunk.model) turnModel = String(chunk.model);
                    if (chunk.type === 'step-start') {
                        if (chunk.step && chunk.step > 0) stepNum = chunk.step;
                        // 上一步工具的结果此刻才真正交给模型：结束工具转圈。
                        settleToolMessages();
                        if (!assistantId) {
                            const fresh = {
                                id: uid('a'),
                                role: 'assistant',
                                content: '',
                                reasoning: '',
                                pending: true,
                                reasoningDone: false,
                                thinkingActive: true,
                                startedAt: Date.now(),
                                step: chunk.step || stepNum
                            };
                            assistantId = fresh.id;
                            lastTextAt = 0;
                            draft = { content: '', reasoning: '', reasoningStartedAt: 0 };
                            patchMessages(list => [...list, fresh]);
                        } else {
                            const target = assistantId;
                            patchAssistant(target, m => ({
                                ...m,
                                pending: true,
                                reasoningDone: false,
                                thinkingActive: true,
                                startedAt: m.startedAt || Date.now()
                            }));
                        }
                        setRunActivity('thinking', { step: chunk.step || stepNum });
                    } else if (chunk.type === 'reasoning' && chunk.delta) {
                        if (!assistantId) {
                            const fresh = { id: uid('a'), role: 'assistant', content: '', reasoning: '', pending: true, reasoningDone: false, thinkingActive: true, startedAt: Date.now(), step: chunk.step || stepNum };
                            assistantId = fresh.id;
                            lastTextAt = 0;
                            draft = { content: '', reasoning: '', reasoningStartedAt: 0 };
                            patchMessages(list => [...list, fresh]);
                        }
                        setRunActivity('reasoning', { step: chunk.step || stepNum });
                        const target = assistantId;
                        if (!draft.reasoningStartedAt) draft.reasoningStartedAt = Date.now();
                        draft.reasoning += chunk.delta;
                        patchAssistant(target, m => ({
                            ...m,
                            reasoning: (m.reasoning || '') + chunk.delta,
                            reasoningStartedAt: m.reasoningStartedAt || draft.reasoningStartedAt
                        }));
                    } else if (chunk.type === 'text' && chunk.delta) {
                        if (chunk.step && chunk.step !== stepNum) {
                            // reasoning 分片不带 step，会先于 text 创建当前 step 的气泡；
                            // 若该气泡还只有思考没有正文，直接沿用，避免「思考」和「正文」被拆成两个气泡。
                            if (assistantId && !draft.content) {
                                stepNum = chunk.step;
                            } else {
                                closeAssistant();
                                stepNum = chunk.step;
                            }
                        }
                        if (!assistantId) {
                            const fresh = { id: uid('a'), role: 'assistant', content: '', reasoning: '', pending: true, reasoningDone: true, thinkingActive: false, startedAt: Date.now() };
                            assistantId = fresh.id;
                            lastTextAt = 0;
                            draft = { content: '', reasoning: '', reasoningStartedAt: 0 };
                            patchMessages(list => [...list, fresh]);
                        }
                        const target = assistantId;
                        draft.content += chunk.delta;
                        lastTextAt = Date.now();
                        setRunActivity('generating', { step: stepNum });
                        patchAssistant(target, m => {
                            const next = {
                                ...m,
                                content: (m.content || '') + chunk.delta,
                                ...((m.model || turnModel) ? { model: m.model || turnModel } : {}),
                                ...((m.provider || turnProvider) ? { provider: m.provider || turnProvider } : {})
                            };
                            next.thinkingActive = false;
                            if (!m.reasoningDone) {
                                next.reasoningDone = true;
                                if (m.reasoning && !m.thinkMs) {
                                    next.thinkMs = Math.max(1, Math.round((Date.now() - (m.startedAt || Date.now())) / 1000));
                                }
                            }
                            return next;
                        });
                    } else if (chunk.type === 'tool-start') {
                        closeAssistant();
                        const call = chunk.toolCall || {};
                        if (chunk.step) stepNum = chunk.step;
                        setRunActivity('tool', {
                            step: chunk.step || stepNum,
                            toolCapability: chunk.capability || call.name || '',
                            toolName: call.name || ''
                        });
                        patchMessages(list => [...list, {
                            id: uid('t'),
                            role: 'tool',
                            toolCallId: call.id || '',
                            name: chunk.capability || call.name || 'tool',
                            args: call.arguments || '',
                            status: 'running',
                            startedAt: Date.now(),
                            step: chunk.step || stepNum
                        }]);
                    } else if (chunk.type === 'tool-result') {
                        const tc = chunk.toolCall || {};
                        const doneAt = Date.now();
                        patchMessages(list => list.map(m => {
                            if (m.role !== 'tool') return m;
                            const matched = tc.id
                                ? m.toolCallId === tc.id
                                : (m.status === 'running' && m.name === tc.capability);
                            if (!matched) return m;
                            return {
                                ...m,
                                // 工具已执行完，但模型尚未收到结果：先不结束转圈，
                                // 等下一个 step-start（模型真正开始接收工具结果）时再切换为完成/失败。
                                resultPending: true,
                                resultOk: !!tc.ok,
                                rawResult: chunk.result,
                                resultText: summarizeResult(chunk.result),
                                code: tc.error ? tc.error.code || '' : '',
                                errorMessage: tc.error ? tc.error.message || '' : '',
                                durationMs: m.startedAt ? doneAt - m.startedAt : 0
                            };
                        }));
                        // 工具执行完不代表工作流结束：切到“整理结果/准备下一步”，直到下一个 step-start 或整轮结束
                        setRunActivity('after-tool', {
                            step: chunk.step || stepNum,
                            toolCapability: tc.capability || '',
                            toolName: tc.name || '',
                            toolOk: !!tc.ok
                        });
                    } else if (chunk.type === 'ui' && chunk.ui) {
                        patchMessages(list => [...list, {
                            id: uid('ui'),
                            role: 'ui',
                            component: chunk.ui,
                            result: null,
                            busyActionId: null,
                            pendingConfirm: null
                        }]);
                    } else if (chunk.type === 'usage') {
                        const stepUsage = normalizeTokenUsage(chunk.usage);
                        if (stepUsage) {
                            lastStepUsage = stepUsage;
                            if (assistantId) {
                                patchAssistant(assistantId, m => ({
                                    ...m,
                                    usage: stepUsage,
                                    ...((m.model || turnModel) ? { model: m.model || turnModel } : {}),
                                    ...((m.provider || turnProvider) ? { provider: m.provider || turnProvider } : {})
                                }));
                            }
                        }
                        const usage = currentStack.meter ? currentStack.meter.getSessionUsage() : null;
                        if (usage) updateSessionRun(sid, r => { r.usage = usage; });
                    } else if (chunk.type === 'done') {
                        settleToolMessages();
                        const total = normalizeTokenUsage(chunk.usage);
                        if (total) turnUsage = total;
                        if (chunk.stats) updateSessionRun(sid, r => { r.stats = chunk.stats; });
                        if (assistantId) {
                            patchAssistant(assistantId, m => ({
                                ...m,
                                ...(!m.usage && (lastStepUsage || turnUsage) ? { usage: lastStepUsage || turnUsage } : {}),
                                ...((m.model || turnModel) ? { model: m.model || turnModel } : {}),
                                ...((m.provider || turnProvider) ? { provider: m.provider || turnProvider } : {})
                            }));
                        }
                    } else if (chunk.type === 'error') {
                        // 用户主动停止导致的取消不是错误，不弹红色错误条
                        const cancelled = chunk.error && chunk.error.code === 'E_CANCELLED';
                        if (!cancelled && !controller.signal.aborted) {
                            const normalized = normalizeError(chunk.error, 'MODEL_REQUEST_FAILED');
                            updateSessionRun(sid, r => { r.error = normalized; });
                        }
                    } else if (chunk.type === 'notice') {
                        const message = chunk.message || chunk.code || '';
                        updateSessionRun(sid, r => { r.notice = message; });
                    }
                }
            } catch (err) {
                if (!controller.signal.aborted) {
                    const normalized = normalizeError(err, 'MODEL_STREAM_FAILED');
                    updateSessionRun(sid, r => { r.error = normalized; });
                }
            } finally {
                const aborted = controller.signal.aborted;
                settleToolMessages({ forceFinish: true, aborted });
                if (aborted && (draft.content || draft.reasoning) && !run.deleted) {
                    // 中止时把未落盘的部分回复补进会话，刷新/切回后仍能看到
                    try {
                        const live = currentStack.kernel.getSession(sid);
                        if (live && Array.isArray(live.messages)) {
                            live.messages.push(stripMessageForSession({
                                content: draft.content,
                                reasoning: draft.reasoning,
                                finishedAt: lastTextAt || Date.now(),
                                usage: lastStepUsage || turnUsage || undefined,
                                provider: turnProvider,
                                model: turnModel
                            }));
                            live.updatedAt = Date.now();
                            if (currentStack.persistence && typeof currentStack.persistence.scheduleSave === 'function') {
                                currentStack.persistence.scheduleSave(sid);
                            }
                        }
                    } catch (e) { /* ignore */ }
                }
                if (assistantId) {
                    const target = assistantId;
                    const now = Date.now();
                    patchAssistant(target, m => ({
                        ...m,
                        pending: false,
                        reasoningDone: !!m.reasoning,
                        thinkingActive: false,
                        finishedAt: m.finishedAt || lastTextAt || now,
                        ...(!m.usage && (lastStepUsage || turnUsage) ? { usage: m.usage || lastStepUsage || turnUsage } : {}),
                        ...((m.model || turnModel) ? { model: m.model || turnModel } : {}),
                        ...((m.provider || turnProvider) ? { provider: m.provider || turnProvider } : {}),
                        ...(aborted ? { stopped: true } : {}),
                        ...(m.reasoning && !m.thinkMs
                            ? { thinkMs: Math.max(1, Math.round((now - (m.startedAt || m.reasoningStartedAt || now)) / 1000)) }
                            : {})
                    }));
                }
                if (channel && typeof channel.releaseChatLock === 'function') {
                    try { channel.releaseChatLock(sid); } catch (e) { /* TTL 自动过期 */ }
                }
                const meterRes = currentStack.meter && typeof currentStack.meter.getSessionUsage === 'function'
                    ? currentStack.meter.getSessionUsage(sid)
                    : null;
                const usage = meterRes || run.usage || (currentStack.meter ? currentStack.meter.getSessionUsage() : null);
                let finalStats = run.stats || null;
                if (currentStack.kernel && !run.deleted) {
                    try {
                        const liveSession = currentStack.kernel.getSession(sid);
                        if (liveSession) {
                            if (usage) liveSession.usage = {...usage};
                            if (liveSession.stats) finalStats = liveSession.stats;
                        }
                    } catch (e) { /* ignore */ }
                }
                if (activeIdRef.current === sid && finalStats) {
                    try { setSessionStats(finalStats); } catch (e) { /* ignore */ }
                }
                finishSessionRun(sid, { usage, stats: finalStats, deleted: !!run.deleted, activity: null });
                if (activeIdRef.current === sid) updatePeerBusy(sid);
                if (!run.deleted && mountedRef.current) {
                    try { await refreshMetas(); } catch (e) { /* ignore */ }
                }
            }
        })();

        return true;
    }, [autoName, maxTitle, referenced, refreshMetas, resolveWorkspaceForSession, updatePeerBusy]);

    const stop = useCallback(() => {
        const run = activeIdRef.current ? getSessionRun(activeIdRef.current) : null;
        if (run && run.controller) {
            try { run.controller.abort(); } catch (e) { /* ignore */ }
        }
    }, []);

    /** 修改并重发用户消息：截断该条及之后的对话，再按新文本重新发送 */
    const editAndResend = useCallback(async (messageId, rawText) => {
        const currentStack = stackRef.current;
        const sid = activeIdRef.current;
        const text = String(rawText == null ? '' : rawText).trim();
        if (!currentStack || !sid || !readyRef.current || !text || hasSessionRun(sid)) return false;
        const view = Array.isArray(messagesRef.current) ? messagesRef.current : [];
        const targetIndex = view.findIndex(m => m && m.id === messageId && m.role === 'user');
        if (targetIndex < 0) return false;
        const target = view[targetIndex];
        let ordinal = 0;
        for (let i = 0; i <= targetIndex; i += 1) {
            if (view[i] && view[i].role === 'user') ordinal += 1;
        }
        let session = null;
        try { session = currentStack.kernel.getSession(sid); } catch (e) { session = null; }
        if (!session && currentStack.persistence && typeof currentStack.persistence.loadSession === 'function') {
            try { session = await currentStack.persistence.loadSession(sid); } catch (e) { session = null; }
            if (session && currentStack.kernel && currentStack.kernel.sessions) {
                currentStack.kernel.sessions.set(sid, session);
            }
        }
        if (!session) return false;
        const kernelMessages = Array.isArray(session.messages) ? session.messages : [];
        let seen = 0;
        let cutoff = -1;
        for (let i = 0; i < kernelMessages.length; i += 1) {
            if (kernelMessages[i] && kernelMessages[i].role === 'user') {
                seen += 1;
                if (seen === ordinal) { cutoff = i; break; }
            }
        }
        if (cutoff < 0) return false;
        const prevMessages = session.messages;
        const prevTurns = Array.isArray(session.turns) ? session.turns.slice() : [];
        session.messages = kernelMessages.slice(0, cutoff);
        session.turns = prevTurns.slice(0, Math.max(0, ordinal - 1));
        session.updatedAt = Date.now();
        let ok = false;
        const attachments = Array.isArray(target.attachments) ? target.attachments.slice() : [];
        try {
            ok = await send(text, { attachments, chatMode: chatModeRef.current });
        } catch (e) {
            ok = false;
        }
        if (!ok) {
            // 发送被拦截时恢复原会话，避免消息丢失
            session.messages = prevMessages;
            session.turns = prevTurns;
        }
        return ok;
    }, [send]);

    /* ── 生成式 UI 事件回传 ─────────────────────────────── */

    const dispatchUIAction = useCallback(async (messageId, component, actionId, values, options = {}) => {
        const currentStack = stackRef.current;
        if (!currentStack || !component) return;
        setMessages(current => current.map(message => (
            message.id === messageId ? { ...message, busyActionId: actionId, pendingConfirm: null } : message
        )));
        let result;
        try {
            result = await currentStack.runtime.dispatchUIEvent({
                component,
                componentId: component.id,
                actionId,
                values,
                sessionId: activeIdRef.current || '',
                baseRev: currentStack.kernel.getRevision(),
                ...(options.confirm ? { confirm: async () => true } : {})
            });
        } catch (err) {
            result = { ok: false, error: normalizeError(err, 'INTERNAL') };
        }
        if (result && result.ok && result.kind === 'prompt' && typeof result.prompt === 'string') {
            setMessages(current => current.map(message => (
                message.id === messageId ? { ...message, busyActionId: null, result } : message
            )));
            send(result.prompt, { chatMode: chatModeRef.current });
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
    }, [send]);

    const cancelPendingConfirm = useCallback(messageId => {
        setMessages(current => current.map(item => (
            item.id === messageId ? { ...item, pendingConfirm: null, result: null } : item
        )));
    }, []);

    /* ── 询问卡片（ui.ask）：提交回答 / 取消回答 ───────────── */
    const answerAsk = useCallback(async (message, payload = {}) => {
        const currentStack = stackRef.current;
        if (!currentStack || !currentStack.runtime || typeof currentStack.runtime.resolveAsk !== 'function') {
            return {ok: false, error: {code: 'E_HOST_UNAVAILABLE', message: 'Agent 尚未就绪'}};
        }
        try {
            const result = currentStack.runtime.resolveAsk({
                sessionId: activeIdRef.current || '',
                toolCallId: (message && message.toolCallId) || '',
                cancelled: !!(payload && payload.cancelled),
                answers: payload && Array.isArray(payload.answers) ? payload.answers : []
            });
            return result && typeof result === 'object'
                ? result
                : {ok: false, error: {code: 'E_INTERNAL', message: '提交失败'}};
        } catch (error) {
            return {
                ok: false,
                error: {
                    code: error && error.code ? error.code : 'E_INTERNAL',
                    message: error && error.message ? error.message : String(error)
                }
            };
        }
    }, []);

    /* ── 功能卡片（skycard）：执行编辑器 API 动作 / 打开设置定位 ───────── */

    const invokeEditorAction = useCallback(async (actionId, params = {}) => {
        const currentStack = stackRef.current;
        if (!currentStack) {
            return {ok: false, error: {code: 'E_HOST_UNAVAILABLE', message: 'Agent 尚未就绪'}};
        }
        try {
            const result = await currentStack.kernel.invoke(
                'editor.invoke',
                {actionId, params: params && typeof params === 'object' ? params : {}},
                {
                    sessionId: activeIdRef.current || '',
                    baseRev: currentStack.kernel.getRevision()
                }
            );
            if (result && result.ok) return {ok: true, data: result.data, revision: result.revision};
            return {
                ok: false,
                error: result && result.error ? result.error : {code: 'E_EDITOR_ACTION_FAILED', message: '执行失败'}
            };
        } catch (error) {
            return {
                ok: false,
                error: {
                    code: error && error.code ? error.code : 'E_EDITOR_ACTION_FAILED',
                    message: error && error.message ? error.message : String(error)
                }
            };
        }
    }, []);

    const openEditorSettings = useCallback(async ({tab = 'theme', anchor = ''} = {}) => {
        const currentStack = stackRef.current;
        if (!currentStack) {
            return {ok: false, error: {code: 'E_HOST_UNAVAILABLE', message: 'Agent 尚未就绪'}};
        }
        try {
            const result = await currentStack.kernel.invoke(
                'editor.openSettings',
                {tab: tab || 'theme', ...(anchor ? {anchor} : {})},
                {sessionId: activeIdRef.current || ''}
            );
            if (result && result.ok) return {ok: true, data: result.data};
            return {
                ok: false,
                error: result && result.error ? result.error : {code: 'E_EDITOR_ACTION_FAILED', message: '打开设置失败'}
            };
        } catch (error) {
            return {
                ok: false,
                error: {
                    code: error && error.code ? error.code : 'E_EDITOR_ACTION_FAILED',
                    message: error && error.message ? error.message : String(error)
                }
            };
        }
    }, []);

    const resolveEditorAction = useCallback(actionId => {
        const currentStack = stackRef.current;
        const host = currentStack && currentStack.kernel && currentStack.kernel.host;
        const editor = host && host.editor;
        if (!editor || typeof editor.getAction !== 'function' || !actionId) return null;
        try {
            return editor.getAction(actionId) || null;
        } catch (error) {
            return null;
        }
    }, []);

    const clearError = useCallback(() => setError(null), []);
    const clearNotice = useCallback(() => setNotice(''), []);

    return useMemo(() => ({
        metas,
        activeId,
        messages,
        busy,
        activity,
        ready,
        error,
        notice,
        usage,
        sessionStats,
        referenced,
        peerBusy,
        peerCount,
        remoteRevision,
        modelInfo,
        // R8：工作区项目 / 权限 / 后台运行
        workspaceState,
        draftProjectId,
        openProjectsState,
        permissionMode,
        runningIds,
        // actions
        openSession,
        newDraft,
        startDraftSession,
        discardDraftSession,
        bootstrap,
        deleteSession,
        renameSession,
        togglePinSession,
        toggleArchiveSession,
        restoreArchivedSession,
        forkSession,
        forkSessionFromMessage,
        editAndResend,
        toggleReference,
        listWorkspaceFiles,
        refreshMetas,
        refreshModels,
        selectModel,
        send,
        stop,
        dispatchUIAction,
        cancelPendingConfirm,
        answerAsk,
        invokeEditorAction,
        openEditorSettings,
        resolveEditorAction,
        clearError,
        clearNotice,
        selectWorkspaceProject,
        assignActiveSessionProject,
        saveWorkspaceProject,
        removeWorkspaceProject,
        setPermissionMode
    }), [
        metas, activeId, messages, busy, activity, ready, error, notice, usage, referenced,
        peerBusy, peerCount, remoteRevision, modelInfo,
        workspaceState, draftProjectId, openProjectsState, permissionMode, runningIds,
        openSession, newDraft, startDraftSession, discardDraftSession, bootstrap, deleteSession, renameSession, togglePinSession, toggleArchiveSession, restoreArchivedSession, forkSession,
        forkSessionFromMessage, editAndResend,
        toggleReference, listWorkspaceFiles, refreshMetas, refreshModels, selectModel,
        send, stop, dispatchUIAction, cancelPendingConfirm, answerAsk, clearError, clearNotice,
        selectWorkspaceProject, assignActiveSessionProject, saveWorkspaceProject,
        removeWorkspaceProject, setPermissionMode
    ]);
}