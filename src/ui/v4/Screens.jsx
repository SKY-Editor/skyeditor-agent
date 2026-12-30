/**
 * SKY Agent v4 UI — 页面级组件
 * HomeScreen（信息流首页）/ NewChatScreen（独立的新建会话页）/
 * PluginsPage / PickerPage / RestoreTip / LoadingPane
 */
import React from 'react';
import { t } from '../../i18n/index.js';
import { Icon, BrandGlyph, Loader, greetingWord } from './primitives.jsx';

/** 信息流时间：刚刚 / N 分钟前 / N 小时前 / 昨天 / M月D日 */
function formatFeedTime(ts) {
    const n = Number(ts) || 0;
    if (!n) return '';
    const now = Date.now();
    const diff = Math.max(0, now - n);
    if (diff < 60 * 1000) return t('刚刚');
    if (diff < 60 * 60 * 1000) return t('{n} 分钟前', { n: Math.max(1, Math.floor(diff / (60 * 1000))) });
    if (diff < 24 * 60 * 60 * 1000) return t('{n} 小时前', { n: Math.max(1, Math.floor(diff / (60 * 60 * 1000))) });
    const d = new Date(n);
    const today = new Date(now);
    const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    if (n >= startOfToday - 24 * 60 * 60 * 1000) return t('昨天');
    if (d.getFullYear() === today.getFullYear()) return t('{m}月{d}日', { m: d.getMonth() + 1, d: d.getDate() });
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

function countLabel(n) {
    return typeof n === 'number' && n > 0 ? t('{n} 条消息', { n }) : t('空会话');
}

/** 首页：信息流（最近会话 + 项目动态）+ 快捷新建会话入口 + 侧边工作区/快捷入口 */
export function HomeScreen({
    userName,
    firstMeet,
    sessions,
    projects,
    activeProjectId,
    onNewSession,
    onSelectSession,
    onNewInProject,
    onSelectProject,
    onCreateProject,
    onOpenPlugins,
    onOpenSettings,
    onOpenModelSettings
}) {
    const name = typeof userName === 'string' ? userName.trim() : '';
    const greeting = t('{greet}！欢迎回来{namePart}！', {
        greet: greetingWord(),
        namePart: name ? `，${name}` : ''
    });
    const [filter, setFilter] = React.useState('all');

    const safeProjects = React.useMemo(
        () => (Array.isArray(projects) ? projects.filter(p => p && p.id) : []),
        [projects]
    );
    const projectMap = React.useMemo(() => {
        const map = new Map();
        safeProjects.forEach(p => map.set(p.id, p));
        return map;
    }, [safeProjects]);
    const visibleSessions = React.useMemo(() => (
        (Array.isArray(sessions) ? sessions : [])
            .filter(s => s && s.id && !s.isDraft && !s.archived)
            .slice()
            .sort((a, b) => (Number(b.updatedAt) || Number(b.createdAt) || 0) - (Number(a.updatedAt) || Number(a.createdAt) || 0))
            .slice(0, 30)
    ), [sessions]);

    const sessionEvents = React.useMemo(() => visibleSessions.map(s => {
        const project = s.workspaceProjectId ? (projectMap.get(s.workspaceProjectId) || null) : null;
        return {
            key: `session-${s.id}`,
            kind: 'session',
            ts: Number(s.updatedAt) || Number(s.createdAt) || 0,
            session: s,
            project
        };
    }), [visibleSessions, projectMap]);

    const projectEvents = React.useMemo(() => safeProjects.map(project => {
        const projectSessions = visibleSessions.filter(s => s.workspaceProjectId === project.id);
        const latest = projectSessions[0] || null;
        const ts = Math.max(Number(project.updatedAt) || 0, Number(project.createdAt) || 0, latest ? (Number(latest.updatedAt) || 0) : 0);
        return {
            key: `project-${project.id}`,
            kind: 'project',
            ts,
            project,
            count: projectSessions.length,
            latest
        };
    }).sort((a, b) => (b.ts || 0) - (a.ts || 0)), [safeProjects, visibleSessions]);

    const projectCounts = React.useMemo(() => {
        const counts = new Map();
        visibleSessions.forEach(s => {
            if (s.workspaceProjectId) counts.set(s.workspaceProjectId, (counts.get(s.workspaceProjectId) || 0) + 1);
        });
        return counts;
    }, [visibleSessions]);

    const feedItems = React.useMemo(() => {
        let list;
        if (filter === 'sessions') list = sessionEvents.slice();
        else if (filter === 'projects') list = projectEvents.slice();
        else list = [...sessionEvents, ...projectEvents];
        return list.sort((a, b) => {
            const diff = (Number(b.ts) || 0) - (Number(a.ts) || 0);
            if (diff !== 0) return diff;
            if (a.kind !== b.kind) return a.kind === 'project' ? -1 : 1;
            return 0;
        });
    }, [filter, sessionEvents, projectEvents]);

    const tabs = [
        { key: 'all', label: t('全部'), count: sessionEvents.length + projectEvents.length },
        { key: 'sessions', label: t('会话'), count: sessionEvents.length },
        { key: 'projects', label: t('项目'), count: projectEvents.length }
    ];

    const handleNewSession = () => { if (typeof onNewSession === 'function') onNewSession(); };
    const handleCreateProject = () => { if (typeof onCreateProject === 'function') onCreateProject(); };

    return (
        <div className="sag-feed" data-testid="sag-home" data-first-meet={firstMeet ? 'true' : 'false'}>
            <div className="sag-feed-inner">
                <header className="sag-feed-head">
                    <div className="sag-feed-head-text">
                        <div className="sag-feed-eyebrow">
                            <span className="sag-brand-mark sag-feed-eyebrow-mark" aria-hidden="true"><BrandGlyph size={13} /></span>
                            <span>SKY Agent</span>
                            <span className="sag-feed-pill">{t('预览版')}</span>
                        </div>
                        <h1 className="sag-feed-title">{t('首页')}</h1>
                        <p className="sag-feed-sub" data-testid="sag-home-greet">{greeting}</p>
                    </div>
                    <div className="sag-feed-head-actions">
                        <button
                            type="button"
                            className="sag-btn sag-btn--primary"
                            onClick={handleNewSession}
                            data-testid="sag-feed-new-session"
                        >
                            <Icon name="plus" size={14} />
                            {t('新建会话')}
                        </button>
                    </div>
                </header>

                <button
                    type="button"
                    className="sag-feed-compose"
                    onClick={handleNewSession}
                    data-testid="sag-feed-compose"
                >
                    <span className="sag-feed-compose-ico" aria-hidden="true"><Icon name="plusCircle" size={18} /></span>
                    <span className="sag-feed-compose-text">
                        <strong>{t('开始新的会话')}</strong>
                        <span>{t('描述你想搭建或修改的 Scratch 项目，/ 调用指令，@ 引用文件')}</span>
                    </span>
                    <span className="sag-feed-compose-go" aria-hidden="true"><Icon name="arrowRight" size={15} /></span>
                </button>

                {firstMeet ? (
                    <div className="sag-feed-firstmeet" data-testid="sag-home-firstmeet">
                        <i aria-hidden="true" />
                        <span>{name ? t('初次见面，{name}！这里是你的会话与项目动态。', { name }) : t('初次见面！这里是你的会话与项目动态。')}</span>
                    </div>
                ) : null}

                <div className="sag-feed-layout">
                    <main className="sag-feed-main">
                        <div className="sag-feed-tabs" role="tablist" aria-label={t('信息流筛选')}>
                            {tabs.map(tab => (
                                <button
                                    key={tab.key}
                                    type="button"
                                    role="tab"
                                    aria-selected={filter === tab.key}
                                    className={`sag-feed-tab${filter === tab.key ? ' is-active' : ''}`}
                                    onClick={() => setFilter(tab.key)}
                                    data-testid={`sag-feed-tab-${tab.key}`}
                                >
                                    <span>{tab.label}</span>
                                    <em>{tab.count}</em>
                                </button>
                            ))}
                        </div>

                        <div className="sag-feed-list" data-testid="sag-feed-list">
                            {feedItems.length === 0 ? (
                                <div className="sag-feed-empty" data-testid="sag-feed-empty">
                                    <span className="sag-feed-empty-ico" aria-hidden="true"><Icon name="chat" size={20} /></span>
                                    <strong>{filter === 'projects' ? t('还没有工作区项目') : t('还没有会话动态')}</strong>
                                    <span>{filter === 'projects' ? t('创建一个工作区项目，把会话与 Scratch 项目整理到一起。') : t('开始一段新的对话，最近的会话会出现在这里。')}</span>
                                    {filter === 'projects' ? (
                                        <button type="button" className="sag-btn sag-btn--primary sag-btn--sm" onClick={handleCreateProject} data-testid="sag-feed-empty-create-project">
                                            <Icon name="folderPlus" size={13} />{t('新建项目')}
                                        </button>
                                    ) : (
                                        <button type="button" className="sag-btn sag-btn--primary sag-btn--sm" onClick={handleNewSession} data-testid="sag-feed-empty-new-session">
                                            <Icon name="plus" size={13} />{t('新建会话')}
                                        </button>
                                    )}
                                </div>
                            ) : feedItems.map(item => {
                                if (item.kind === 'session') {
                                    const s = item.session;
                                    const title = s.title || t('未命名会话');
                                    const preview = typeof s.preview === 'string' ? s.preview.trim() : '';
                                    return (
                                        <button
                                            key={item.key}
                                            type="button"
                                            className="sag-feed-item sag-feed-item--session"
                                            onClick={() => { if (typeof onSelectSession === 'function') onSelectSession(s.id); }}
                                            data-testid="sag-feed-item"
                                            data-feed-kind="session"
                                            data-session-id={s.id}
                                        >
                                            <span className="sag-feed-item-ico" aria-hidden="true"><Icon name={s.pinned ? 'pin' : 'chat'} size={16} /></span>
                                            <span className="sag-feed-item-body">
                                                <span className="sag-feed-item-meta">
                                                    <span className="sag-feed-item-source">{item.project ? item.project.name : t('未归属会话')}</span>
                                                    <i aria-hidden="true" />
                                                    <span>{countLabel(s.messageCount)}</span>
                                                    <i aria-hidden="true" />
                                                    <span>{formatFeedTime(s.updatedAt || s.createdAt)}</span>
                                                    {s.pinned ? <span className="sag-feed-badge">{t('置顶')}</span> : null}
                                                </span>
                                                <strong className="sag-feed-item-title">{title}</strong>
                                                <span className={`sag-feed-item-preview${preview ? '' : ' is-muted'}`}>
                                                    {preview || t('打开会话继续查看')}
                                                </span>
                                            </span>
                                            <span className="sag-feed-item-go" aria-hidden="true"><Icon name="chevronRight" size={15} /></span>
                                        </button>
                                    );
                                }
                                const p = item.project;
                                const bound = !!(p.scratchProject && p.scratchProject.id);
                                return (
                                    <article
                                        key={item.key}
                                        className="sag-feed-item sag-feed-item--project"
                                        data-testid="sag-feed-item"
                                        data-feed-kind="project"
                                        data-project-id={p.id}
                                    >
                                        <span className="sag-feed-item-ico" aria-hidden="true"><Icon name="folder" size={16} /></span>
                                        <div className="sag-feed-item-body">
                                            <span className="sag-feed-item-meta">
                                                <span className="sag-feed-item-source">{t('工作区项目')}</span>
                                                <i aria-hidden="true" />
                                                <span>{bound ? t('已绑定 Scratch 项目') : t('未绑定 Scratch 项目')}</span>
                                                <i aria-hidden="true" />
                                                <span>{t('{n} 个会话', { n: item.count })}</span>
                                                <i aria-hidden="true" />
                                                <span>{formatFeedTime(item.ts)}</span>
                                            </span>
                                            <strong className="sag-feed-item-title">{p.name || t('未命名项目')}</strong>
                                            <span className={`sag-feed-item-preview${item.latest ? '' : ' is-muted'}`}>
                                                {item.latest
                                                    ? t('最近会话：{title}', { title: item.latest.title || t('未命名会话') })
                                                    : t('还没有会话，从这里开始第一个项目内会话。')}
                                            </span>
                                            <div className="sag-feed-item-actions">
                                                <button
                                                    type="button"
                                                    className="sag-btn sag-btn--sm"
                                                    onClick={() => { if (typeof onNewInProject === 'function') onNewInProject(p.id); }}
                                                    data-testid="sag-feed-project-new"
                                                >
                                                    <Icon name="plus" size={12} />{t('在此项目新建会话')}
                                                </button>
                                                {item.latest ? (
                                                    <button
                                                        type="button"
                                                        className="sag-btn sag-btn--ghost sag-btn--sm"
                                                        onClick={() => { if (typeof onSelectSession === 'function') onSelectSession(item.latest.id); }}
                                                        data-testid="sag-feed-project-open-latest"
                                                    >
                                                        {t('打开最近会话')}
                                                    </button>
                                                ) : null}
                                            </div>
                                        </div>
                                    </article>
                                );
                            })}
                        </div>
                    </main>

                    <aside className="sag-feed-side">
                        <section className="sag-feed-side-card" data-testid="sag-feed-projects">
                            <div className="sag-feed-side-head">
                                <h2>{t('工作区')}</h2>
                                <span className="sag-feed-side-count">{safeProjects.length}</span>
                            </div>
                            {safeProjects.length === 0 ? (
                                <p className="sag-feed-side-empty">{t('还没有工作区项目')}</p>
                            ) : (
                                <div className="sag-feed-side-list">
                                    {safeProjects.slice(0, 6).map(project => (
                                        <button
                                            key={project.id}
                                            type="button"
                                            className={`sag-feed-side-row${activeProjectId === project.id ? ' is-active' : ''}`}
                                            onClick={() => { if (typeof onSelectProject === 'function') onSelectProject(project.id); }}
                                            title={project.name}
                                            data-testid="sag-feed-project-row"
                                            data-project-id={project.id}
                                        >
                                            <span className="sag-feed-side-ico" aria-hidden="true"><Icon name="folder" size={14} /></span>
                                            <span className="sag-feed-side-name">{project.name || t('未命名项目')}</span>
                                            <span className="sag-feed-side-num">{projectCounts.get(project.id) || 0}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                            <button
                                type="button"
                                className="sag-feed-side-add"
                                onClick={handleCreateProject}
                                data-testid="sag-feed-create-project"
                            >
                                <Icon name="folderPlus" size={14} />{t('新建项目')}
                            </button>
                        </section>

                        <section className="sag-feed-side-card" data-testid="sag-feed-quick">
                            <div className="sag-feed-side-head">
                                <h2>{t('快捷入口')}</h2>
                            </div>
                            <div className="sag-feed-side-list">
                                <button type="button" className="sag-feed-side-row" onClick={() => { if (typeof onOpenPlugins === 'function') onOpenPlugins(); }} data-testid="sag-feed-quick-plugins">
                                    <span className="sag-feed-side-ico" aria-hidden="true"><Icon name="plugins" size={14} /></span>
                                    <span className="sag-feed-side-name">{t('管理插件')}</span>
                                    <span className="sag-feed-side-arrow" aria-hidden="true"><Icon name="chevronRight" size={13} /></span>
                                </button>
                                <button type="button" className="sag-feed-side-row" onClick={() => { if (typeof onOpenSettings === 'function') onOpenSettings(); }} data-testid="sag-feed-quick-settings">
                                    <span className="sag-feed-side-ico" aria-hidden="true"><Icon name="settings" size={14} /></span>
                                    <span className="sag-feed-side-name">{t('Agent 设置')}</span>
                                    <span className="sag-feed-side-arrow" aria-hidden="true"><Icon name="chevronRight" size={13} /></span>
                                </button>
                                <button type="button" className="sag-feed-side-row" onClick={() => { if (typeof onOpenModelSettings === 'function') onOpenModelSettings(); }} data-testid="sag-feed-quick-model">
                                    <span className="sag-feed-side-ico" aria-hidden="true"><Icon name="model" size={14} /></span>
                                    <span className="sag-feed-side-name">{t('模型设置')}</span>
                                    <span className="sag-feed-side-arrow" aria-hidden="true"><Icon name="chevronRight" size={13} /></span>
                                </button>
                            </div>
                        </section>
                    </aside>
                </div>
            </div>
        </div>
    );
}

/** 新建会话页：独立于首页信息流，显示欢迎语、输入框与发送错误提示 */
export function NewChatScreen({
    userName,
    firstMeet,
    composer,
    onNav,
    error,
    onClearError,
    onCreateProject
}) {
    const name = typeof userName === 'string' ? userName.trim() : '';
    return (
        <div className="sag-welcome sag-newchat" data-testid="sag-newchat-page" data-first-meet={firstMeet ? 'true' : 'false'}>
            <div className="sag-welcome-inner">
                <div className="sag-welcome-title-row">
                    <span className="sag-brand-mark sag-welcome-logo" aria-hidden="true"><BrandGlyph size={16} /></span>
                    <h1 className="sag-welcome-title">{t('newchat.hello')}</h1>
                </div>
                <p className="sag-welcome-sub">{t('newchat.sub')}</p>
                {firstMeet && name ? (
                    <div className="sag-welcome-firstmeet" data-testid="sag-newchat-firstmeet">
                        <i aria-hidden="true" />
                        <span>{t('初次见面，{name}！', { name })}</span>
                    </div>
                ) : null}
                <div className="sag-welcome-composer">{composer}</div>
                {error ? (
                    <div className="sag-v3-error sag-v3-error--home" role="alert" data-testid="sag-newchat-error">
                        <strong>{error.code}</strong>
                        <span>{error.message}</span>
                        {(error.code === 'E_MODEL_NOT_CONFIGURED' || error.code === 'E_MODEL_AUTH') && typeof onNav === 'function' ? (
                            <button type="button" className="sag-btn sag-btn--primary sag-btn--sm" onClick={() => onNav('v3-settings')}>
                                去配置模型
                            </button>
                        ) : null}
                        {error.code === 'E_WORKSPACE_PROJECT_REQUIRED' && typeof onCreateProject === 'function' ? (
                            <button
                                type="button"
                                className="sag-btn sag-btn--primary sag-btn--sm"
                                onClick={onCreateProject}
                                data-testid="sag-newchat-error-create-project"
                            >
                                新建项目
                            </button>
                        ) : null}
                        {typeof onClearError === 'function' ? (
                            <button type="button" className="sag-btn sag-btn--ghost sag-btn--sm" onClick={onClearError}>
                                关闭
                            </button>
                        ) : null}
                    </div>
                ) : null}
            </div>
        </div>
    );
}

/** 会话选择页（启动策略 = picker） */
export function PickerPage({ sessions, onPick, onHome }) {
    const list = Array.isArray(sessions) ? sessions : [];
    return (
        <div className="sag-page" data-testid="sag-picker">
            <div className="sag-page-inner" style={{ maxWidth: 680 }}>
                <div className="sag-page-head">
                    <div className="sag-page-head-text">
                        <h2 className="sag-page-title">{t('选择一个会话继续')}</h2>
                        <p className="sag-page-sub">{t('从历史会话中挑一个继续，或返回首页开始新的对话')}</p>
                    </div>
                    <div className="sag-page-actions">
                        <button type="button" className="sag-btn sag-btn--sm" onClick={() => { if (onHome) onHome(); }} data-testid="sag-picker-home">
                            <Icon name="home" size={13} />{t('回到首页')}
                        </button>
                    </div>
                </div>
                <div className="sag-picker-list">
                    {list.length === 0 && <div className="sag-empty">{t('还没有历史会话')}</div>}
                    {list.map(s => (
                        <button
                            key={s.id}
                            type="button"
                            className="sag-picker-item"
                            onClick={() => { if (onPick) onPick(s.id); }}
                            data-session-id={s.id}
                        >
                            <span className="sag-picker-item-title">{s.title || t('未命名会话')}</span>
                            <span className="sag-picker-item-meta">
                                {typeof s.messageCount === 'number' && s.messageCount > 0
                                    ? t('{n} 条消息', { n: s.messageCount })
                                    : (Array.isArray(s.messages) && s.messages.length > 0
                                        ? t('{n} 条消息', { n: s.messages.length })
                                        : t('空会话'))}
                            </span>
                        </button>
                    ))}
                </div>
            </div>
        </div>
    );
}

/** 恢复上次会话提示（新样式：底部深色浮层 toast，9 秒自动消失或手动关闭） */
export function RestoreTip({ onOpenStartPage, onClose }) {
    return (
        <div className="sag-toast is-info sag-toast--restore" role="status" data-testid="sag-restore-tip">
            <span className="sag-toast-ico" aria-hidden="true">
                <Icon name="info" size={12} />
            </span>
            <span className="sag-toast-msg">{t('restore.opened')}</span>
            <button
                type="button"
                className="sag-toast-action"
                data-testid="sag-restore-tip-link"
                onClick={() => { if (onOpenStartPage) onOpenStartPage(); }}
            >
                {t('restore.here')}
            </button>
            <button
                type="button"
                className="sag-toast-close"
                aria-label={t('notice.close')}
                data-testid="sag-restore-tip-close"
                onClick={() => { if (onClose) onClose(); }}
            >
                <Icon name="close" size={12} />
            </button>
        </div>
    );
}

/** 会话载入态（整窗 pane） */
export function LoadingPane({ label }) {
    return (
        <div className="sag-content">
            <Loader label={label || t('loading.session')} />
        </div>
    );
}