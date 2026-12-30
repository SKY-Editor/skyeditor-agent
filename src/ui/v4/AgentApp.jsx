/**
 * SKY Agent v4 UI — 根壳 AgentApp（v3 会话内核全面替换旧版会话）
 * 布局：左侧栏（展开 Sidebar / 折叠 Rail）+ 主区（header + 对话/页面 + Composer）+ 右侧面板（工作区 / 附件）。
 * 会话唯一真源：window.__SKY_AGENT_V3__.stack（kernel + sessionStore + runtime），控制器见 useV3Sessions.js。
 * 首页 / 新会话 = 同一个欢迎页（DSH 官方形态）：发送即新建 v3 会话；侧栏会话来自 v3 持久化（含旧版迁移的 legacy-* 会话）。
 */
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { t } from '../../i18n/index.js';
import { readAttachment, MAX_FILES } from '../attachments.js';
import {
    loadAgentState, saveAgent, saveFlags, saveTypo, DEFAULT_TYPO, normalizeTypo
} from '../storage.js';
import { Icon, currentUserName } from './primitives.jsx';
import { Sidebar, Rail } from './Sidebar.jsx';
import Composer from './Composer.jsx';
import ChatThread from './ChatThread.jsx';
import SessionStatusBar from './SessionStatusBar.jsx';
import RightPanel from './RightPanel.jsx';
import SettingsDialog from './SettingsDialog.jsx';
import PluginsPage from './PluginsPage.jsx';
import { syncPluginCapabilities } from './pluginHost.js';
import { HomeScreen, NewChatScreen, PickerPage, RestoreTip, LoadingPane } from './Screens.jsx';
import WorkspaceProjectDialog, { WorkspaceProjectDeleteDialog } from './WorkspaceProjectDialog.jsx';
import AccountConsentDialog from './AccountConsentDialog.jsx';
import { useAgentAccount } from './agentAccount.js';
import { getScratchBindingStatus, getAgentProjectById } from './agentProjects.js';
import useV3Sessions, { useAgentStack } from './useV3Sessions.js';
import { loadReasoningPrefs, saveReasoningPrefs, selectReasoningLevel } from './reasoningPrefs.js';
import { loadChatMode, saveChatMode, normalizeChatMode } from '../../v3/shared/chatModes.js';
import './theme.css';

const SIDEBAR_KEY = 'skyeditor-agent-sidebar-collapsed-v1';

// 不再使用模块级 BOOT_STATE 缓存：关闭再打开 Agent 窗口会重新挂载 AgentApp，
// 旧缓存会用首次加载的旧设置覆盖用户之后保存的设置（默认启动页「修改后不保存」的根因）。
// 每次挂载都直接从本地存储读取最新状态。
function loadCollapsed() {
    try {
        return localStorage.getItem(SIDEBAR_KEY) === '1';
    } catch (e) {
        return false;
    }
}
function saveCollapsed(v) {
    try {
        localStorage.setItem(SIDEBAR_KEY, v ? '1' : '0');
    } catch (e) {
        /* 隐私模式忽略 */
    }
}

/** 已引用工作区文件 chips（位于输入框上方） */
function ReferenceBar({ referenced, onRemove }) {
    if (!Array.isArray(referenced) || referenced.length === 0) return null;
    return (
        <div className="sag-v3-refs" data-testid="sag-refs">
            <span>已引用 {referenced.length} 个工作区文件：</span>
            {referenced.map(item => (
                <span key={item.path} className="sag-ref-chip" title={item.path}>
                    {item.name}
                    <button
                        type="button"
                        aria-label={`移除 ${item.name}`}
                        onClick={() => { if (onRemove) onRemove(item); }}
                    >
                        <Icon name="close" size={10} />
                    </button>
                </span>
            ))}
        </div>
    );
}

export default function AgentApp({ projectTitle, accountBridge }) {
    const bootRef = useRef(null);
    if (!bootRef.current) bootRef.current = loadAgentState();
    const boot = bootRef.current;
    const account = useAgentAccount(accountBridge);
    const [agent, setAgentState] = useState(boot.agent);
    const [typo, setTypoState] = useState(boot.typo);
    const [inputFlags, setInputFlags] = useState(boot.flags);
    const agentRef = useRef(boot.agent);
    const typoRef = useRef(boot.typo);
    // 设置修改立即写入 localStorage（不只依赖渲染后的 effect），
    // 关闭窗口/重新挂载/刷新都能读回最新值；函数式更新基于 ref 避免同帧连续修改互相覆盖
    const setAgent = useCallback(next => {
        const value = typeof next === 'function' ? next(agentRef.current) : next;
        agentRef.current = value;
        saveAgent(value);
        setAgentState(value);
    }, []);
    const setTypo = useCallback(next => {
        const value = normalizeTypo(typeof next === 'function' ? next(typoRef.current) : next);
        typoRef.current = value;
        saveTypo(value);
        setTypoState(value);
    }, []);
    const resetTypo = useCallback(() => {
        setTypo({ ...DEFAULT_TYPO });
    }, [setTypo]);
    const inputFlagsRef = useRef(inputFlags);
    const [reasoningPrefs, setReasoningPrefs] = useState(() => loadReasoningPrefs());
    // R28：对话模式（默认模式 / 创造模式），持久化在本地，随每次发送传给 AgentRuntime
    const [chatMode, setChatModeState] = useState(() => loadChatMode());
    const handleChangeChatMode = useCallback(next => {
        const value = normalizeChatMode(next);
        saveChatMode(value);
        setChatModeState(value);
    }, []);

    const stack = useAgentStack();
    const chat = useV3Sessions(stack);
    const {
        metas, activeId, messages, busy, ready, error, notice, usage, sessionStats,
        referenced, peerBusy, peerCount, remoteRevision, modelInfo,
        workspaceState, draftProjectId, openProjectsState, permissionMode, runningIds,
        openSession, newDraft, startDraftSession, discardDraftSession, bootstrap, deleteSession, renameSession, togglePinSession, toggleArchiveSession, restoreArchivedSession, forkSession,
        forkSessionFromMessage, editAndResend,
        toggleReference, listWorkspaceFiles, refreshModels, selectModel,
        send: sendV3, stop, dispatchUIAction, cancelPendingConfirm, answerAsk,
        invokeEditorAction, openEditorSettings, resolveEditorAction, clearError,
        selectWorkspaceProject, assignActiveSessionProject, saveWorkspaceProject,
        removeWorkspaceProject, setPermissionMode
    } = chat;

    /* ── R16：全局轻提示（归档提示 / 撤销归档 / 删除完成） ───── */
    const [toast, setToast] = useState(null);
    const toastTimerRef = useRef(null);
    const toastSeqRef = useRef(0);
    const showToast = useCallback(options => {
        if (!options || !options.message) return;
        if (toastTimerRef.current) {
            clearTimeout(toastTimerRef.current);
            toastTimerRef.current = null;
        }
        const id = ++toastSeqRef.current;
        const duration = typeof options.duration === 'number' ? options.duration : 3200;
        setToast({ ...options, id });
        toastTimerRef.current = setTimeout(() => {
            setToast(prev => (prev && prev.id === id ? null : prev));
            toastTimerRef.current = null;
        }, duration);
    }, []);
    const dismissToast = useCallback(() => {
        if (toastTimerRef.current) {
            clearTimeout(toastTimerRef.current);
            toastTimerRef.current = null;
        }
        setToast(null);
    }, []);
    useEffect(() => () => {
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    }, []);

    // R46：启动时把宿主已启用的第三方插件工具同步进 Kernel（桌面版；浏览器无宿主时为空操作）
    useEffect(() => {
        let cancelled = false;
        syncPluginCapabilities().then(result => {
            if (cancelled) return;
            if (result && result.ok && result.tools > 0 && typeof console !== 'undefined') {
                console.info(`[sky-agent] 已加载 ${result.tools} 个第三方插件工具`);
            }
        }).catch(() => {});
        return () => { cancelled = true; };
    }, []);

    /* ── R13：当前模型的推理等级（序列化到 localStorage，按模型记住选择） ── */
    const currentReasoningLevels = useMemo(
        () => (modelInfo && Array.isArray(modelInfo.reasoningLevels) ? modelInfo.reasoningLevels : []),
        [modelInfo]
    );
    const selectedReasoning = useMemo(
        () => selectReasoningLevel(currentReasoningLevels, reasoningPrefs, modelInfo.current || '', undefined),
        [currentReasoningLevels, reasoningPrefs, modelInfo.current]
    );
    const handleSelectReasoningLevel = useCallback(level => {
        const ref = modelInfo.current || '';
        if (!ref) return;
        setReasoningPrefs(prev => {
            const next = { ...prev, [ref]: typeof level === 'string' ? level : '' };
            saveReasoningPrefs(next);
            return next;
        });
    }, [modelInfo.current]);

    /* ── R8：Agent 工作区项目 / 绑定状态 / 项目对话框 ─────── */
    const [projectDialog, setProjectDialog] = useState(null); // { mode: 'create' | 'edit', projectId? }
    const workspaceProjects = workspaceState && Array.isArray(workspaceState.projects) ? workspaceState.projects : [];
    // 已有会话（activeId）只认该会话自身的有效项目归属，无归属时为 null；
    // 新建草稿才使用明确选中的项目。不再回退到 projects[0]，避免凭空出现「默认项目」
    const activeProject = useMemo(() => {
        if (activeId) {
            const sessionMeta = (Array.isArray(metas) ? metas : []).find(item => item && item.id === activeId) || null;
            const targetId = sessionMeta
                ? (sessionMeta.workspaceProjectId || '')
                : (draftProjectId || (workspaceState && workspaceState.activeProjectId) || '');
            return getAgentProjectById(workspaceState, targetId) || null;
        }
        const targetId = draftProjectId || (workspaceState && workspaceState.activeProjectId) || '';
        return getAgentProjectById(workspaceState, targetId) || null;
    }, [workspaceState, draftProjectId, activeId, metas]);
    const bindingStatus = useMemo(
        () => getScratchBindingStatus(activeProject, openProjectsState),
        [activeProject, openProjectsState]
    );
    // 项目创建/选择后，清除「必须先有项目」的错误提示
    useEffect(() => {
        if (error && error.code === 'E_WORKSPACE_PROJECT_REQUIRED' && activeProject && typeof clearError === 'function') {
            clearError();
        }
    }, [error, activeProject, clearError]);
    const dialogProject = projectDialog && (projectDialog.mode === 'edit' || projectDialog.mode === 'delete')
        ? getAgentProjectById(workspaceState, projectDialog.projectId)
        : null;

    const handleSelectWorkspaceProject = useCallback(async projectId => {
        if (!projectId) return;
        if (activeId) await assignActiveSessionProject(projectId);
        else selectWorkspaceProject(projectId);
    }, [activeId, assignActiveSessionProject, selectWorkspaceProject]);

    const handleActivateBoundProject = useCallback(bound => {
        if (!bound || !bound.id) return;
        const editor = stack && stack.kernel && stack.kernel.host && stack.kernel.host.editor;
        if (editor && typeof editor.activateProject === 'function') {
            try { editor.activateProject(bound.id); } catch (e) { /* ignore */ }
        }
    }, [stack]);

    const handleOpenEditProject = useCallback(projectId => {
        const target = projectId || (activeProject && activeProject.id);
        if (!target) return;
        setProjectDialog({ mode: 'edit', projectId: target });
    }, [activeProject]);

    /* ── 页面与启动策略 ─────────────────────────────────── */
    // 'home' | 'chat' | 'picker' | 'plugins'（模型配置已迁入设置弹窗「模型」页签）
    const [page, setPage] = useState('home');
    const [booted, setBooted] = useState(false);
    const bootedRef = useRef(false);
    const [restoreTip, setRestoreTip] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsFocus, setSettingsFocus] = useState(null);
    const [settingsTab, setSettingsTab] = useState('general');
    const openSettings = useCallback((tab = 'general', focus = null) => {
        setSettingsTab(tab);
        setSettingsFocus(focus);
        setSettingsOpen(true);
    }, []);
    const closeSettings = useCallback(() => {
        setSettingsOpen(false);
        setSettingsFocus(null);
    }, []);

    // 账号菜单里的「设置 Ctrl + ,」与编辑器通用快捷键一致
    useEffect(() => {
        const onKey = e => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === ',') {
                e.preventDefault();
                openSettings('general');
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [openSettings]);

    useEffect(() => {
        if (!ready || bootedRef.current) return undefined;
        bootedRef.current = true;
        let cancelled = false;
        (async () => {
            let result = { opened: null, picker: false, newchat: false };
            try {
                result = await bootstrap((agent && agent.startPage) || 'newchat');
            } catch (e) {
                result = { opened: null, picker: false, newchat: false };
            }
            if (cancelled) return;
            if (result && result.opened) {
                setPage('chat');
                setRestoreTip(true);
            } else if (result && result.picker) {
                setPage('picker');
            } else if (result && result.newchat) {
                setPage('newchat');
            } else {
                setPage('home');
            }
            setBooted(true);
        })();
        return () => { cancelled = true; };
        // 启动策略只在首次恢复完成时读取一次
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ready, bootstrap]);

    useEffect(() => {
        if (!restoreTip) return undefined;
        const timer = window.setTimeout(() => setRestoreTip(false), 9000);
        return () => window.clearTimeout(timer);
    }, [restoreTip]);

    const hydrating = !stack || !ready || !booted;

    /* ── 输入区状态 ─────────────────────────────────────── */
    const [input, setInput] = useState('');
    const [attachments, setAttachments] = useState([]);
    const [attachBusy, setAttachBusy] = useState(false);
    const [workspaceFiles, setWorkspaceFiles] = useState([]);
    const workspaceFilesRef = useRef(null);

    /* ── 侧栏 / 右侧面板 / 更多菜单 ─────────────────────── */
    const [collapsed, setCollapsed] = useState(loadCollapsed);
    const [moreOpen, setMoreOpen] = useState(false);
    const [attPanelOpen, setAttPanelOpen] = useState(false);
    const [attPanelTab, setAttPanelTab] = useState('tools');
    const [attPanelLeaving, setAttPanelLeaving] = useState(false);
    const attLeaveTimerRef = useRef(0);
    const [attFocus, setAttFocus] = useState(null);

    useEffect(() => { saveCollapsed(collapsed); }, [collapsed]);
    useEffect(() => { saveAgent(agent); }, [agent]);
    useEffect(() => { saveTypo(typo); }, [typo]);
    useEffect(() => {
        inputFlagsRef.current = inputFlags;
        saveFlags(inputFlags);
    }, [inputFlags]);

    // 进入首页 / 新建会话页 / 对话页时刷新当前模型列表（模型接入页保存后立即生效）
    useEffect(() => {
        if (page === 'home' || page === 'newchat' || page === 'chat') refreshModels();
    }, [page, refreshModels]);

    const openAttPanel = useCallback(tab => {
        window.clearTimeout(attLeaveTimerRef.current);
        setAttPanelLeaving(false);
        if (tab) setAttPanelTab(tab);
        setAttPanelOpen(true);
    }, []);
    const toggleAttPanel = useCallback(() => {
        window.clearTimeout(attLeaveTimerRef.current);
        if (attPanelLeaving) { setAttPanelLeaving(false); return; }
        if (!attPanelOpen) {
            // 顶栏 / 「更多」菜单打开右侧栏时总是回到工具首页（DSH 同款）
            setAttPanelTab('tools');
            setAttPanelOpen(true);
            return;
        }
        // 与 theme.css 中右侧栏收起动画时长（260ms）对齐，留出余量等宽度归零后再卸载面板
        setAttPanelLeaving(true);
        attLeaveTimerRef.current = window.setTimeout(() => {
            setAttPanelOpen(false);
            setAttPanelLeaving(false);
        }, 300);
    }, [attPanelOpen, attPanelLeaving]);
    useEffect(() => () => window.clearTimeout(attLeaveTimerRef.current), []);

    const closePanel = useCallback(() => {
        window.clearTimeout(attLeaveTimerRef.current);
        setAttPanelLeaving(false);
        setAttPanelOpen(false);
    }, []);

    useEffect(() => {
        if (!moreOpen) return undefined;
        const onDown = e => {
            const target = e.target;
            if (!target || !target.closest || !target.closest('.sag-header-actions')) setMoreOpen(false);
        };
        const onKey = e => {
            if (e.key === 'Escape') setMoreOpen(false);
        };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            window.removeEventListener('keydown', onKey);
        };
    }, [moreOpen]);

    const openHostPanel = useCallback(panel => {
        if (typeof document === 'undefined') return;
        document.dispatchEvent(new CustomEvent('sky-agent-open-panel', { detail: { panel } }));
    }, []);

    /* ── 页面导航 ───────────────────────────────────────── */
    const goHome = useCallback(() => {
        // 首页是独立的信息流页面：离开新会话时直接关闭未发送草稿；离开正式会话时取消侧栏选中
        const currentMeta = (metas || []).find(item => item && item.id === activeId) || null;
        if (currentMeta && currentMeta.isDraft && typeof discardDraftSession === 'function') {
            Promise.resolve(discardDraftSession()).catch(() => {});
        } else if (activeId) {
            newDraft();
        } else if (typeof discardDraftSession === 'function') {
            Promise.resolve(discardDraftSession()).catch(() => {});
        }
        setPage('home');
        closePanel();
    }, [metas, activeId, discardDraftSession, newDraft, closePanel]);

    // R26：直接新建 = 默认独立的空草稿会话，立即显示在侧栏「所有会话最上方」
    const newSession = useCallback(async () => {
        if (typeof startDraftSession === 'function') {
            await startDraftSession('');
        } else {
            newDraft();
        }
        setInput('');
        setAttachments([]);
        setRestoreTip(false);
        setPage('newchat');
        closePanel();
    }, [newDraft, startDraftSession, closePanel]);

    // R45：插件页「让 Agent 创建插件」→ 切到创造模式并打开新会话，预填创建意图
    const handleCreatePlugin = useCallback(async () => {
        handleChangeChatMode('creator');
        await newSession();
        setInput('帮我创建一个 SKYEditor 插件：');
    }, [handleChangeChatMode, newSession]);

    // 与侧栏顶部「新会话」按钮提示一致：Ctrl / Cmd + N 新建会话
    useEffect(() => {
        const onKey = e => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
            if (e.key !== 'n' && e.key !== 'N') return;
            e.preventDefault();
            newSession();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [newSession]);

    // 侧栏点击 Agent 工作区项目：切换到该项目的会话视图。
    // 若当前正在看某个会话，不静默把旧会话改归属，而是回到该项目的新建对话页。
    const handleSelectSidebarProject = useCallback(async projectId => {
        if (!projectId) return;
        if (activeId) {
            if (activeProject && activeProject.id === projectId) return;
            // R26：切换项目前先关闭当前未发送内容的空草稿
            if (typeof discardDraftSession === 'function') {
                await discardDraftSession();
            }
            newDraft();
            setInput('');
            setAttachments([]);
            setRestoreTip(false);
            closePanel();
            selectWorkspaceProject(projectId);
            setPage('newchat');
        } else {
            selectWorkspaceProject(projectId);
        }
    }, [activeId, activeProject, discardDraftSession, newDraft, closePanel, selectWorkspaceProject]);

    // R26：在指定工作区项目内新建 = 该项目的第一个空草稿会话，立即显示在侧栏该项目下
    const handleNewSessionInProject = useCallback(async projectId => {
        if (!projectId) return;
        if (!getAgentProjectById(workspaceState, projectId)) return;
        if (typeof startDraftSession === 'function') {
            await startDraftSession(projectId);
        } else {
            newDraft();
            selectWorkspaceProject(projectId);
        }
        setInput('');
        setAttachments([]);
        setRestoreTip(false);
        closePanel();
        setPage('newchat');
    }, [workspaceState, newDraft, startDraftSession, closePanel, selectWorkspaceProject]);

    const handleRenameWorkspaceProject = useCallback((projectId, name) => {
        const target = getAgentProjectById(workspaceState, projectId);
        if (!target) return;
        const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        if (!clean || clean === target.name) return;
        saveWorkspaceProject({ id: projectId, name: clean, scratchProject: target.scratchProject || null });
    }, [workspaceState, saveWorkspaceProject]);

    const handleRevealWorkspaceProject = useCallback(async projectId => {
        const target = getAgentProjectById(workspaceState, projectId);
        if (!target) return;
        const bound = target.scratchProject;
        if (!bound || !bound.id) {
            showToast({ kind: 'warning', message: '该项目未绑定 Scratch 项目，无法在文件夹中显示', duration: 3000 });
            return;
        }
        const editor = stack && stack.kernel && stack.kernel.host && stack.kernel.host.editor;
        if (!editor || typeof editor.revealProjectInFileManager !== 'function') {
            showToast({ kind: 'warning', message: '当前环境未接入文件管理器定位能力', duration: 3000 });
            return;
        }
        try {
            const result = await editor.revealProjectInFileManager({ projectId: bound.id });
            if (result && result.ok) {
                showToast({ kind: 'success', message: result.message || '已在文件管理器中显示项目文件', duration: 2800 });
            } else {
                showToast({ kind: 'warning', message: (result && result.error) || '无法在文件管理器中显示项目文件', duration: 3400 });
            }
        } catch (e) {
            showToast({ kind: 'warning', message: (e && e.message) || '无法在文件管理器中显示项目文件', duration: 3400 });
        }
    }, [workspaceState, stack, showToast]);

    const handleArchiveProjectSessions = useCallback(async projectId => {
        const targets = (metas || []).filter(item => item && item.workspaceProjectId === projectId && !item.archived && !item.isDraft);
        if (targets.length === 0) {
            showToast({ kind: 'info', message: '该项目没有可归档的会话', duration: 2600 });
            return;
        }
        const results = [];
        for (const item of targets) {
            try {
                const result = await toggleArchiveSession(item.id);
                if (result && result.archived) results.push(result);
            } catch (e) { /* 单个会话归档失败不阻断其余会话 */ }
        }
        if (results.length === 0) {
            showToast({ kind: 'warning', message: '归档会话失败，请重试', duration: 3000 });
            return;
        }
        const archivedIds = new Set(results.map(r => r.id));
        if (activeId && archivedIds.has(activeId)) {
            newDraft();
            setInput('');
            setAttachments([]);
            setRestoreTip(false);
            closePanel();
            setPage('home');
        }
        showToast({
            kind: 'success',
            message: `已归档 ${results.length} 个会话`,
            actionLabel: '撤销',
            duration: 6000,
            onAction: async () => {
                for (const result of results) {
                    try { await restoreArchivedSession(result.id, result.wasPinned); } catch (e) { /* ignore */ }
                }
                showToast({ kind: 'success', message: '已撤销归档', duration: 2400 });
            }
        });
    }, [metas, activeId, toggleArchiveSession, restoreArchivedSession, newDraft, closePanel, showToast]);

    const handleOpenDeleteProject = useCallback(projectId => {
        if (!projectId) return;
        if (!getAgentProjectById(workspaceState, projectId)) return;
        setProjectDialog({ mode: 'delete', projectId });
    }, [workspaceState]);

    // 保存 Agent 项目：新建项目时若正在查看旧会话，回到新项目的新建对话页，避免会话归属与当前项目不一致
    const handleSaveWorkspaceProject = useCallback(payload => {
        const isCreate = !(payload && payload.id);
        saveWorkspaceProject(payload);
        if (isCreate && activeId) {
            newDraft();
            setInput('');
            setAttachments([]);
            setRestoreTip(false);
            closePanel();
            setPage('newchat');
        }
    }, [saveWorkspaceProject, activeId, newDraft, closePanel]);

    // 兼容旧入口 onNav('v3-settings')：统一打开设置弹窗「模型」页签
    const onNav = useCallback(key => {
        if (key === 'home') goHome();
        else if (key === 'chat') {
            closePanel();
            setPage(activeId ? 'chat' : 'newchat');
        } else if (key === 'v3-settings') {
            closePanel();
            openSettings('model');
        } else if (key === 'plugins') {
            // R26：离开未发送的新会话时直接关闭空草稿
            if (typeof discardDraftSession === 'function') {
                Promise.resolve(discardDraftSession()).catch(() => {});
            }
            setPage('plugins');
            closePanel();
        }
    }, [activeId, discardDraftSession, closePanel, goHome, openSettings]);

    const handleArchivedBlocked = useCallback(() => {
        showToast({
            kind: 'warning',
            message: '已归档对话暂时无法查看，请取消归档后查看',
            duration: 3200
        });
    }, [showToast]);

    const switchSession = useCallback(async id => {
        if (!id) return;
        // 归档会话不可访问（含会话选择页等所有入口）
        const targetMeta = (metas || []).find(item => item && item.id === id);
        if (targetMeta && targetMeta.archived) {
            handleArchivedBlocked();
            return;
        }
        const opened = await openSession(id);
        if (!opened) return;
        setInput('');
        setAttachments([]);
        setRestoreTip(false);
        setPage('chat');
    }, [metas, openSession, handleArchivedBlocked]);

    const handleTogglePinSession = useCallback(async id => {
        const targetMeta = (metas || []).find(item => item && item.id === id);
        if (targetMeta && targetMeta.isDraft) return false;
        if (targetMeta && targetMeta.archived) {
            showToast({
                kind: 'warning',
                message: '已归档对话无法置顶，请取消归档后重试',
                duration: 3000
            });
            return false;
        }
        return togglePinSession(id);
    }, [metas, togglePinSession, showToast]);

    const handleUndoArchive = useCallback(async (id, wasPinned) => {
        const restored = await restoreArchivedSession(id, wasPinned);
        if (restored) {
            showToast({ kind: 'success', message: '已撤销归档', duration: 2400 });
        }
    }, [restoreArchivedSession, showToast]);

    const handleToggleArchiveSession = useCallback(async id => {
        const targetMeta = (metas || []).find(item => item && item.id === id);
        // R26：空草稿没有可归档内容，点击归档等价于关闭未发送的新会话
        if (targetMeta && targetMeta.isDraft) {
            if (typeof discardDraftSession === 'function') await discardDraftSession();
            setInput('');
            setAttachments([]);
            setRestoreTip(false);
            closePanel();
            setPage('home');
            return;
        }
        const result = await toggleArchiveSession(id);
        if (!result) return;
        if (result.archived) {
            // 归档当前正在查看的会话：离开会话回到首页，避免继续访问归档内容
            if (id === activeId) {
                newDraft();
                setInput('');
                setAttachments([]);
                setRestoreTip(false);
                closePanel();
                setPage('home');
            }
            showToast({
                kind: 'success',
                message: '会话已归档，可',
                actionLabel: '撤销',
                duration: 6000,
                onAction: () => { handleUndoArchive(id, result.wasPinned); }
            });
        } else {
            showToast({ kind: 'success', message: '已取消归档', duration: 2400 });
        }
    }, [metas, activeId, toggleArchiveSession, discardDraftSession, handleUndoArchive, newDraft, closePanel, showToast]);

    const handleDeleteSession = useCallback(async id => {
        const wasActive = id === activeId;
        const ok = await deleteSession(id);
        if (wasActive) {
            setInput('');
            setAttachments([]);
            setPage('home');
        }
        if (ok) showToast({ kind: 'success', message: '会话已删除', duration: 2400 });
    }, [activeId, deleteSession, showToast]);

    const handleForkSession = useCallback(async id => {
        const newId = await forkSession(id);
        if (!newId) return;
        await switchSession(newId);
    }, [forkSession, switchSession]);

    const handleForkFromMessage = useCallback(async messageId => {
        if (busy || peerBusy) return;
        const newId = await forkSessionFromMessage(messageId);
        if (!newId) return;
        await switchSession(newId);
    }, [busy, peerBusy, forkSessionFromMessage, switchSession]);

    const handleEditMessage = useCallback(async (messageId, nextText) => {
        if (busy || peerBusy) return false;
        return editAndResend(messageId, nextText);
    }, [busy, peerBusy, editAndResend]);

    /* ── 附件 ───────────────────────────────────────────── */
    const handleAddFiles = useCallback(async files => {
        const list = Array.from(files || []);
        if (list.length === 0) return;
        setAttachBusy(true);
        try {
            const read = [];
            for (let i = 0; i < list.length; i += 1) {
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

    const handleOpenAttachment = useCallback(att => {
        if (!att) return;
        openAttPanel('att');
        setAttFocus({ item: att, seq: Date.now() });
    }, [openAttPanel]);

    /* ── 工作区文件提及（@） ────────────────────────────── */
    const requestWorkspaceFiles = useCallback(async () => {
        if (Array.isArray(workspaceFilesRef.current)) return;
        const files = await listWorkspaceFiles();
        workspaceFilesRef.current = Array.isArray(files) ? files : [];
        setWorkspaceFiles(workspaceFilesRef.current);
    }, [listWorkspaceFiles]);

    /* ── 发送 ───────────────────────────────────────────── */
    const handleSend = useCallback(async textOverride => {
        const text = (typeof textOverride === 'string' ? textOverride : input).trim();
        const pendingAtts = attachments.slice();
        if ((!text && pendingAtts.length === 0) || busy || !ready) return;
        const fromHome = page === 'home' || page === 'newchat' || !activeId;
        let ok = false;
        try {
            ok = await sendV3(text, {
                newSession: fromHome,
                attachments: pendingAtts,
                reasoningLevel: selectedReasoning.level,
                chatMode
            });
        } catch (e) {
            ok = false;
        }
        // 发送被拦截（无项目 / 受限权限未绑定或未激活 / 模型错误等）时保留输入与附件，留在当前页看提示
        if (!ok) return;
        setInput('');
        setAttachments([]);
        if (!agent.firstMeetDone) setAgent(a => ({ ...a, firstMeetDone: true }));
        if (fromHome) setPage('chat');
    }, [input, attachments, busy, ready, page, activeId, agent.firstMeetDone, sendV3, selectedReasoning.level, chatMode]);

    const handlePrompt = useCallback(async prompt => {
        if (typeof prompt !== 'string' || !prompt.trim() || busy) return;
        try { await sendV3(prompt, { chatMode }); } catch (e) { /* ignore */ }
    }, [busy, sendV3, chatMode]);

    // `/` 指令
    const handleCommand = useCallback(key => {
        if (key === 'new') newSession();
        else if (key === 'workspace') openHostPanel('files');
        else if (key === 'model') { closePanel(); openSettings('model'); }
        else if (key === 'deep') {
            if (currentReasoningLevels.length > 0) {
                const idx = currentReasoningLevels.findIndex(item => item.level === selectedReasoning.level);
                const next = currentReasoningLevels[(idx + 1) % currentReasoningLevels.length];
                handleSelectReasoningLevel(next.level);
            } else {
                setInputFlags(f => ({ ...f, deepThink: !f.deepThink }));
            }
        }
        else if (key === 'search') setInputFlags(f => ({ ...f, smartSearch: !f.smartSearch }));
        else if (key === 'settings') openSettings('general');
    }, [newSession, openHostPanel, closePanel, currentReasoningLevels, selectedReasoning.level, handleSelectReasoningLevel, openSettings]);

    /* ── 滚动跟随（沿用旧实现） ─────────────────────────── */
    const listRef = useRef(null);
    const followRef = useRef(true);
    const smoothUntilRef = useRef(0);
    const lastTopRef = useRef(0);
    const scrollGuardRef = useRef(0);
    const [showJumpLatest, setShowJumpLatest] = useState(false);
    const msgCount = messages.length;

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
    const stick = useCallback(() => {
        if (!followRef.current) return;
        if (typeof performance !== 'undefined' && performance.now() < smoothUntilRef.current) return;
        writeBottom();
    }, [writeBottom]);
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
    useEffect(() => {
        const el = listRef.current;
        if (!el || typeof ResizeObserver !== 'function') return undefined;
        const box = el.firstElementChild || el;
        const ro = new ResizeObserver(() => { stick(); });
        ro.observe(box);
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
    }, [activeId, hydrating, page, msgCount > 0, stick]);
    // 流式期间消息内容变化不会改变 msgCount：额外在 messages 变化时跟随底部
    useEffect(() => {
        if (page === 'chat') stick();
    }, [messages, page, stick]);
    const handleMessagesScroll = useCallback(() => {
        const el = listRef.current;
        if (!el) return;
        const now = typeof performance !== 'undefined' ? performance.now() : 0;
        if (now < smoothUntilRef.current) return;
        const prev = lastTopRef.current;
        lastTopRef.current = el.scrollTop;
        if (now < scrollGuardRef.current) return;
        if (Math.abs(el.scrollTop - prev) <= 1) return;
        if (el.scrollTop < prev - 1) {
            followRef.current = false;
            setShowJumpLatest(true);
            return;
        }
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        const atBottom = dist <= 8;
        followRef.current = atBottom;
        setShowJumpLatest(!atBottom);
    }, []);
    const handleMessagesWheel = useCallback(e => {
        if (!e) return;
        if (e.deltaY < 0) {
            followRef.current = false;
            setShowJumpLatest(true);
        }
    }, []);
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

    /* ── 派生渲染参数 ───────────────────────────────────── */
    const isChat = page === 'chat';
    const activeMeta = metas.find(m => m.id === activeId) || null;
    const sidebarPage = page === 'chat'
        ? 'chat'
        : (page === 'plugins' ? 'plugins' : (page === 'newchat' ? 'newchat' : 'home'));
    const chatHeadTitle = (activeMeta && activeMeta.title) || t('session.newTitle');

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
        (Array.isArray(messages) ? messages : []).forEach(m => {
            if (m && m.role === 'user' && Array.isArray(m.attachments)) m.attachments.forEach(push);
        });
        (Array.isArray(attachments) ? attachments : []).forEach(push);
        return out;
    }, [messages, attachments]);

    const composerProps = {
        value: input,
        onChange: setInput,
        onSend: () => handleSend(),
        onStop: stop,
        streaming: busy,
        attachments,
        onAddFiles: handleAddFiles,
        onRemoveAttachment: handleRemoveAttachment,
        attachBusy,
        deepThink: inputFlags.deepThink,
        smartSearch: inputFlags.smartSearch,
        onToggleDeepThink: on => setInputFlags(f => ({ ...f, deepThink: !!on })),
        onToggleSmartSearch: on => setInputFlags(f => ({ ...f, smartSearch: !!on })),
        modelLabel: modelInfo.label,
        models: modelInfo.models,
        currentModel: modelInfo.current,
        modelVision: !!modelInfo.vision,
        reasoningLevels: currentReasoningLevels,
        reasoningLevel: selectedReasoning.level,
        onSelectReasoningLevel: handleSelectReasoningLevel,
        onSelectModel: selectModel,
        onOpenModelSettings: () => openSettings('model'),
        onCommand: handleCommand,
        workspaceFiles,
        onRequestFiles: requestWorkspaceFiles,
        onMentionFile: file => toggleReference(file),
        // R8：Agent 工作区项目 + 权限模式
        workspaceProjects,
        activeProject,
        onSelectWorkspaceProject: handleSelectWorkspaceProject,
        onCreateWorkspaceProject: () => setProjectDialog({ mode: 'create' }),
        bindingStatus,
        permissionMode,
        onChangePermissionMode: mode => { setPermissionMode(mode); },
        onActivateBoundProject: handleActivateBoundProject,
        chatMode,
        onChangeChatMode: handleChangeChatMode
    };

    const chatPlaceholder = !ready
        ? '正在恢复会话…'
        : (peerBusy ? '另一窗口正在回复此会话…' : t('描述你想搭建或修改的 Scratch 项目，/ 调用指令，@ 引用文件'));
    // 未授权 / 取消授权后不再用创客次元昵称问候，改用默认用户名称（未登录时保持无名问候）
    const accountAuthorized = Boolean(account.loggedIn && account.granted);
    const agentUserName = accountAuthorized
        ? (account.displayName || currentUserName() || t('默认用户'))
        : (account.loggedIn ? t('默认用户') : '');

    return (
        <div
            className="sag-root"
            data-testid="sag-root"
            data-deep-think={inputFlags.deepThink ? 'on' : 'off'}
            data-smart-search={inputFlags.smartSearch ? 'on' : 'off'}
            data-reasoning-level={selectedReasoning.level || 'off'}
            data-chat-mode={chatMode}
        >
            {collapsed ? (
                <Rail
                    page={sidebarPage}
                    projectTitle={projectTitle}
                    onNew={newSession}
                    onOpenSettings={() => openSettings('general')}
                    onHome={goHome}
                    onNav={onNav}
                    onToggleCollapse={() => setCollapsed(false)}
                    account={account}
                    onRequestAccountAuth={account.requestAuthorization}
                    onRevokeAccount={account.revokeAuthorization}
                />
            ) : (
                <Sidebar
                    sessions={metas}
                    activeId={activeId}
                    page={sidebarPage}
                    projectTitle={projectTitle}
                    workspaceProjects={workspaceProjects}
                    activeProject={activeProject}
                    runningIds={runningIds}
                    onSelectProject={handleSelectSidebarProject}
                    onCreateProject={() => setProjectDialog({ mode: 'create' })}
                    onEditProject={handleOpenEditProject}
                    onRenameProject={handleRenameWorkspaceProject}
                    onNewInProject={handleNewSessionInProject}
                    onRevealProject={handleRevealWorkspaceProject}
                    onArchiveProjectSessions={handleArchiveProjectSessions}
                    onDeleteProject={handleOpenDeleteProject}
                    onNew={newSession}
                    onSelect={switchSession}
                    onRename={renameSession}
                    onTogglePin={handleTogglePinSession}
                    onToggleArchive={handleToggleArchiveSession}
                    onArchivedBlocked={handleArchivedBlocked}
                    onFork={handleForkSession}
                    onDelete={handleDeleteSession}
                    onOpenSettings={() => openSettings('general')}
                    onOpenPanel={openHostPanel}
                    onHome={goHome}
                    onNav={onNav}
                    onToggleCollapse={() => setCollapsed(true)}
                    account={account}
                    onRequestAccountAuth={account.requestAuthorization}
                    onRevokeAccount={account.revokeAuthorization}
                />
            )}

            <div
                className="sag-main"
                style={{
                    '--sag-font-size': `${typo.fontSize}px`,
                    '--sag-line-height': `${typo.lineHeight}`
                }}
            >
                {isChat && activeMeta && (
                    <div className="sag-header" data-testid="sag-chat-header">
                        <span className="sag-header-title" title={chatHeadTitle}>{chatHeadTitle}</span>
                        <div className="sag-header-actions">
                            <button
                                type="button"
                                className="sag-iconbtn"
                                onClick={() => setMoreOpen(v => !v)}
                                aria-haspopup="menu"
                                aria-expanded={moreOpen}
                                aria-label={t('nav.more')}
                                title={t('nav.more')}
                                data-testid="sag-more-toggle"
                            >
                                <Icon name="more" size={16} />
                            </button>
                            <button
                                type="button"
                                className="sag-iconbtn"
                                onClick={toggleAttPanel}
                                aria-pressed={attPanelOpen}
                                aria-label={t(attPanelOpen ? 'nav.collapseSidebar' : 'nav.expandSidebar')}
                                title={t(attPanelOpen ? 'nav.collapseSidebar' : 'nav.expandSidebar')}
                                data-testid="sag-panel-toggle"
                            >
                                <Icon name="panel" size={16} />
                            </button>
                            {moreOpen && (
                                <div className="sag-menu" role="menu" data-testid="sag-more-menu">
                                    <button
                                        type="button"
                                        className="sag-menu-item"
                                        role="menuitem"
                                        onClick={() => { setMoreOpen(false); toggleAttPanel(); }}
                                    >
                                        <Icon name="panel" size={14} />
                                        {t(attPanelOpen ? 'nav.collapseSidebar' : 'nav.expandSidebar')}
                                    </button>
                                    <button
                                        type="button"
                                        className="sag-menu-item"
                                        role="menuitem"
                                        data-testid="sag-more-new"
                                        onClick={() => { setMoreOpen(false); newSession(); }}
                                    >
                                        <Icon name="plus" size={14} />
                                        {t('nav.newSession')}
                                    </button>
                                    <div className="sag-menu-sep" />
                                    <button
                                        type="button"
                                        className="sag-menu-item"
                                        role="menuitem"
                                        onClick={() => { setMoreOpen(false); openSettings('general'); }}
                                    >
                                        <Icon name="settings" size={14} />
                                        {t('nav.settings')}
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                <div className="sag-content">
                    {hydrating ? (
                        <LoadingPane label={t('loading.session')} />
                    ) : page === 'picker' ? (
                        <PickerPage
                            sessions={metas}
                            onPick={switchSession}
                            onHome={goHome}
                        />
                    ) : page === 'plugins' ? (
                        <PluginsPage
                            onOpenPanel={openHostPanel}
                            onCreatePlugin={handleCreatePlugin}
                            showToast={showToast}
                        />
                    ) : page === 'home' ? (
                        <HomeScreen
                            userName={agentUserName}
                            firstMeet={!agent.firstMeetDone}
                            sessions={metas}
                            projects={workspaceProjects}
                            activeProjectId={workspaceState.activeProjectId}
                            onNewSession={newSession}
                            onSelectSession={switchSession}
                            onNewInProject={handleNewSessionInProject}
                            onSelectProject={handleSelectSidebarProject}
                            onCreateProject={() => setProjectDialog({ mode: 'create' })}
                            onOpenPlugins={() => onNav('plugins')}
                            onOpenSettings={() => openSettings('general')}
                            onOpenModelSettings={() => openSettings('model')}
                        />
                    ) : page === 'newchat' ? (
                        <NewChatScreen
                            userName={agentUserName}
                            firstMeet={!agent.firstMeetDone}
                            composer={(
                                <>
                                    <ReferenceBar referenced={referenced} onRemove={toggleReference} />
                                    <Composer {...composerProps} hero placeholder={t('描述你想搭建或修改的 Scratch 项目，/ 调用指令，@ 引用文件')} />
                                </>
                            )}
                            onNav={onNav}
                            error={error}
                            onClearError={clearError}
                            onCreateProject={() => setProjectDialog({ mode: 'create' })}
                        />
                    ) : (
                        <>
                            <div
                                className="sag-scroll"
                                ref={listRef}
                                onScroll={handleMessagesScroll}
                                onWheel={handleMessagesWheel}
                                data-testid="sag-scroll"
                            >
                                <div className="sag-thread">
                                    <ChatThread
                                        key={activeId || 'draft'}
                                        messages={messages}
                                        onPrompt={handlePrompt}
                                        onUIAction={dispatchUIAction}
                                        onCancelPending={cancelPendingConfirm}
                                        onOpenAttachment={handleOpenAttachment}
                                        onEditorAction={invokeEditorAction}
                                        onOpenSettings={openEditorSettings}
                                        onAskAnswer={answerAsk}
                                        resolveEditorAction={resolveEditorAction}
                                        onForkMessage={handleForkFromMessage}
                                        onEditMessage={handleEditMessage}
                                        chatBusy={busy || peerBusy}
                                    />
                                    {error ? (
                                        <div className="sag-v3-error" role="alert" data-testid="sag-chat-error">
                                            <strong>{error.code}</strong>
                                            <span>{error.message}</span>
                                            {(error.code === 'E_MODEL_NOT_CONFIGURED' || error.code === 'E_MODEL_AUTH') ? (
                                                <button
                                                    type="button"
                                                    className="sag-btn sag-btn--primary sag-btn--sm"
                                                    onClick={() => onNav('v3-settings')}
                                                >
                                                    去配置模型
                                                </button>
                                            ) : null}
                                            {error.code === 'E_WORKSPACE_PROJECT_REQUIRED' ? (
                                                <button
                                                    type="button"
                                                    className="sag-btn sag-btn--primary sag-btn--sm"
                                                    onClick={() => setProjectDialog({ mode: 'create' })}
                                                    data-testid="sag-chat-error-create-project"
                                                >
                                                    新建项目
                                                </button>
                                            ) : null}
                                            <button
                                                type="button"
                                                className="sag-btn sag-btn--ghost sag-btn--sm"
                                                onClick={clearError}
                                            >
                                                关闭
                                            </button>
                                        </div>
                                    ) : null}
                                    {notice ? <div className="sag-v3-notice" data-testid="sag-chat-notice">{notice}</div> : null}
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

                            <ReferenceBar referenced={referenced} onRemove={toggleReference} />
                            <Composer {...composerProps} placeholder={chatPlaceholder} />
                            <SessionStatusBar
                                messages={messages}
                                usage={usage}
                                modelInfo={modelInfo}
                                stats={sessionStats}
                                peerCount={peerCount}
                            />
                        </>
                    )}

                    {!hydrating && isChat && messages.length > 0 && showJumpLatest && (
                        <button type="button" className="sag-jump-latest" onClick={jumpToLatest} data-testid="sag-jump-latest">
                            <Icon name="chevronDown" size={13} />
                            {t('jump.latest')}
                        </button>
                    )}
                </div>
            </div>

            <RightPanel
                open={attPanelOpen && isChat}
                leaving={attPanelLeaving}
                tab={attPanelTab}
                onTabChange={setAttPanelTab}
                onClose={toggleAttPanel}
                attachments={panelAttachments}
                focus={attFocus}
                stack={stack}
                onOpenPanel={openHostPanel}
                referenced={referenced}
                onToggleReference={toggleReference}
            />

            {settingsOpen && (
                <SettingsDialog
                    agent={agent}
                    onChange={setAgent}
                    focusKey={settingsFocus ? settingsFocus.key : null}
                    focusNonce={settingsFocus ? settingsFocus.nonce : 0}
                    initialTab={settingsTab}
                    account={account}
                    onRequestAccountAuth={account.requestAuthorization}
                    onRevokeAccount={account.revokeAuthorization}
                    stack={stack}
                    onModelConfigChanged={refreshModels}
                    onClose={closeSettings}
                    typo={typo}
                    onTypoChange={setTypo}
                    onResetTypo={resetTypo}
                />
            )}

            {projectDialog && projectDialog.mode !== 'delete' && (
                <WorkspaceProjectDialog
                    mode={projectDialog.mode}
                    project={dialogProject}
                    openProjects={openProjectsState}
                    onSave={handleSaveWorkspaceProject}
                    onDelete={id => removeWorkspaceProject(id)}
                    onClose={() => setProjectDialog(null)}
                />
            )}
            {projectDialog && projectDialog.mode === 'delete' && dialogProject && (
                <WorkspaceProjectDeleteDialog
                    project={dialogProject}
                    onDelete={async id => {
                        const result = await removeWorkspaceProject(id);
                        if (result && result.ok) {
                            showToast({ kind: 'success', message: '工作区项目已删除', duration: 2400 });
                        }
                        return result;
                    }}
                    onClose={() => setProjectDialog(null)}
                />
            )}

            {account.consentOpen && account.consentProfile && (
                <AccountConsentDialog
                    profile={account.consentProfile}
                    error={account.error}
                    onAllow={account.approveAuthorization}
                    onCancel={account.cancelAuthorization}
                />
            )}

            {(restoreTip || toast) && (
                <div className="sag-toast-stack" data-testid="sag-toast-stack">
                    {restoreTip && !hydrating && (
                        <RestoreTip
                            onOpenStartPage={() => {
                                openSettings('general', { key: 'startPage', nonce: Date.now() });
                                setRestoreTip(false);
                            }}
                            onClose={() => setRestoreTip(false)}
                        />
                    )}
                    {toast && (
                        <div
                            className={`sag-toast${toast.kind === 'warning' ? ' is-warning' : ' is-success'}`}
                            role={toast.kind === 'warning' ? 'alert' : 'status'}
                            data-testid="sag-toast"
                            data-kind={toast.kind || 'success'}
                        >
                            <span className="sag-toast-ico" aria-hidden="true">
                                <Icon name={toast.kind === 'warning' ? 'error' : 'check'} size={toast.kind === 'warning' ? 18 : 12} />
                            </span>
                            <span className="sag-toast-msg">{toast.message}</span>
                            {toast.actionLabel ? (
                                <button
                                    type="button"
                                    className="sag-toast-action"
                                    data-testid="sag-toast-action"
                                    onClick={() => {
                                        const cur = toast;
                                        dismissToast();
                                        if (cur && typeof cur.onAction === 'function') cur.onAction();
                                    }}
                                >
                                    {toast.actionLabel}
                                </button>
                            ) : null}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}