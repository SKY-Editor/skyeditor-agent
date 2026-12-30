/**
 * SKY Agent v4 UI — 左侧栏（展开态 Sidebar / 折叠态 Rail）
 * 结构：品牌 + 侧栏开合 ─ 导航（首页/插件；模型配置已迁入设置弹窗「模型」页签）─ 工作区（搜索 / 视图选项 / 添加工作区）+ 工作区树会话列表 ─ 底部账号
 * 工作区与会话区对齐 DeepSeekHarness：工作区行下直接展示新会话与会话，带相对时间、展开更多、分组/排序/归档筛选视图选项。
 */
import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { t } from '../../i18n/index.js';
import { Icon, BrandGlyph } from './primitives.jsx';

function safeMessages(list) {
    return Array.isArray(list) ? list.filter(m => !!m && typeof m === 'object') : [];
}

const NAV_ITEMS = [
    { key: 'home', icon: 'home', label: t('首页') },
    { key: 'plugins', icon: 'plugins', label: t('插件') }
];

const SIDEBAR_VIEW_STORAGE_KEY = 'sky-agent-sidebar-view-v1';
const SIDEBAR_SESSION_ORDER_KEY = 'sky-agent-session-order-v1';
const SIDEBAR_UNREAD_KEY = 'sky-agent-session-unread-v1';
const SIDEBAR_VIEW_DEFAULTS = { grouping: 'tree', sort: 'recent', filter: 'all' };
const SIDEBAR_DRAFT_EXIT_MS = 230;
const SIDEBAR_VIEW_VALUES = {
    grouping: ['workspace', 'tree', 'flat'],
    sort: ['manual', 'recent'],
    filter: ['hideArchived', 'all', 'archivedOnly']
};

export function loadSidebarViewOptions() {
    const next = { ...SIDEBAR_VIEW_DEFAULTS };
    try {
        if (typeof window === 'undefined' || !window.localStorage) return next;
        const raw = window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY);
        if (!raw) return next;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return next;
        Object.keys(SIDEBAR_VIEW_VALUES).forEach(key => {
            if (SIDEBAR_VIEW_VALUES[key].includes(parsed[key])) next[key] = parsed[key];
        });
    } catch (e) { /* 忽略损坏的本地视图设置 */ }
    return next;
}

export function loadSidebarSessionOrder() {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return [];
        const raw = window.localStorage.getItem(SIDEBAR_SESSION_ORDER_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string' && id) : [];
    } catch (e) {
        return [];
    }
}

export function loadSidebarUnreadIds() {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return [];
        const raw = window.localStorage.getItem(SIDEBAR_UNREAD_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string' && id) : [];
    } catch (e) {
        return [];
    }
}

function formatRelativeTime(timestamp) {
    const value = Number(timestamp) || 0;
    if (!value) return '';
    const diff = Math.max(0, Date.now() - value);
    const minute = 60 * 1000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (diff < minute) return t('刚刚');
    if (diff < hour) return t('{n}分钟', { n: Math.floor(diff / minute) });
    if (diff < day) return t('{n}小时', { n: Math.floor(diff / hour) });
    if (diff < 30 * day) return t('{n}天', { n: Math.floor(diff / day) });
    if (diff < 365 * day) return t('{n}个月', { n: Math.max(1, Math.floor(diff / (30 * day))) });
    return t('{n}年', { n: Math.floor(diff / (365 * day)) });
}

function getViewSections() {
    return [
        {
            key: 'grouping',
            label: t('分组方式'),
            options: [
                { value: 'workspace', label: t('按工作区'), icon: 'folder' },
                { value: 'tree', label: t('按工作区树'), icon: 'folderTree' },
                { value: 'flat', label: t('单列表'), icon: 'list' }
            ]
        },
        {
            key: 'sort',
            label: t('排序方式'),
            options: [
                { value: 'manual', label: t('手动排序'), icon: 'sort' },
                { value: 'recent', label: t('最近更新'), icon: 'clock' }
            ]
        },
        {
            key: 'filter',
            label: t('筛选会话'),
            options: [
                { value: 'hideArchived', label: t('隐藏已归档'), icon: 'archiveOff' },
                { value: 'all', label: t('全部对话（显示已归档）'), icon: 'chat' },
                { value: 'archivedOnly', label: t('仅显示已归档'), icon: 'archive' }
            ]
        }
    ];
}

function AccountControl({
    account,
    collapsed,
    onOpenSettings,
    onRequestAccountAuth,
    onRevokeAccount
}) {
    const [open, setOpen] = useState(false);
    const [avatarBroken, setAvatarBroken] = useState(false);
    const wrapRef = useRef(null);
    const loggedIn = Boolean(account && account.loggedIn);
    const granted = Boolean(account && account.granted);
    // 只有「已登录且已授权」才展示创客次元头像与名称；取消授权后改用默认头像与默认用户名称
    const showIdentity = loggedIn && granted;
    const avatar = showIdentity ? ((account && account.avatar) || '') : '';
    const name = showIdentity
        ? ((account && account.displayName) || t('创客次元用户'))
        : (loggedIn ? t('默认用户') : t('未登录'));
    const initial = showIdentity ? ((account && account.initial) || (name ? name.slice(0, 1).toUpperCase() : '')) : '';

    useEffect(() => {
        setAvatarBroken(false);
    }, [avatar]);

    useEffect(() => {
        if (!open) return undefined;
        const onDown = e => {
            const root = wrapRef.current;
            if (root && e.target && root.contains(e.target)) return;
            setOpen(false);
        };
        const onKey = e => {
            if (e.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            window.removeEventListener('keydown', onKey);
        };
    }, [open]);

    const closeMenu = () => setOpen(false);

    return (
        <div
            className={`sag-account-wrap${collapsed ? ' sag-account-wrap--rail' : ''}`}
            ref={wrapRef}
        >
            {open && (
                <div
                    className={`sag-account-menu${collapsed ? ' sag-account-menu--rail' : ''}`}
                    role="menu"
                    data-testid="sag-account-menu"
                >
                    <button
                        type="button"
                        className="sag-account-menu-item"
                        role="menuitem"
                        data-testid="sag-open-settings"
                        onClick={() => {
                            closeMenu();
                            if (typeof onOpenSettings === 'function') onOpenSettings();
                        }}
                    >
                        <span className="sag-account-menu-ico"><Icon name="settings" size={15} /></span>
                        <span className="sag-account-menu-label">{t('设置')}</span>
                        <span className="sag-account-menu-shortcut">{'Ctrl + ,'}</span>
                    </button>

                    {!loggedIn ? (
                        <button
                            type="button"
                            className="sag-account-menu-item"
                            role="menuitem"
                            data-testid="sag-account-login"
                            onClick={() => {
                                closeMenu();
                                if (typeof onRequestAccountAuth === 'function') onRequestAccountAuth();
                            }}
                        >
                            <span className="sag-account-menu-ico"><Icon name="login" size={15} /></span>
                            <span className="sag-account-menu-label">{t('登录创客次元账号')}</span>
                        </button>
                    ) : !granted ? (
                        <button
                            type="button"
                            className="sag-account-menu-item"
                            role="menuitem"
                            data-testid="sag-account-authorize"
                            onClick={() => {
                                closeMenu();
                                if (typeof onRequestAccountAuth === 'function') onRequestAccountAuth();
                            }}
                        >
                            <span className="sag-account-menu-ico"><Icon name="shieldCheck" size={15} /></span>
                            <span className="sag-account-menu-label">{t('授权使用账号')}</span>
                        </button>
                    ) : (
                        <div
                            className="sag-account-menu-status"
                            role="menuitem"
                            aria-disabled="true"
                            data-testid="sag-account-granted"
                        >
                            <span className="sag-account-menu-ico"><Icon name="shieldCheck" size={15} /></span>
                            <span className="sag-account-menu-label">{t('账号已授权')}</span>
                            <span className="sag-account-menu-check" aria-hidden="true"><Icon name="check" size={13} /></span>
                        </div>
                    )}

                    {loggedIn && granted ? (
                        <button
                            type="button"
                            className="sag-account-menu-item is-danger"
                            role="menuitem"
                            data-testid="sag-account-revoke"
                            onClick={() => {
                                closeMenu();
                                if (typeof onRevokeAccount === 'function') onRevokeAccount();
                            }}
                        >
                            <span className="sag-account-menu-ico"><Icon name="shieldAlert" size={15} /></span>
                            <span className="sag-account-menu-label">{t('取消授权')}</span>
                        </button>
                    ) : null}
                </div>
            )}

            <button
                type="button"
                className={`sag-account-trigger${open ? ' is-open' : ''}`}
                onClick={() => setOpen(v => !v)}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={loggedIn ? `${name} · ${t('账号菜单')}` : t('登录创客次元账号')}
                title={loggedIn ? name : t('登录创客次元账号')}
                data-testid={collapsed ? 'sag-rail-account' : 'sag-account-trigger'}
            >
                <span className="sag-account-avatar" aria-hidden="true">
                    {avatar && !avatarBroken ? (
                        <img
                            src={avatar}
                            alt=""
                            draggable={false}
                            onError={() => setAvatarBroken(true)}
                        />
                    ) : (
                        <span className="sag-account-avatar-fallback">
                            {showIdentity && initial ? initial : <Icon name="user" size={15} />}
                        </span>
                    )}
                </span>
                {!collapsed ? (
                    <span className="sag-account-name">{name}</span>
                ) : null}
            </button>
        </div>
    );
}

function NavList({ page, onNav, collapsed }) {
    return (
        <nav className="sag-nav" aria-label={t('导航')}>
            {NAV_ITEMS.map(item => {
                const active = page === item.key;
                return (
                    <button
                        key={item.key}
                        type="button"
                        className={`sag-nav-item${active ? ' is-active' : ''}`}
                        title={item.label}
                        aria-current={active ? 'page' : undefined}
                        data-testid={`sag-nav-${item.key}`}
                        onClick={() => { if (typeof onNav === 'function') onNav(item.key); }}
                    >
                        <span className="sag-nav-ico"><Icon name={item.icon} size={16} /></span>
                        {!collapsed && <span className="sag-nav-label">{item.label}</span>}
                    </button>
                );
            })}
        </nav>
    );
}

export function Sidebar({
    sessions,
    activeId,
    page,
    projectTitle,
    workspaceProjects,
    activeProject,
    runningIds,
    onSelectProject,
    onCreateProject,
    onEditProject,
    onRenameProject,
    onNewInProject,
    onRevealProject,
    onArchiveProjectSessions,
    onDeleteProject,
    onNew,
    onSelect,
    onRename,
    onTogglePin,
    onToggleArchive,
    onArchivedBlocked,
    onFork,
    onDelete,
    onOpenSettings,
    onOpenPanel,
    onHome,
    onNav,
    onToggleCollapse,
    account,
    onRequestAccountAuth,
    onRevokeAccount
}) {
    const [editing, setEditing] = useState(null); // { id, value }
    const [confirm, setConfirm] = useState(null); // { id, title }
    const [view, setView] = useState(loadSidebarViewOptions);
    const [manualOrder, setManualOrder] = useState(loadSidebarSessionOrder);
    const [unreadIds, setUnreadIds] = useState(loadSidebarUnreadIds);
    const [draggingId, setDraggingId] = useState(null);
    const [viewOpen, setViewOpen] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [expandedProjects, setExpandedProjects] = useState({});
    const [sessionMenu, setSessionMenu] = useState(null); // { id, up }
    const [sessionSubOpen, setSessionSubOpen] = useState(false);
    const [projectMenu, setProjectMenu] = useState(null); // { id, up }
    const [projectEditing, setProjectEditing] = useState(null); // { id, value }
    const [copiedId, setCopiedId] = useState(null);
    // R27：新会话（空草稿）关闭时保留一个短暂退场行，做高度收起 + 淡出动效后再移除
    const [closingDrafts, setClosingDrafts] = useState([]);
    const closingDraftsRef = useRef([]);
    const closingTimersRef = useRef([]);
    const prevSessionsRef = useRef(null);
    const renameRef = useRef(null);
    const projectRenameRef = useRef(null);
    const wsHeaderRef = useRef(null);
    const searchRef = useRef(null);
    const draggingIdRef = useRef(null);
    const editingId = editing ? editing.id : null;
    const projectEditingId = projectEditing ? projectEditing.id : null;

    useLayoutEffect(() => {
        const prev = prevSessionsRef.current;
        const current = Array.isArray(sessions) ? sessions.filter(Boolean) : [];
        if (prev) {
            const currentIds = new Set(current.map(s => s && s.id).filter(Boolean));
            const tracked = closingDraftsRef.current;
            const removed = prev.filter(s => s && s.isDraft && !currentIds.has(s.id) && !tracked.some(c => c.id === s.id));
            if (removed.length > 0) {
                const snapshots = removed.map(s => ({ ...s, updatedAt: Date.now() }));
                const next = [...tracked, ...snapshots];
                closingDraftsRef.current = next;
                setClosingDrafts(next);
                snapshots.forEach(s => {
                    const timer = window.setTimeout(() => {
                        closingDraftsRef.current = closingDraftsRef.current.filter(c => c.id !== s.id);
                        setClosingDrafts(closingDraftsRef.current);
                        closingTimersRef.current = closingTimersRef.current.filter(id => id !== timer);
                    }, SIDEBAR_DRAFT_EXIT_MS);
                    closingTimersRef.current.push(timer);
                });
            }
        }
        prevSessionsRef.current = current;
    }, [sessions]);

    useEffect(() => () => {
        closingTimersRef.current.forEach(id => window.clearTimeout(id));
        closingTimersRef.current = [];
    }, []);

    useEffect(() => {
        if (editingId && renameRef.current) {
            renameRef.current.focus();
            try { renameRef.current.select(); } catch (e) { /* noop */ }
        }
    }, [editingId]);

    useEffect(() => {
        if (projectEditingId && projectRenameRef.current) {
            projectRenameRef.current.focus();
            try { projectRenameRef.current.select(); } catch (e) { /* noop */ }
        }
    }, [projectEditingId]);

    useEffect(() => {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, JSON.stringify(view));
            }
        } catch (e) { /* 忽略本地存储不可用 */ }
    }, [view]);

    useEffect(() => {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.setItem(SIDEBAR_SESSION_ORDER_KEY, JSON.stringify(manualOrder));
            }
        } catch (e) { /* 忽略本地存储不可用 */ }
    }, [manualOrder]);

    useEffect(() => {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.setItem(SIDEBAR_UNREAD_KEY, JSON.stringify(unreadIds));
            }
        } catch (e) { /* 忽略本地存储不可用 */ }
    }, [unreadIds]);

    useEffect(() => {
        if (!viewOpen) return undefined;
        const onDown = e => {
            const root = wsHeaderRef.current;
            if (root && e.target && root.contains(e.target)) return;
            setViewOpen(false);
        };
        const onKey = e => {
            if (e.key === 'Escape') setViewOpen(false);
        };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            window.removeEventListener('keydown', onKey);
        };
    }, [viewOpen]);

    useEffect(() => {
        if (searchOpen && searchRef.current) {
            try { searchRef.current.focus(); } catch (e) { /* noop */ }
        }
    }, [searchOpen]);

    useEffect(() => {
        if (!sessionMenu) return undefined;
        const onDown = e => {
            const target = e.target;
            if (target && typeof target.closest === 'function') {
                if (target.closest('.sag-session-menu') || target.closest('[data-testid="sag-session-more-toggle"]')) return;
            }
            setSessionMenu(null);
            setSessionSubOpen(false);
        };
        const onKey = e => {
            if (e.key === 'Escape') {
                setSessionMenu(null);
                setSessionSubOpen(false);
            }
        };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            window.removeEventListener('keydown', onKey);
        };
    }, [sessionMenu]);

    useEffect(() => {
        if (!projectMenu) return undefined;
        const onDown = e => {
            const target = e.target;
            if (target && typeof target.closest === 'function') {
                if (target.closest('.sag-project-menu') || target.closest('[data-testid="sag-project-more"]')) return;
            }
            setProjectMenu(null);
        };
        const onKey = e => {
            if (e.key === 'Escape') setProjectMenu(null);
        };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            window.removeEventListener('keydown', onKey);
        };
    }, [projectMenu]);

    useEffect(() => {
        const onKey = e => {
            if (!(e.ctrlKey || e.metaKey) || !activeId) return;
            const target = e.target;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
            const key = String(e.key || '').toLowerCase();
            if (e.altKey && !e.shiftKey && key === 'g') {
                const activeMeta = list.find(item => item && item.id === activeId);
                if (!activeMeta) return;
                e.preventDefault();
                setSessionMenu(null);
                setEditing({ id: activeMeta.id, value: activeMeta.title || t('session.newTitle') });
            } else if (e.shiftKey && !e.altKey && key === 'u') {
                e.preventDefault();
                toggleUnread(activeId);
            } else if (e.altKey && !e.shiftKey && key === 'f') {
                e.preventDefault();
                if (typeof onFork === 'function') onFork(activeId);
            } else if (e.shiftKey && !e.altKey && key === 'a') {
                e.preventDefault();
                if (typeof onToggleArchive === 'function') onToggleArchive(activeId);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [activeId, sessions, onFork, onToggleArchive]);

    const list = Array.isArray(sessions) ? sessions.filter(Boolean) : [];
    const projects = Array.isArray(workspaceProjects) ? workspaceProjects.filter(Boolean) : [];
    const currentProject = activeProject && activeProject.id ? activeProject : null;
    const currentProjectId = currentProject ? currentProject.id : '';
    const projectMap = new Map(projects.map(p => [p.id, p]));
    // 会话只归属于自身 workspaceProjectId 指向的有效项目；无项目/项目已删除的会话不归到任何项目
    const projectIdOf = s => {
        const pid = s && s.workspaceProjectId;
        return pid && projectMap.has(pid) ? pid : '';
    };

    const runningSet = new Set(Array.isArray(runningIds) ? runningIds : []);
    const runningProjectIds = new Set();
    list.forEach(s => {
        if (s && runningSet.has(s.id)) {
            const pid = projectIdOf(s);
            if (pid) runningProjectIds.add(pid);
        }
    });

    const query = searchOpen ? searchQuery.trim().toLowerCase() : '';
    const archiveOk = s => {
        if (view.filter === 'hideArchived') return !s.archived;
        if (view.filter === 'archivedOnly') return !!s.archived;
        return true;
    };
    const queryOk = s => {
        if (!query) return true;
        const proj = projectMap.get(projectIdOf(s));
        const haystack = `${s.title || ''} ${proj ? proj.name : t('未归属会话')}`.toLowerCase();
        return haystack.includes(query);
    };

    const filtered = [];
    list.forEach((s, index) => {
        if (archiveOk(s) && queryOk(s)) filtered.push({ s, index });
    });
    const manualRank = new Map(manualOrder.map((id, index) => [id, index]));
    filtered.sort((a, b) => {
        // R26：新会话草稿始终排在最前（独立草稿在全部会话最上方，项目草稿在项目内第一个）
        const draftDiff = (b.s.isDraft ? 1 : 0) - (a.s.isDraft ? 1 : 0);
        if (draftDiff) return draftDiff;
        const pinDiff = (b.s.pinned ? 1 : 0) - (a.s.pinned ? 1 : 0);
        if (pinDiff) return pinDiff;
        if (view.sort === 'recent') {
            const diff = (Number(b.s.updatedAt) || 0) - (Number(a.s.updatedAt) || 0);
            if (diff) return diff;
        } else if (view.sort === 'manual') {
            const ra = manualRank.has(a.s.id) ? manualRank.get(a.s.id) : -1;
            const rb = manualRank.has(b.s.id) ? manualRank.get(b.s.id) : -1;
            if (ra !== rb) return ra - rb;
        }
        return a.index - b.index;
    });
    const visibleSessions = filtered.map(item => item.s);
    // R27：退场中的空草稿（仅无搜索、非“仅归档”筛选时展示，用于关闭动画）
    const closingVisible = !query && view.filter !== 'archivedOnly' ? closingDrafts : [];
    const closingUnassigned = closingVisible.filter(s => !projectIdOf(s));
    const closingByProject = new Map(projects.map(p => [p.id, closingVisible.filter(s => projectIdOf(s) === p.id)]));
    const grouped = projects.map(project => ({
        project,
        sessions: visibleSessions.filter(s => projectIdOf(s) === project.id)
    }));
    const shownGroups = query ? grouped.filter(group => group.sessions.length > 0) : grouped;
    const unassignedSessions = visibleSessions.filter(s => !projectIdOf(s));
        // R32：新建会话页独立于首页信息流；「新会话」按钮只在新建会话页高亮
    const newActive = page === 'newchat';

    const commitRename = () => {
        if (!editing) return;
        const next = String(editing.value == null ? '' : editing.value).replace(/\s+/g, ' ').trim().slice(0, 40);
        const id = editing.id;
        setEditing(null);
        if (next && typeof onRename === 'function') onRename(id, next);
    };

    const requestDelete = s => {
        if (!s) return;
        const hasMsgs = (typeof s.messageCount === 'number' ? s.messageCount > 0 : safeMessages(s.messages).length > 0);
        if (!hasMsgs) {
            // 空会话没有可丢内容，直接删除不弹确认
            if (typeof onDelete === 'function') onDelete(s.id);
            return;
        }
        setConfirm({ id: s.id, title: s.title || t('session.newTitle') });
    };

    const selectViewOption = (key, value) => {
        setView(prev => (prev[key] === value ? prev : { ...prev, [key]: value }));
        setViewOpen(false);
    };

    const toggleSearch = () => {
        if (searchOpen) {
            setSearchOpen(false);
            setSearchQuery('');
        } else {
            setViewOpen(false);
            setSearchOpen(true);
        }
    };

    const clearSearch = () => {
        if (searchQuery) {
            setSearchQuery('');
            if (searchRef.current) {
                try { searchRef.current.focus(); } catch (e) { /* noop */ }
            }
        } else {
            setSearchOpen(false);
        }
    };

    const reorderManual = (fromId, toId) => {
        if (!fromId || !toId || fromId === toId) return;
        setManualOrder(prev => {
            const base = list.map(s => s.id);
            const ordered = [];
            const seen = new Set();
            prev.forEach(id => {
                if (base.includes(id) && !seen.has(id)) {
                    ordered.push(id);
                    seen.add(id);
                }
            });
            base.forEach(id => {
                if (!seen.has(id)) {
                    ordered.push(id);
                    seen.add(id);
                }
            });
            const fromIdx = ordered.indexOf(fromId);
            const toIdx = ordered.indexOf(toId);
            if (fromIdx < 0 || toIdx < 0) return prev;
            const [moved] = ordered.splice(fromIdx, 1);
            ordered.splice(toIdx, 0, moved);
            return ordered;
        });
    };

    const toggleUnread = id => {
        if (!id) return;
        setUnreadIds(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
    };

    const clearUnread = id => {
        if (!id) return;
        setUnreadIds(prev => (prev.includes(id) ? prev.filter(item => item !== id) : prev));
    };

    const copyText = async text => {
        try {
            if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (e) { /* 降级到 execCommand */ }
        try {
            const area = document.createElement('textarea');
            area.value = text;
            area.setAttribute('readonly', '');
            area.style.position = 'fixed';
            area.style.left = '-9999px';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
            document.body.removeChild(area);
            return !!ok;
        } catch (e) {
            return false;
        }
    };

    const closeSessionMenu = () => {
        setSessionMenu(null);
        setSessionSubOpen(false);
    };

    const closeProjectMenu = () => {
        setProjectMenu(null);
    };

    const openProjectMenuAt = (project, rect, anchorEl) => {
        closeSessionMenu();
        const rootEl = anchorEl && typeof anchorEl.closest === 'function' ? anchorEl.closest('.sag-root') : null;
        const bounds = rootEl ? rootEl.getBoundingClientRect() : null;
        const topLimit = bounds ? bounds.top : 0;
        const bottomLimit = bounds ? bounds.bottom : window.innerHeight;
        const estimatedHeight = 178;
        const spaceBelow = bottomLimit - rect.bottom - 10;
        const spaceAbove = rect.top - topLimit - 10;
        const up = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
        setProjectMenu({ id: project.id, up });
    };

    const toggleProjectMenu = (e, project) => {
        e.stopPropagation();
        if (projectMenu && projectMenu.id === project.id) {
            closeProjectMenu();
            return;
        }
        openProjectMenuAt(project, e.currentTarget.getBoundingClientRect(), e.currentTarget);
    };

    const commitProjectRename = () => {
        if (!projectEditing) return;
        const next = String(projectEditing.value == null ? '' : projectEditing.value).replace(/\s+/g, ' ').trim().slice(0, 40);
        const id = projectEditing.id;
        setProjectEditing(null);
        if (next && typeof onRenameProject === 'function') onRenameProject(id, next);
    };

    const startProjectRename = project => {
        closeProjectMenu();
        setProjectEditing({ id: project.id, value: project.name || '' });
    };

    const openSessionMenuAt = (s, rect, anchorEl) => {
        closeProjectMenu();
        // 菜单挂在 .sag-root 内且根壳 overflow:hidden，需要按根壳而非 window 计算上下翻转，避免靠底部的会话菜单被裁掉
        const rootEl = anchorEl && typeof anchorEl.closest === 'function' ? anchorEl.closest('.sag-root') : null;
        const bounds = rootEl ? rootEl.getBoundingClientRect() : null;
        const topLimit = bounds ? bounds.top : 0;
        const bottomLimit = bounds ? bounds.bottom : window.innerHeight;
        const estimatedHeight = s && s.archived ? 290 : 350;
        const spaceBelow = bottomLimit - rect.bottom - 10;
        const spaceAbove = rect.top - topLimit - 10;
        const up = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
        setSessionMenu({ id: s.id, up });
        setSessionSubOpen(false);
        setCopiedId(null);
    };

    const toggleSessionMenu = (e, s) => {
        e.stopPropagation();
        if (sessionMenu && sessionMenu.id === s.id) {
            closeSessionMenu();
            return;
        }
        openSessionMenuAt(s, e.currentTarget.getBoundingClientRect(), e.currentTarget);
    };

    const handleMenuPin = s => {
        closeSessionMenu();
        if (typeof onTogglePin === 'function') onTogglePin(s.id);
    };

    const handleMenuRename = s => {
        closeSessionMenu();
        setEditing({ id: s.id, value: s.title || t('session.newTitle') });
    };

    const handleMenuUnread = s => {
        closeSessionMenu();
        toggleUnread(s.id);
    };

    const handleMenuFork = s => {
        closeSessionMenu();
        if (typeof onFork === 'function') onFork(s.id);
    };

    const handleMenuCopyId = s => {
        setCopiedId(s.id);
        copyText(s.id);
        try {
            window.setTimeout(() => {
                setCopiedId(prev => (prev === s.id ? null : prev));
            }, 1300);
        } catch (e) { /* ignore */ }
    };

    const handleMenuOpenPanel = (s, panel) => {
        closeSessionMenu();
        if (typeof onOpenPanel === 'function') onOpenPanel(panel);
    };

    const handleMenuArchive = s => {
        closeSessionMenu();
        if (typeof onToggleArchive === 'function') onToggleArchive(s.id);
    };

    const handleMenuDelete = s => {
        closeSessionMenu();
        requestDelete(s);
    };

    const renderSession = (s, flat) => {
        if (!s) return null;
        const active = s.id === activeId;
        const isEditing = !!editing && editing.id === s.id;
        const sessTitle = s.title || t('session.newTitle');
        const isRunning = runningSet.has(s.id);
        const isUnread = unreadIds.includes(s.id);
        const menuOpen = !!sessionMenu && sessionMenu.id === s.id;
        const timeText = formatRelativeTime(s.updatedAt || s.createdAt);
        const canDrag = view.sort === 'manual' && !isEditing;
        return (
            <div
                key={s.id}
                role="listitem"
                className={`sag-session${active ? ' is-active' : ''}${s.archived ? ' is-archived' : ''}${s.isDraft ? ' is-draft' : ''}${flat ? ' sag-session--flat' : ''}${draggingId === s.id ? ' is-dragging' : ''}${menuOpen ? ' is-menu-open' : ''}`}
                data-archived={s.archived ? 'true' : undefined}
                data-draft={s.isDraft ? 'true' : undefined}
                data-session-id={s.id}
                data-unread={isUnread ? 'true' : undefined}
                draggable={canDrag}
                onDragStart={e => {
                    if (!canDrag) return;
                    draggingIdRef.current = s.id;
                    setDraggingId(s.id);
                    try {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', s.id);
                    } catch (err) { /* ignore */ }
                }}
                onDragOver={e => {
                    if (view.sort !== 'manual') return;
                    const from = draggingIdRef.current;
                    if (from && from !== s.id) {
                        e.preventDefault();
                        try { e.dataTransfer.dropEffect = 'move'; } catch (err) { /* ignore */ }
                    }
                }}
                onDrop={e => {
                    if (view.sort !== 'manual') return;
                    const from = draggingIdRef.current || (e.dataTransfer && e.dataTransfer.getData && e.dataTransfer.getData('text/plain'));
                    if (from && from !== s.id) {
                        e.preventDefault();
                        e.stopPropagation();
                        reorderManual(from, s.id);
                    }
                    draggingIdRef.current = null;
                    setDraggingId(null);
                }}
                onDragEnd={() => {
                    draggingIdRef.current = null;
                    setDraggingId(null);
                }}
                onClick={() => {
                    if (isEditing) return;
                    // 归档会话不可访问：点击只提示，不切换/不清未读
                    if (s.archived) {
                        closeSessionMenu();
                        if (typeof onArchivedBlocked === 'function') onArchivedBlocked(s);
                        return;
                    }
                    clearUnread(s.id);
                    if (typeof onSelect === 'function') onSelect(s.id);
                }}
                onDoubleClick={() => {
                    if (s.archived) return;
                    setEditing({ id: s.id, value: sessTitle });
                }}
                onContextMenu={e => {
                    if (isEditing) return;
                    e.preventDefault();
                    e.stopPropagation();
                    openSessionMenuAt(s, e.currentTarget.getBoundingClientRect(), e.currentTarget);
                }}
                title={sessTitle}
                data-testid="sag-session-item"
            >
                {s.pinned && (
                    <span className="sag-session-pin" aria-hidden="true"><Icon name="pin" size={12} /></span>
                )}
                {isRunning ? (
                    <span className="sag-session-running" title="后台运行中" data-testid="sag-session-running" aria-label="后台运行中" />
                ) : null}
                {isEditing ? (
                    <input
                        ref={renameRef}
                        className="sag-session-input"
                        value={editing.value}
                        maxLength={40}
                        onChange={e => setEditing(prev => (prev ? { ...prev, value: e.target.value } : prev))}
                        onClick={e => e.stopPropagation()}
                        onDoubleClick={e => e.stopPropagation()}
                        onBlur={commitRename}
                        onKeyDown={e => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                commitRename();
                            } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditing(null);
                            }
                        }}
                    />
                ) : (
                    <span className="sag-session-title">{sessTitle}</span>
                )}
                {!isEditing && isUnread ? (
                    <span className="sag-session-unread" title={t('未读')} aria-label={t('未读')} data-testid="sag-session-unread" />
                ) : null}
                {!isEditing && timeText ? (
                    <span className="sag-session-time">{timeText}</span>
                ) : null}
                {!isEditing && (
                    <span className="sag-session-actions">
                        <button
                            type="button"
                            className={`sag-session-act${menuOpen ? ' is-on' : ''}`}
                            title={t('更多')}
                            aria-label={t('更多')}
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            data-testid="sag-session-more-toggle"
                            onClick={e => toggleSessionMenu(e, s)}
                        >
                            <Icon name="more" size={16} />
                        </button>
                        <button
                            type="button"
                            className={`sag-session-act${s.archived ? ' is-on' : ''}`}
                            title={s.archived ? t('取消归档') : t('归档')}
                            aria-label={s.archived ? t('取消归档') : t('归档')}
                            aria-pressed={!!s.archived}
                            data-testid="sag-session-archive"
                            onClick={e => {
                                e.stopPropagation();
                                closeSessionMenu();
                                if (typeof onToggleArchive === 'function') onToggleArchive(s.id);
                            }}
                        >
                            <Icon name="archive" size={16} />
                        </button>
                        {!s.archived && (
                            <button
                                type="button"
                                className={`sag-session-act${s.pinned ? ' is-on' : ''}`}
                                title={s.pinned ? t('取消置顶') : t('置顶')}
                                aria-label={s.pinned ? t('取消置顶') : t('置顶')}
                                aria-pressed={!!s.pinned}
                                data-testid="sag-session-pin-toggle"
                                onClick={e => {
                                    e.stopPropagation();
                                    closeSessionMenu();
                                    if (typeof onTogglePin === 'function') onTogglePin(s.id);
                                }}
                            >
                                <Icon name="pin" size={16} />
                            </button>
                        )}
                    </span>
                )}
                {menuOpen && !isEditing && (
                    <div
                        className={`sag-session-menu${sessionMenu.up ? ' is-up' : ''}`}
                        role="menu"
                        data-testid="sag-session-menu"
                        onClick={e => e.stopPropagation()}
                        onDoubleClick={e => e.stopPropagation()}
                        onContextMenu={e => { e.preventDefault(); e.stopPropagation(); }}
                    >
                        {!s.archived && (
                            <button
                                type="button"
                                className="sag-session-menu-item"
                                role="menuitem"
                                data-testid="sag-session-menu-pin"
                                onClick={() => handleMenuPin(s)}
                            >
                                <span className="sag-session-menu-ico"><Icon name="pin" size={16} /></span>
                                <span className="sag-session-menu-label">{s.pinned ? t('取消置顶') : t('置顶会话')}</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="sag-session-menu-item"
                            role="menuitem"
                            data-testid="sag-session-menu-rename"
                            onClick={() => handleMenuRename(s)}
                        >
                            <span className="sag-session-menu-ico"><Icon name="edit" size={16} /></span>
                            <span className="sag-session-menu-label">{t('重命名')}</span>
                            <span className="sag-session-menu-shortcut">{'Ctrl + Alt + G'}</span>
                        </button>
                        {!s.archived && (
                            <button
                                type="button"
                                className="sag-session-menu-item"
                                role="menuitem"
                                data-testid="sag-session-menu-unread"
                                onClick={() => handleMenuUnread(s)}
                            >
                                <span className="sag-session-menu-ico"><Icon name="mail" size={16} /></span>
                                <span className="sag-session-menu-label">{isUnread ? t('标为已读') : t('标为未读')}</span>
                                <span className="sag-session-menu-shortcut">{'Ctrl + Shift + U'}</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="sag-session-menu-item"
                            role="menuitem"
                            data-testid="sag-session-menu-fork"
                            onClick={() => handleMenuFork(s)}
                        >
                            <span className="sag-session-menu-ico"><Icon name="branch" size={16} /></span>
                            <span className="sag-session-menu-label">{t('分叉会话')}</span>
                            <span className="sag-session-menu-shortcut">{'Ctrl + Alt + F'}</span>
                        </button>
                        <div className="sag-session-menu-sep" role="separator" />
                        <button
                            type="button"
                            className="sag-session-menu-item"
                            role="menuitem"
                            data-testid="sag-session-menu-copy-id"
                            onClick={() => handleMenuCopyId(s)}
                        >
                            <span className="sag-session-menu-ico"><Icon name="copy" size={16} /></span>
                            <span className="sag-session-menu-label">{copiedId === s.id ? t('已复制 Session ID') : t('复制 Session ID')}</span>
                        </button>
                        <div
                            className={`sag-session-menu-subwrap${sessionSubOpen ? ' is-open' : ''}`}
                            onMouseEnter={() => setSessionSubOpen(true)}
                            onMouseLeave={() => setSessionSubOpen(false)}
                        >
                            <button
                                type="button"
                                className="sag-session-menu-item is-sub"
                                role="menuitem"
                                aria-haspopup="menu"
                                aria-expanded={sessionSubOpen}
                                data-testid="sag-session-menu-open-in"
                                onClick={e => {
                                    e.stopPropagation();
                                    setSessionSubOpen(true);
                                }}
                            >
                                <span className="sag-session-menu-ico"><Icon name="external" size={16} /></span>
                                <span className="sag-session-menu-label">{t('在应用中打开')}</span>
                                <span className="sag-session-menu-caret" aria-hidden="true"><Icon name="chevronRight" size={13} /></span>
                            </button>
                            <div className="sag-session-menu-submenu" role="menu" data-testid="sag-session-submenu">
                                <div className="sag-session-menu-subpanel">
                                    <button
                                        type="button"
                                        className="sag-session-menu-item"
                                        role="menuitem"
                                        data-testid="sag-session-open-files"
                                        onClick={() => handleMenuOpenPanel(s, 'files')}
                                    >
                                        <span className="sag-session-menu-ico"><Icon name="external" size={16} /></span>
                                        <span className="sag-session-menu-label">{t('文件资源管理器')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        className="sag-session-menu-item"
                                        role="menuitem"
                                        data-testid="sag-session-open-terminal"
                                        onClick={() => handleMenuOpenPanel(s, 'terminal')}
                                    >
                                        <span className="sag-session-menu-ico"><Icon name="external" size={16} /></span>
                                        <span className="sag-session-menu-label">{'Git Bash'}</span>
                                    </button>
                                </div>
                            </div>
                        </div>
                        <div className="sag-session-menu-sep" role="separator" />
                        <button
                            type="button"
                            className="sag-session-menu-item"
                            role="menuitem"
                            data-testid="sag-session-menu-archive"
                            onClick={() => handleMenuArchive(s)}
                        >
                            <span className="sag-session-menu-ico"><Icon name="archive" size={16} /></span>
                            <span className="sag-session-menu-label">{s.archived ? t('取消归档') : t('归档会话')}</span>
                            <span className="sag-session-menu-shortcut">{'Ctrl + Shift + A'}</span>
                        </button>
                        <div className="sag-session-menu-sep" role="separator" />
                        <button
                            type="button"
                            className="sag-session-menu-item is-danger"
                            role="menuitem"
                            data-testid="sag-session-menu-delete"
                            onClick={() => handleMenuDelete(s)}
                        >
                            <span className="sag-session-menu-ico"><Icon name="trash" size={16} /></span>
                            <span className="sag-session-menu-label">{t('删除会话')}</span>
                        </button>
                    </div>
                )}
            </div>
        );
    };

    const renderClosingDraft = s => (
        <div
            key={`closing-${s.id}`}
            role="listitem"
            aria-hidden="true"
            className="sag-session is-draft is-closing"
            data-testid="sag-session-closing"
            data-session-id={s.id}
            data-closing="true"
        >
            <span className="sag-session-title">{s.title || t('新会话')}</span>
            <span className="sag-session-time">{formatRelativeTime(s.updatedAt || Date.now())}</span>
        </div>
    );

    const renderSessionsWithClosing = (currentSessions, closing, flat) => [
        ...currentSessions.filter(s => s.isDraft).map(s => renderSession(s, flat)),
        ...closing.map(s => renderClosingDraft(s)),
        ...currentSessions.filter(s => !s.isDraft).map(s => renderSession(s, flat))
    ];

    const renderWorkspaceGroup = ({ project, sessions: groupSessions }) => {
        const active = project.id === currentProjectId;
        const bound = project.scratchProject && project.scratchProject.id ? project.scratchProject : null;
        const projectRunning = runningProjectIds.has(project.id);
        const isExpanded = !!expandedProjects[project.id];
        const closing = closingByProject.get(project.id) || [];
        const limit = 5;
        const limited = !query && !isExpanded && groupSessions.length > limit;
        const shownSessions = limited ? groupSessions.slice(0, limit) : groupSessions;
        const remaining = groupSessions.length - shownSessions.length;
        const isProjectEditing = !!projectEditing && projectEditing.id === project.id;
        const projectMenuOpen = !!projectMenu && projectMenu.id === project.id;
        return (
            <div
                key={project.id}
                className={`sag-workspace-group${active ? ' is-active' : ''}`}
                data-testid="sag-workspace-group"
                data-project-id={project.id}
            >
                <div
                    role="listitem"
                    className={`sag-project${active ? ' is-active' : ''}${isProjectEditing ? ' is-editing' : ''}${projectMenuOpen ? ' is-menu-open' : ''}`}
                    onClick={() => {
                        if (isProjectEditing) return;
                        if (projectMenuOpen) closeProjectMenu();
                        if (!active && typeof onSelectProject === 'function') onSelectProject(project.id);
                    }}
                    onContextMenu={e => {
                        if (isProjectEditing) return;
                        e.preventDefault();
                        e.stopPropagation();
                        openProjectMenuAt(project, e.currentTarget.getBoundingClientRect(), e.currentTarget);
                    }}
                    title={`${project.name} · ${bound ? `绑定 ${bound.title || bound.id}` : '未绑定 Scratch 项目'}`}
                    data-testid="sag-project-item"
                >
                    <span className="sag-project-ico">
                        <Icon name="folder" size={16} />
                    </span>
                    <span className="sag-project-text">
                        <span className="sag-project-name-row">
                            {isProjectEditing ? (
                                <input
                                    ref={projectRenameRef}
                                    className="sag-project-name-input"
                                    value={projectEditing.value}
                                    maxLength={40}
                                    onChange={e => setProjectEditing(prev => (prev ? { ...prev, value: e.target.value } : prev))}
                                    onClick={e => e.stopPropagation()}
                                    onDoubleClick={e => e.stopPropagation()}
                                    onBlur={commitProjectRename}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            commitProjectRename();
                                        } else if (e.key === 'Escape') {
                                            e.preventDefault();
                                            setProjectEditing(null);
                                        }
                                    }}
                                    data-testid="sag-project-rename-input"
                                />
                            ) : (
                                <span className="sag-project-name">{project.name}</span>
                            )}
                            {projectRunning ? (
                                <span className="sag-project-running" title="该项目有会话在后台运行" data-testid="sag-project-running" />
                            ) : null}
                        </span>
                    </span>
                    {!isProjectEditing && (
                        <span className="sag-project-actions">
                            <button
                                type="button"
                                className={`sag-project-act${projectMenuOpen ? ' is-on' : ''}`}
                                title={t('更多')}
                                aria-label={`${project.name} ${t('更多')}`}
                                aria-haspopup="menu"
                                aria-expanded={projectMenuOpen}
                                onClick={e => toggleProjectMenu(e, project)}
                                data-testid="sag-project-more"
                            >
                                <Icon name="more" size={16} />
                            </button>
                            <button
                                type="button"
                                className="sag-project-act"
                                title="编辑项目 / 绑定 Scratch 项目"
                                aria-label={`编辑 ${project.name}`}
                                onClick={e => {
                                    e.stopPropagation();
                                    closeProjectMenu();
                                    if (typeof onEditProject === 'function') onEditProject(project.id);
                                }}
                                data-testid="sag-project-edit"
                            >
                                <Icon name="edit" size={16} />
                            </button>
                            <button
                                type="button"
                                className="sag-project-act"
                                title="在该项目中新建会话"
                                aria-label={`在 ${project.name} 中新建会话`}
                                onClick={e => {
                                    e.stopPropagation();
                                    closeProjectMenu();
                                    if (typeof onNewInProject === 'function') onNewInProject(project.id);
                                }}
                                data-testid="sag-project-new-session"
                            >
                                <Icon name="plusCircle" size={16} />
                            </button>
                        </span>
                    )}
                    {projectMenuOpen && !isProjectEditing && (
                        <div
                            className={`sag-session-menu sag-project-menu${projectMenu.up ? ' is-up' : ''}`}
                            role="menu"
                            data-testid="sag-project-menu"
                            onClick={e => e.stopPropagation()}
                            onDoubleClick={e => e.stopPropagation()}
                            onContextMenu={e => { e.preventDefault(); e.stopPropagation(); }}
                        >
                            <button
                                type="button"
                                className="sag-session-menu-item"
                                role="menuitem"
                                data-testid="sag-project-menu-rename"
                                onClick={() => startProjectRename(project)}
                            >
                                <span className="sag-session-menu-ico"><Icon name="edit" size={16} /></span>
                                <span className="sag-session-menu-label">{t('重命名')}</span>
                            </button>
                            <button
                                type="button"
                                className={`sag-session-menu-item${bound ? '' : ' is-disabled'}`}
                                role="menuitem"
                                aria-disabled={!bound}
                                title={bound ? '在文件管理器中显示绑定的 Scratch 项目' : '未绑定 Scratch 项目'}
                                data-testid="sag-project-menu-reveal"
                                onClick={() => {
                                    closeProjectMenu();
                                    if (typeof onRevealProject === 'function') onRevealProject(project.id);
                                }}
                            >
                                <span className="sag-session-menu-ico"><Icon name="folder" size={16} /></span>
                                <span className="sag-session-menu-label">{t('在文件夹显示')}</span>
                            </button>
                            <button
                                type="button"
                                className="sag-session-menu-item"
                                role="menuitem"
                                data-testid="sag-project-menu-archive-all"
                                onClick={() => {
                                    closeProjectMenu();
                                    if (typeof onArchiveProjectSessions === 'function') onArchiveProjectSessions(project.id);
                                }}
                            >
                                <span className="sag-session-menu-ico"><Icon name="archive" size={16} /></span>
                                <span className="sag-session-menu-label">{t('归档所有会话')}</span>
                            </button>
                            <div className="sag-session-menu-sep" role="separator" />
                            <button
                                type="button"
                                className="sag-session-menu-item is-danger"
                                role="menuitem"
                                data-testid="sag-project-menu-delete"
                                onClick={() => {
                                    closeProjectMenu();
                                    if (typeof onDeleteProject === 'function') onDeleteProject(project.id);
                                }}
                            >
                                <span className="sag-session-menu-ico"><Icon name="trash" size={16} /></span>
                                <span className="sag-session-menu-label">{t('删除工作区')}</span>
                            </button>
                        </div>
                    )}
                </div>
                <div className="sag-sessions" role="list">
                    {active && !query && groupSessions.length === 0 && closing.length === 0 ? (
                        <div className="sag-session-empty">{t('该项目还没有会话')}</div>
                    ) : null}
                    {renderSessionsWithClosing(shownSessions, closing, false)}
                    {limited ? (
                        <button
                            type="button"
                            className="sag-session-more"
                            data-testid="sag-session-more"
                            onClick={e => {
                                e.stopPropagation();
                                setExpandedProjects(prev => ({ ...prev, [project.id]: true }));
                            }}
                        >
                            {t('展开其余 {n} 个会话', { n: remaining })}
                        </button>
                    ) : null}
                    {!limited && !query && isExpanded && groupSessions.length > limit ? (
                        <button
                            type="button"
                            className="sag-session-more"
                            data-testid="sag-session-less"
                            onClick={e => {
                                e.stopPropagation();
                                setExpandedProjects(prev => ({ ...prev, [project.id]: false }));
                            }}
                        >
                            {t('收起会话')}
                        </button>
                    ) : null}
                </div>
            </div>
        );
    };

    const renderUnassignedGroup = () => {
        const hasCurrent = unassignedSessions.length > 0;
        const hasClosing = closingUnassigned.length > 0;
        if (!hasCurrent && !hasClosing) return null;
        const closingGroup = !hasCurrent && hasClosing;
        return (
            <div
                className={`sag-workspace-group sag-workspace-group--unassigned${closingGroup ? ' is-closing' : ''}`}
                data-testid="sag-unassigned-group"
                data-closing={closingGroup ? 'true' : undefined}
            >
                <div className="sag-unassigned-inner">
                    <div className="sag-unassigned-head" role="listitem">
                        <span className="sag-unassigned-title" data-testid="sag-unassigned-title">{t('未归属会话')}</span>
                        <span className="sag-unassigned-count">{unassignedSessions.length + closingUnassigned.length}</span>
                    </div>
                    <div className="sag-sessions" role="list">
                        {renderSessionsWithClosing(unassignedSessions, closingUnassigned, false)}
                    </div>
                </div>
            </div>
        );
    };

    const viewSections = getViewSections();

    return (
        <aside className="sag-sidebar" data-testid="sag-sidebar">
            <div className="sag-sidebar-head">
                <button
                    type="button"
                    className="sag-brand"
                    onClick={() => { if (typeof onHome === 'function') onHome(); }}
                    title={t('返回首页')}
                    data-testid="sag-brand"
                >
                    <span className="sag-brand-mark" aria-hidden="true"><BrandGlyph size={15} /></span>
                    <span className="sag-brand-name">SKY Agent</span>
                    <span className="sag-brand-tag">v4</span>
                </button>
                <button
                    type="button"
                    className="sag-iconbtn"
                    onClick={() => { if (typeof onToggleCollapse === 'function') onToggleCollapse(); }}
                    title={t('nav.collapseSidebar')}
                    aria-label={t('nav.collapseSidebar')}
                    data-testid="sag-sidebar-collapse"
                >
                    <Icon name="sidebar" size={16} />
                </button>
            </div>

            <button
                type="button"
                className={`sag-newbtn${newActive ? ' is-active' : ''}`}
                onClick={() => { if (typeof onNew === 'function') onNew(); }}
                title={t('新会话')}
                data-testid="sag-new-session"
            >
                <span className="sag-newbtn-ico" aria-hidden="true"><Icon name="plusCircle" size={16} /></span>
                <span className="sag-newbtn-label">{t('新会话')}</span>
                <span className="sag-newbtn-shortcut" aria-hidden="true">Ctrl + N</span>
            </button>

            <NavList page={page} onNav={onNav} collapsed={false} />

            <div className={`sag-sidebar-scroll${(sessionMenu || projectMenu || viewOpen) ? ' is-menu-open' : ''}`}>
                <div className="sag-ws-header" ref={wsHeaderRef}>
                    <span className="sag-ws-title">{t('工作区')}</span>
                    <span className="sag-ws-actions">
                        <button
                            type="button"
                            className={`sag-ws-act${searchOpen ? ' is-active' : ''}`}
                            onClick={toggleSearch}
                            title={t('搜索')}
                            aria-label={t('搜索')}
                            aria-pressed={searchOpen}
                            data-testid="sag-sidebar-search-toggle"
                        >
                            <Icon name="search" size={16} />
                        </button>
                        <button
                            type="button"
                            className={`sag-ws-act${viewOpen ? ' is-active' : ''}`}
                            onClick={() => setViewOpen(v => !v)}
                            title={t('视图选项')}
                            aria-label={t('视图选项')}
                            aria-haspopup="menu"
                            aria-expanded={viewOpen}
                            data-testid="sag-sidebar-view-toggle"
                        >
                            <Icon name="model" size={16} />
                        </button>
                        <button
                            type="button"
                            className="sag-ws-act"
                            onClick={() => { if (typeof onCreateProject === 'function') onCreateProject(); }}
                            title={t('添加工作区')}
                            aria-label={t('添加工作区')}
                            data-testid="sag-project-add"
                        >
                            <Icon name="workspaceAdd" size={16} />
                        </button>
                    </span>
                    {viewOpen && (
                        <div
                            className="sag-view-menu"
                            role="menu"
                            aria-label={t('视图选项')}
                            data-testid="sag-view-menu"
                        >
                            {viewSections.map((section, sectionIndex) => (
                                <React.Fragment key={section.key}>
                                    {sectionIndex > 0 ? <div className="sag-view-sep" role="separator" /> : null}
                                    <div className="sag-view-section-label">{section.label}</div>
                                    {section.options.map(option => {
                                        const selected = view[section.key] === option.value;
                                        return (
                                            <button
                                                key={option.value}
                                                type="button"
                                                role="menuitemradio"
                                                aria-checked={selected}
                                                className={`sag-view-item${selected ? ' is-active' : ''}`}
                                                data-testid={`sag-view-${section.key}-${option.value}`}
                                                onClick={() => selectViewOption(section.key, option.value)}
                                            >
                                                <span className="sag-view-ico"><Icon name={option.icon} size={15} /></span>
                                                <span className="sag-view-label">{option.label}</span>
                                                {selected ? (
                                                    <span className="sag-view-check" aria-hidden="true"><Icon name="check" size={14} /></span>
                                                ) : null}
                                            </button>
                                        );
                                    })}
                                </React.Fragment>
                            ))}
                        </div>
                    )}
                </div>

                {searchOpen && (
                    <div className="sag-sidebar-search">
                        <span className="sag-sidebar-search-ico" aria-hidden="true"><Icon name="search" size={13} /></span>
                        <input
                            ref={searchRef}
                            className="sag-sidebar-search-input"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            placeholder={t('搜索会话')}
                            aria-label={t('搜索会话')}
                            data-testid="sag-sidebar-search-input"
                            onKeyDown={e => {
                                if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setSearchOpen(false);
                                    setSearchQuery('');
                                }
                            }}
                        />
                        <button
                            type="button"
                            className="sag-sidebar-search-clear"
                            title={searchQuery ? t('清除') : t('关闭')}
                            aria-label={searchQuery ? t('清除') : t('关闭')}
                            data-testid="sag-sidebar-search-clear"
                            onClick={clearSearch}
                        >
                            <Icon name="close" size={12} />
                        </button>
                    </div>
                )}

                {view.grouping === 'flat' ? (
                    <div className="sag-workspaces sag-workspaces--flat" data-testid="sag-project-list">
                        <div className="sag-sessions sag-sessions--flat" role="list">
                            {query && visibleSessions.length === 0 ? (
                                <div className="sag-session-empty sag-search-empty" data-testid="sag-search-empty">{t('没有匹配的会话')}</div>
                            ) : null}
                            {!query && visibleSessions.length === 0 && closingVisible.length === 0 ? (
                                <div className="sag-session-empty">{t('还没有会话')}</div>
                            ) : null}
                            {renderSessionsWithClosing(visibleSessions, closingVisible, true)}
                        </div>
                    </div>
                ) : query && shownGroups.length === 0 && unassignedSessions.length === 0 ? (
                    <div className="sag-session-empty sag-search-empty" data-testid="sag-search-empty">{t('没有匹配的会话')}</div>
                ) : projects.length === 0 && unassignedSessions.length === 0 && closingUnassigned.length === 0 ? (
                    <div className="sag-workspace-empty" data-testid="sag-workspace-empty">
                        <div className="sag-session-empty">{t('还没有项目')}</div>
                        <button
                            type="button"
                            className="sag-workspace-empty-btn"
                            onClick={() => { if (typeof onCreateProject === 'function') onCreateProject(); }}
                            data-testid="sag-workspace-empty-create"
                        >
                            {t('新建项目')}
                        </button>
                    </div>
                ) : (
                    <div
                        className={`sag-workspaces sag-workspaces--${view.grouping}`}
                        role="list"
                        data-testid="sag-project-list"
                    >
                        {renderUnassignedGroup()}
                        {shownGroups.map(group => renderWorkspaceGroup(group))}
                    </div>
                )}
            </div>

            <div className="sag-sidebar-foot">
                <AccountControl
                    account={account}
                    collapsed={false}
                    onOpenSettings={onOpenSettings}
                    onRequestAccountAuth={onRequestAccountAuth}
                    onRevokeAccount={onRevokeAccount}
                />
            </div>

            {confirm && (
                <div
                    className="sag-confirm-mask"
                    role="presentation"
                    onClick={() => setConfirm(null)}
                >
                    <div
                        className="sag-confirm"
                        role="alertdialog"
                        aria-modal="true"
                        aria-label={t('删除会话')}
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="sag-confirm-title">{t('删除这个会话？')}</div>
                        <div className="sag-confirm-text">
                            {t('「{title}」中的全部消息与附件记录将被移除，且无法恢复。', { title: confirm.title })}
                        </div>
                        <div className="sag-confirm-actions">
                            <button type="button" className="sag-btn sag-btn--ghost sag-btn--sm" onClick={() => setConfirm(null)}>
                                {t('取消')}
                            </button>
                            <button
                                type="button"
                                className="sag-btn sag-btn--danger sag-btn--sm"
                                data-testid="sag-confirm-delete"
                                onClick={() => {
                                    const id = confirm.id;
                                    setConfirm(null);
                                    if (typeof onDelete === 'function') onDelete(id);
                                }}
                            >
                                {t('删除')}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </aside>
    );
}

export function Rail({
    page,
    projectTitle,
    onNew,
    onOpenSettings,
    onHome,
    onNav,
    onToggleCollapse,
    account,
    onRequestAccountAuth,
    onRevokeAccount
}) {
    const title = String(projectTitle || '').trim() || 'SKYEditor';
    return (
        <aside className="sag-rail" data-testid="sag-rail">
            <button
                type="button"
                className="sag-brand"
                style={{ flex: 'none', width: 34, padding: 0, justifyContent: 'center' }}
                onClick={() => { if (typeof onHome === 'function') onHome(); }}
                title={'SKY Agent · ' + title}
            >
                <span className="sag-brand-mark" aria-hidden="true"><BrandGlyph size={15} /></span>
            </button>
            <button
                type="button"
                className="sag-iconbtn"
                onClick={() => { if (typeof onNew === 'function') onNew(); }}
                title={t('nav.newSession')}
                aria-label={t('nav.newSession')}
                data-testid="sag-rail-new"
            >
                <Icon name="plus" size={16} />
            </button>
            <div style={{ height: 4 }} />
            <NavList page={page} onNav={onNav} collapsed />
            <div style={{ flex: 1 }} />
            <AccountControl
                account={account}
                collapsed
                onOpenSettings={onOpenSettings}
                onRequestAccountAuth={onRequestAccountAuth}
                onRevokeAccount={onRevokeAccount}
            />
            <button
                type="button"
                className="sag-iconbtn"
                onClick={() => { if (typeof onToggleCollapse === 'function') onToggleCollapse(); }}
                title={t('nav.expandSidebar')}
                aria-label={t('nav.expandSidebar')}
                data-testid="sag-rail-expand"
            >
                <Icon name="panel" size={16} />
            </button>
        </aside>
    );
}