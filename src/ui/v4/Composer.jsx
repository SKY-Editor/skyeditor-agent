/**
 * SKY Agent v4 UI — 输入框（Composer）+ 悬浮接管横条（TakeoverBar）
 * 行为：真实文件选择 / 拖拽、IME 组合输入防误发、深度思考 & 智能搜索胶囊、
 * 上传圆钮、发送 / 停止圆钮、单行自适应高度（上限 156px 后内部滚动）。
 * DSH 对齐：模型选择 chip（切换默认模型）、`/` 指令菜单、`@` 工作区文件提及。
 */
import React, { useRef, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../i18n/index.js';
import { Icon } from './primitives.jsx';
import { PERMISSION_MODES, getPermissionMode, normalizePermissionMode } from '../../v3/shared/permissions.js';
import { CHAT_MODES, getChatMode } from '../../v3/shared/chatModes.js';

function permissionIcon(mode) {
    if (mode === 'full') return 'shieldAlert';
    if (mode === 'read-only') return 'shieldCheck';
    return 'shieldEdit';
}

export function TakeoverBar({ visible, paused, onTakeover, onEnd }) {
    if (!visible) return null;
    const bar = (
        <div className={`sag-takeover${paused ? ' is-paused' : ''}`} role="status" data-testid="sag-takeover">
            <span className="sag-takeover-text">
                {paused
                    ? t('已暂停，请操作项目，完成后点「恢复」继续')
                    : t('Agent 正在读取/操作你的项目，请尽量不要操作项目内容')}
            </span>
            <button
                type="button"
                className="sag-btn sag-btn--sm"
                onClick={onTakeover}
                title={paused ? t('恢复 Agent 继续工作') : t('暂停 Agent，由你操作项目')}
            >
                {paused ? t('恢复') : t('接管')}
            </button>
            <button
                type="button"
                className="sag-btn sag-btn--danger sag-btn--sm"
                onClick={onEnd}
                title={t('中止当前请求并清理工作状态')}
            >
                {t('结束')}
            </button>
        </div>
    );
    // Portal 到 body：窗口外壳拖动会给祖先加 transform，fixed 会退化为相对窗口定位
    return createPortal(bar, document.body);
}

const MAX_INPUT_HEIGHT = 156;

// `/` 指令：由 AgentApp 的 onCommand(key) 执行
const SLASH_COMMANDS = [
    { key: 'new', label: '新会话', desc: '开始一个新的对话', icon: 'plusCircle' },
    { key: 'workspace', label: '工作区文件', desc: '打开或收起工作区文件面板', icon: 'folder' },
    { key: 'model', label: '模型接入', desc: '配置 Provider、API Key 与默认模型', icon: 'model' },
    { key: 'deep', label: '切换深度思考', desc: '开启 / 关闭深度思考模式', icon: 'layers' },
    { key: 'search', label: '切换智能搜索', desc: '开启 / 关闭智能搜索', icon: 'globe' },
    { key: 'settings', label: '设置', desc: '打开 Agent 设置', icon: 'settings' }
];

const MENTION_MAX = 8;

export default function Composer({
    value,
    onChange,
    onSend,
    onStop,
    streaming,
    attachments = [],
    onAddFiles,
    onRemoveAttachment,
    attachBusy = false,
    deepThink = false,
    smartSearch = false,
    onToggleDeepThink,
    onToggleSmartSearch,
    hero = false,
    placeholder,
    modelLabel = '',
    models = [],
    currentModel = '',
    modelVision = false,
    reasoningLevels = [],
    reasoningLevel = '',
    onSelectReasoningLevel,
    onSelectModel,
    onOpenModelSettings,
    onCommand,
    workspaceFiles = [],
    onRequestFiles,
    onMentionFile,
    // R8：Agent 工作区项目 + 权限模式
    workspaceProjects = [],
    activeProject = null,
    onSelectWorkspaceProject,
    onCreateWorkspaceProject,
    bindingStatus = null,
    permissionMode = 'workspace-write',
    onChangePermissionMode,
    onActivateBoundProject,
    // R28：对话模式（默认模式 / 创造模式）
    chatMode = 'default',
    onChangeChatMode
}) {
    const inputRef = useRef(null);
    const fileRef = useRef(null);
    const wrapRef = useRef(null);
    const lastCompositionEndRef = useRef(0);
    const [dragOver, setDragOver] = React.useState(false);
    const [modelOpen, setModelOpen] = React.useState(false);
    const [modelView, setModelView] = React.useState('root'); // R29：模型配置弹层视图 root | models | reasoning | search
    const [projectOpen, setProjectOpen] = React.useState(false);
    const [permOpen, setPermOpen] = React.useState(false);
    const [modeOpen, setModeOpen] = React.useState(false);
    const [caret, setCaret] = React.useState(0);
    const [slashDismissed, setSlashDismissed] = React.useState(false);
    const [mentionDismissed, setMentionDismissed] = React.useState(false);
    const [activeIndex, setActiveIndex] = React.useState(0);

    const list = Array.isArray(attachments) ? attachments : [];
    const safeReasoningLevels = Array.isArray(reasoningLevels) ? reasoningLevels : [];
    const hasReasoningLevels = safeReasoningLevels.length > 0;
    const hasImageAttachment = list.some(item => item && item.kind === 'image');

    /* ── `/` 指令与 `@` 提及识别 ─────────────────────────── */

    const text = typeof value === 'string' ? value : '';
    const slash = useMemo(() => {
        if (slashDismissed) return null;
        if (!/^\/[^\s]*$/.test(text)) return null;
        const query = text.slice(1).toLowerCase();
        const items = SLASH_COMMANDS.filter(item => (
            !query || item.key.includes(query) || item.label.includes(query) || item.desc.includes(query)
        ));
        return items.length > 0 ? items : null;
    }, [text, slashDismissed]);

    const mention = useMemo(() => {
        if (mentionDismissed) return null;
        const pos = Math.min(caret, text.length);
        const before = text.slice(0, pos);
        const at = before.lastIndexOf('@');
        if (at < 0) return null;
        const prevChar = at > 0 ? before[at - 1] : '';
        if (prevChar && !/\s/.test(prevChar)) return null;
        const query = before.slice(at + 1);
        if (/[\s\n]/.test(query)) return null;
        const q = query.toLowerCase();
        const files = Array.isArray(workspaceFiles) ? workspaceFiles : [];
        const items = files
            .filter(f => f && f.path && (!q || String(f.path).toLowerCase().includes(q) || String(f.name || '').toLowerCase().includes(q)))
            .slice(0, MENTION_MAX);
        if (items.length === 0 && files.length > 0) return { at, query, items: [] };
        return { at, query, items };
    }, [caret, text, workspaceFiles, mentionDismissed]);

    useEffect(() => {
        if (!mention) return;
        if (typeof onRequestFiles === 'function') onRequestFiles();
    }, [mention && mention.at, mention && mention.query]);

    useEffect(() => {
        setActiveIndex(0);
    }, [slash ? slash.length : 0, mention ? mention.items.length : 0, text]);

    // 点击外部 / Esc 收起模型、工作区项目与权限菜单
    useEffect(() => {
        if (!modelOpen && !projectOpen && !permOpen && !modeOpen) return undefined;
        const onDown = e => {
            const target = e.target;
            if (!target || !target.closest) return;
            if (modelOpen && !target.closest('.sag-model-wrap')) { setModelOpen(false); setModelView('root'); }
            if (projectOpen && !target.closest('.sag-proj-wrap')) setProjectOpen(false);
            if (permOpen && !target.closest('.sag-perm-wrap')) setPermOpen(false);
            if (modeOpen && !target.closest('.sag-mode-wrap')) setModeOpen(false);
        };
        const onKey = e => {
            if (e.key === 'Escape') {
                setModelOpen(false);
                setProjectOpen(false);
                setPermOpen(false);
                setModeOpen(false);
            }
        };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            window.removeEventListener('keydown', onKey);
        };
    }, [modelOpen, projectOpen, permOpen, modeOpen]);

    const projects = Array.isArray(workspaceProjects) ? workspaceProjects : [];
    const activeProjectId = activeProject && activeProject.id ? activeProject.id : '';
    const mode = normalizePermissionMode(permissionMode);
    const modeMeta = getPermissionMode(mode);
    const chatModeMeta = getChatMode(chatMode);
    // R29 / R38：DSH 风格模型配置按钮：仅在当前模型启用推理等级时显示档位；未启用则不展示推理等级入口
    const formatReasoningLabel = value => {
        if (!value) return 'Off';
        const raw = String(value);
        return raw.charAt(0).toUpperCase() + raw.slice(1);
    };
    const reasoningDisplay = hasReasoningLevels ? formatReasoningLabel(reasoningLevel) : '';
    useEffect(() => {
        if (!hasReasoningLevels && modelView === 'reasoning') setModelView('root');
    }, [hasReasoningLevels, modelView]);
    const closeModelMenu = () => {
        setModelOpen(false);
        setModelView('root');
    };
    const toggleModelMenu = () => {
        if (modelOpen) {
            closeModelMenu();
            return;
        }
        setModelView('root');
        setModelOpen(true);
        setPermOpen(false);
        setProjectOpen(false);
        setModeOpen(false);
    };
    const binding = bindingStatus && bindingStatus.state ? bindingStatus : {state: 'unbound', bound: activeProject && activeProject.scratchProject, openProject: null};
    const boundTitle = binding.bound && (binding.bound.title || binding.bound.id)
        ? (binding.bound.title || binding.bound.id)
        : (activeProject && activeProject.scratchProject ? (activeProject.scratchProject.title || activeProject.scratchProject.id) : '');
    const projectMissing = !activeProject;
    const permWarn = mode !== 'full' && binding.state !== 'bound';
    let warnText = '';
    if (projectMissing) {
        warnText = projects.length === 0
            ? '还没有可用的 Agent 项目，请先创建一个项目后再开始对话。'
            : '当前会话未归属项目，请先在输入框上方选择或新建一个项目后再继续对话。';
    } else if (permWarn) {
        if (binding.state === 'unbound') {
            warnText = `「${modeMeta.label}」需要先为 Agent 项目「${activeProject.name}」绑定一个已打开的 Scratch 项目。`;
        } else if (binding.state === 'closed') {
            warnText = `绑定的 Scratch 项目「${boundTitle}」当前未打开，请先在编辑器中打开它，或重新绑定。`;
        } else {
            warnText = `绑定的 Scratch 项目「${boundTitle}」当前未激活，切换到该项目后才能使用「${modeMeta.label}」。`;
        }
    }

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
        setDragOver(false);
        const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        if (files.length && onAddFiles) onAddFiles(files);
    };

    const autoResize = () => {
        const el = inputRef.current;
        if (!el) return;
        const cs = window.getComputedStyle(el);
        const lineHeight = parseFloat(cs.lineHeight) || 24;
        const padTop = parseFloat(cs.paddingTop) || 0;
        const padBottom = parseFloat(cs.paddingBottom) || 0;
        const borderTop = parseFloat(cs.borderTopWidth) || 0;
        const borderBottom = parseFloat(cs.borderBottomWidth) || 0;
        el.style.height = '0px';
        const inner = el.scrollHeight - padTop - padBottom - borderTop - borderBottom;
        const lines = Math.max(1, Math.round(inner / lineHeight));
        const boxHeight = lines * lineHeight + padTop + padBottom + borderTop + borderBottom;
        el.style.height = `${Math.min(boxHeight, MAX_INPUT_HEIGHT)}px`;
        el.style.overflowY = boxHeight > MAX_INPUT_HEIGHT ? 'auto' : 'hidden';
    };

    useEffect(() => {
        autoResize();
    }, [value]);

    const executeSlash = useCallback(cmd => {
        if (!cmd) return;
        setSlashDismissed(false);
        if (typeof onChange === 'function') onChange('');
        if (typeof onCommand === 'function') onCommand(cmd.key);
    }, [onChange, onCommand]);

    const applyMention = useCallback(file => {
        if (!file || !mention) return;
        const pos = Math.min(caret, text.length);
        const next = `${text.slice(0, mention.at)}@${file.name || file.path} ${text.slice(pos)}`;
        setMentionDismissed(false);
        if (typeof onChange === 'function') onChange(next);
        if (typeof onMentionFile === 'function') onMentionFile(file);
        const nextCaret = mention.at + 1 + String(file.name || file.path).length + 1;
        setCaret(nextCaret);
        if (inputRef.current) {
            window.requestAnimationFrame(() => {
                try { inputRef.current.focus(); inputRef.current.setSelectionRange(nextCaret, nextCaret); } catch (e) { /* ignore */ }
            });
        }
    }, [mention, caret, text, onChange, onMentionFile]);

    const handleKey = e => {
        const popoverCount = slash ? slash.length : (mention ? mention.items.length : 0);
        const popoverOpen = popoverCount > 0;
        if (popoverOpen) {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex(i => (i + 1) % popoverCount);
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex(i => (i - 1 + popoverCount) % popoverCount);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                if (slash) setSlashDismissed(true);
                else setMentionDismissed(true);
                return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
                const composing = e.nativeEvent && e.nativeEvent.isComposing;
                if (composing || e.keyCode === 229) return;
                e.preventDefault();
                if (slash) executeSlash(slash[Math.min(activeIndex, slash.length - 1)]);
                else applyMention(mention.items[Math.min(activeIndex, mention.items.length - 1)]);
                return;
            }
        }
        if (e.key === 'Enter' && !e.shiftKey) {
            const composing = e.nativeEvent && e.nativeEvent.isComposing;
            if (composing || e.keyCode === 229 || Date.now() - lastCompositionEndRef.current < 500) {
                e.preventDefault();
                return;
            }
            e.preventDefault();
            if (typeof onSend === 'function') onSend();
        }
    };

    const handleChange = e => {
        const next = e.target.value;
        setSlashDismissed(false);
        setMentionDismissed(false);
        setCaret(e.target.selectionStart == null ? next.length : e.target.selectionStart);
        onChange(next);
    };

    return (
        <div
            className={`sag-composer${hero ? ' sag-composer--hero' : ''}`}
            data-deep-think={deepThink ? 'on' : 'off'}
            data-smart-search={smartSearch ? 'on' : 'off'}
            ref={wrapRef}
        >
            <div className="sag-composer-sizer">
                {slash && slash.length > 0 && (
                    <div className="sag-composer-pop sag-composer-pop--slash" role="listbox" data-testid="sag-slash-menu">
                        <div className="sag-pop-head">指令</div>
                        {slash.map((cmd, i) => (
                            <button
                                key={cmd.key}
                                type="button"
                                role="option"
                                aria-selected={i === activeIndex}
                                className={`sag-pop-item${i === activeIndex ? ' is-active' : ''}`}
                                onMouseEnter={() => setActiveIndex(i)}
                                onMouseDown={e => { e.preventDefault(); executeSlash(cmd); }}
                            >
                                <span className="sag-pop-ico"><Icon name={cmd.icon} size={14} /></span>
                                <span className="sag-pop-main">
                                    <strong>/{cmd.key} <em>{cmd.label}</em></strong>
                                    <span>{cmd.desc}</span>
                                </span>
                            </button>
                        ))}
                    </div>
                )}
                {!slash && mention && (
                    <div className="sag-composer-pop sag-composer-pop--mention" role="listbox" data-testid="sag-mention-menu">
                        <div className="sag-pop-head">工作区文件</div>
                        {mention.items.length === 0 ? (
                            <div className="sag-pop-empty">没有匹配的工作区文件</div>
                        ) : mention.items.map((file, i) => (
                            <button
                                key={file.path}
                                type="button"
                                role="option"
                                aria-selected={i === activeIndex}
                                className={`sag-pop-item${i === activeIndex ? ' is-active' : ''}`}
                                title={file.path}
                                onMouseEnter={() => setActiveIndex(i)}
                                onMouseDown={e => { e.preventDefault(); applyMention(file); }}
                            >
                                <span className="sag-pop-ico"><Icon name="file" size={14} /></span>
                                <span className="sag-pop-main">
                                    <strong>{file.name || file.path}</strong>
                                    <span>{file.path}</span>
                                </span>
                            </button>
                        ))}
                    </div>
                )}
                <div className="sag-composer-top" data-testid="sag-composer-top">
                    <span className="sag-proj-wrap">
                        <button
                            type="button"
                            className={`sag-proj-chip${projectOpen ? ' is-on' : ''}`}
                            onClick={() => { setProjectOpen(v => !v); setPermOpen(false); setModelOpen(false); setModeOpen(false); }}
                            title="切换当前对话所属的 Agent 工作区项目"
                            aria-haspopup="listbox"
                            aria-expanded={projectOpen}
                            data-testid="sag-workspace-chip"
                        >
                            <Icon name="folder" size={14} />
                            <span className="sag-proj-name">{activeProject ? activeProject.name : '选择工作区项目'}</span>
                            <Icon name="chevronDown" size={11} />
                        </button>
                        {projectOpen && (
                            <div className="sag-proj-menu" role="listbox" data-testid="sag-workspace-menu">
                                {projects.map(p => {
                                    const active = p.id === activeProjectId;
                                    const bound = p.scratchProject && p.scratchProject.id ? p.scratchProject : null;
                                    return (
                                        <div key={p.id} className={`sag-proj-item-wrap${active ? ' is-active' : ''}`}>
                                            <button
                                                type="button"
                                                role="option"
                                                aria-selected={active}
                                                className={`sag-proj-item${active ? ' is-active' : ''}`}
                                                title={bound ? `${p.name} · 绑定 ${bound.title || bound.id}` : p.name}
                                                onClick={() => {
                                                    setProjectOpen(false);
                                                    if (active) return;
                                                    if (typeof onSelectWorkspaceProject === 'function') onSelectWorkspaceProject(p.id);
                                                }}
                                                data-testid="sag-workspace-item"
                                            >
                                                <span className="sag-proj-ico"><Icon name="folder" size={16} /></span>
                                                <strong className="sag-proj-label">{p.name}</strong>
                                                {active ? <span className="sag-proj-check"><Icon name="check" size={15} /></span> : null}
                                            </button>
                                        </div>
                                    );
                                })}
                                <div className="sag-proj-sep" />
                                <button
                                    type="button"
                                    className="sag-proj-add"
                                    onClick={() => {
                                        setProjectOpen(false);
                                        if (typeof onCreateWorkspaceProject === 'function') onCreateWorkspaceProject();
                                    }}
                                    data-testid="sag-workspace-add"
                                >
                                    <span className="sag-proj-add-ico"><Icon name="plus" size={16} /></span>
                                    <strong>添加工作区…</strong>
                                </button>
                            </div>
                        )}
                    </span>
                    <span className="sag-mode-wrap">
                        <button
                            type="button"
                            className={`sag-chip sag-mode-chip${modeOpen ? ' is-on' : ''}`}
                            onClick={() => {
                                setModeOpen(v => !v);
                                setPermOpen(false);
                                setProjectOpen(false);
                                setModelOpen(false);
                            }}
                            title={t(chatModeMeta.description)}
                            aria-haspopup="listbox"
                            aria-expanded={modeOpen}
                            data-testid="sag-mode-chip"
                            data-chat-mode={chatModeMeta.id}
                        >
                            <Icon name={chatModeMeta.icon} size={14} />
                            <span>{t(chatModeMeta.label)}</span>
                            <Icon name="chevronDown" size={11} />
                        </button>
                        {modeOpen && (
                            <div className="sag-mode-menu" role="listbox" data-testid="sag-mode-menu" aria-label={t('对话模式')}>
                                {CHAT_MODES.map(item => {
                                    const active = item.id === chatModeMeta.id;
                                    return (
                                        <button
                                            key={item.id}
                                            type="button"
                                            role="option"
                                            aria-selected={active}
                                            className={`sag-perm-item sag-mode-item${active ? ' is-active' : ''}`}
                                            title={t(item.description)}
                                            onClick={() => {
                                                setModeOpen(false);
                                                if (typeof onChangeChatMode === 'function') onChangeChatMode(item.id);
                                            }}
                                            data-testid={`sag-mode-${item.id}`}
                                        >
                                            <span className="sag-perm-ico"><Icon name={item.icon} size={16} /></span>
                                            <strong className="sag-perm-label">{t(item.label)}</strong>
                                            {active ? <span className="sag-perm-check"><Icon name="check" size={15} /></span> : null}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </span>
                    {binding.state === 'bound' && boundTitle ? (
                        <span className="sag-proj-sub" title={`已绑定并激活 Scratch 项目：${boundTitle}`}>
                            <Icon name="link" size={12} />
                            <span>{boundTitle}</span>
                        </span>
                    ) : null}
                    {binding.state === 'inactive' || binding.state === 'closed' ? (
                        <span className="sag-proj-sub is-warn" title={`绑定的 Scratch 项目：${boundTitle}`}>
                            <span>{boundTitle} · {binding.state === 'inactive' ? '未激活' : '未打开'}</span>
                        </span>
                    ) : null}
                </div>
                <div
                    className={`sag-composer-box${dragOver ? ' is-drag' : ''}`}
                    onDrop={handleDrop}
                    onDragOver={e => { e.preventDefault(); if (!dragOver) setDragOver(true); }}
                    onDragLeave={e => {
                        if (e.currentTarget && e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return;
                        setDragOver(false);
                    }}
                >
                    <input
                        ref={fileRef}
                        type="file"
                        multiple
                        className="sag-file-input"
                        onChange={handlePick}
                        data-testid="sag-file-input"
                        aria-hidden="true"
                        tabIndex={-1}
                    />
                    {list.length > 0 && (
                        <div className="sag-composer-atts" data-count={list.length}>
                            {list.map(a => (
                                <div key={a.id} className="sag-att-chip" title={`${a.name}（${a.sizeText || ''}）`}>
                                    {a.kind === 'image' && a.preview ? (
                                        <img className="sag-att-chip-thumb" src={a.preview} alt={a.name} />
                                    ) : (
                                        <span className="sag-att-chip-ico"><Icon name="file" size={14} /></span>
                                    )}
                                    <span className="sag-att-chip-meta">
                                        <span className="sag-att-chip-name">{a.name}</span>
                                        <span className="sag-att-chip-sub">
                                            {(a.sizeText || '') + (a.truncated ? t(' · 已截断') : '') + (a.error ? t(' · 未读取') : '')}
                                        </span>
                                    </span>
                                    <button
                                        type="button"
                                        className="sag-att-chip-x"
                                        title={t('移除附件')}
                                        aria-label={t('移除附件 {name}', { name: a.name })}
                                        onClick={() => { if (onRemoveAttachment) onRemoveAttachment(a.id); }}
                                    >
                                        <Icon name="close" size={11} />
                                    </button>
                                </div>
                            ))}
                            {attachBusy && <span className="sag-att-busy">{t('读取中…')}</span>}
                        </div>
                    )}
                    {hasImageAttachment && !modelVision && (
                        <div className="sag-composer-cap-warn" role="status" data-testid="sag-vision-warning">
                            <Icon name="info" size={13} />
                            <span>当前模型未开启「图片」输入能力：图片不会发送给模型，仅登记文件名。请到「模型接入 → 编辑模型 → 输入类型」勾选「图片」。</span>
                        </div>
                    )}
                    <textarea
                        ref={inputRef}
                        className="sag-composer-input"
                        value={value}
                        onChange={handleChange}
                        onClick={e => setCaret(e.target.selectionStart == null ? text.length : e.target.selectionStart)}
                        onKeyUp={e => { if (e.key !== 'Enter') setCaret(e.target.selectionStart == null ? text.length : e.target.selectionStart); }}
                        onKeyDown={handleKey}
                        onCompositionEnd={() => { lastCompositionEndRef.current = Date.now(); }}
                        placeholder={placeholder || t('描述你想搭建或修改的 Scratch 项目，/ 调用指令，@ 引用文件')}
                        rows={1}
                        data-testid="sag-composer-input"
                    />
                    <div className="sag-composer-bar">
                        <button
                            type="button"
                            className="sag-round-btn sag-round-btn--soft"
                            title={t('上传文件（txt / md / 代码 / 图片等）')}
                            aria-label={t('上传文件')}
                            onClick={openFilePicker}
                            data-testid="sag-upload"
                        >
                            <Icon name="plus" size={17} />
                        </button>
                        <span className="sag-perm-wrap">
                            <button
                                type="button"
                                className={`sag-chip sag-perm-chip${permOpen ? ' is-on' : ''}${permWarn ? ' is-warn' : ''}`}
                                onClick={() => { setPermOpen(v => !v); setProjectOpen(false); setModelOpen(false); setModeOpen(false); }}
                                title={modeMeta.description}
                                aria-haspopup="listbox"
                                aria-expanded={permOpen}
                                data-testid="sag-permission-chip"
                            >
                                <Icon name={permissionIcon(mode)} size={14} />
                                <span>{modeMeta.label}</span>
                                <Icon name="chevronDown" size={11} />
                            </button>
                            {permOpen && (
                                <div className="sag-perm-menu" role="listbox" data-testid="sag-permission-menu">
                                    {PERMISSION_MODES.map(item => {
                                        const active = item.id === mode;
                                        return (
                                            <button
                                                key={item.id}
                                                type="button"
                                                role="option"
                                                aria-selected={active}
                                                className={`sag-perm-item${active ? ' is-active' : ''}`}
                                                title={item.description}
                                                onClick={() => {
                                                    setPermOpen(false);
                                                    if (typeof onChangePermissionMode === 'function') onChangePermissionMode(item.id);
                                                }}
                                                data-testid={`sag-permission-${item.id}`}
                                            >
                                                <span className="sag-perm-ico"><Icon name={permissionIcon(item.id)} size={16} /></span>
                                                <strong className="sag-perm-label">{item.label}</strong>
                                                {active ? <span className="sag-perm-check"><Icon name="check" size={15} /></span> : null}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </span>
                        <span className="sag-composer-spacer" />
                        <span className="sag-model-wrap">
                            <button
                                type="button"
                                className={`sag-chip sag-chip--model${modelOpen ? ' is-on' : ''}`}
                                onClick={toggleModelMenu}
                                title={modelLabel ? `当前默认模型：${modelLabel}（点击配置）` : '尚未配置默认模型'}
                                aria-haspopup="menu"
                                aria-expanded={modelOpen}
                                data-testid="sag-model-chip"
                                data-model-view={modelOpen ? modelView : 'closed'}
                            >
                                <span className="sag-chip-ellipsis">{modelLabel || '未配置模型'}</span>
                                {hasReasoningLevels ? (
                                    <span className="sag-model-effort" data-testid="sag-model-reasoning-badge">{reasoningDisplay}</span>
                                ) : null}
                                <span className={`sag-model-chevron${modelOpen ? ' is-open' : ''}`}><Icon name="chevronDown" size={11} /></span>
                            </button>
                            {modelOpen && (
                                <div className="sag-model-menu" role="menu" data-testid="sag-model-menu" data-view={modelView}>
                                    {modelView === 'root' && (
                                        <>
                                            <button
                                                type="button"
                                                role="menuitem"
                                                className="sag-model-row"
                                                onClick={() => setModelView('models')}
                                                data-testid="sag-model-row-model"
                                            >
                                                <span className="sag-model-row-label">模型</span>
                                                <span className="sag-model-row-value">{modelLabel || '未配置模型'}</span>
                                                <Icon name="chevronRight" size={12} />
                                            </button>
                                            {hasReasoningLevels ? (
                                                <button
                                                    type="button"
                                                    role="menuitem"
                                                    className="sag-model-row"
                                                    onClick={() => setModelView('reasoning')}
                                                    data-testid="sag-model-row-reasoning"
                                                >
                                                    <span className="sag-model-row-label">推理等级</span>
                                                    <span className="sag-model-row-value" data-testid="sag-model-reasoning-value">{reasoningDisplay}</span>
                                                    <Icon name="chevronRight" size={12} />
                                                </button>
                                            ) : null}
                                            {typeof onToggleSmartSearch === 'function' && (
                                                <button
                                                    type="button"
                                                    role="menuitem"
                                                    className="sag-model-row"
                                                    onClick={() => setModelView('search')}
                                                    data-testid="sag-model-row-search"
                                                >
                                                    <span className="sag-model-row-label">智能搜索</span>
                                                    <span className="sag-model-row-value" data-testid="sag-model-search-value">{smartSearch ? '开启' : '关闭'}</span>
                                                    <Icon name="chevronRight" size={12} />
                                                </button>
                                            )}
                                        </>
                                    )}
                                    {modelView === 'models' && (
                                        <>
                                            <button type="button" className="sag-model-back" onClick={() => setModelView('root')} data-testid="sag-model-back">
                                                <Icon name="chevronLeft" size={13} />
                                                <span>模型</span>
                                            </button>
                                            <div className="sag-model-options" role="listbox" aria-label="模型" data-testid="sag-model-list">
                                                {models.length === 0 ? (
                                                    <div className="sag-pop-empty">还没有配置模型</div>
                                                ) : models.map(model => {
                                                    const active = model.ref === currentModel;
                                                    return (
                                                        <button
                                                            key={model.ref}
                                                            type="button"
                                                            role="option"
                                                            aria-selected={active}
                                                            className={`sag-model-option${active ? ' is-active' : ''}`}
                                                            data-model-ref={model.ref}
                                                            data-testid="sag-model-option"
                                                            title={model.providerLabel || model.providerId || ''}
                                                            onClick={() => {
                                                                if (typeof onSelectModel === 'function') onSelectModel(model.ref);
                                                                closeModelMenu();
                                                            }}
                                                        >
                                                            <span className="sag-model-option-main">
                                                                <strong>{model.label || model.id}</strong>
                                                                <span>{model.providerLabel || model.providerId}</span>
                                                            </span>
                                                            {active ? <span className="sag-model-option-check"><Icon name="check" size={14} /></span> : null}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                            {typeof onOpenModelSettings === 'function' ? (
                                                <button
                                                    type="button"
                                                    className="sag-model-manage"
                                                    onClick={() => { closeModelMenu(); onOpenModelSettings(); }}
                                                >
                                                    <Icon name="settings" size={13} />
                                                    <span>管理模型接入…</span>
                                                </button>
                                            ) : null}
                                        </>
                                    )}
                                    {hasReasoningLevels && modelView === 'reasoning' && (
                                        <>
                                            <button type="button" className="sag-model-back" onClick={() => setModelView('root')} data-testid="sag-model-back">
                                                <Icon name="chevronLeft" size={13} />
                                                <span data-testid="sag-reasoning-menu">推理等级</span>
                                            </button>
                                            <div className="sag-model-options" role="radiogroup" aria-label="推理等级">
                                                {safeReasoningLevels.map(item => {
                                                    const active = item.level === reasoningLevel;
                                                    return (
                                                        <button
                                                            key={item.level}
                                                            type="button"
                                                            role="radio"
                                                            aria-checked={active}
                                                            className={`sag-model-option sag-reason-option${active ? ' is-active' : ''}`}
                                                            title={`API 参数值：${item.value}`}
                                                            onClick={() => {
                                                                if (typeof onSelectReasoningLevel === 'function') onSelectReasoningLevel(item.level);
                                                                closeModelMenu();
                                                            }}
                                                            data-testid={`sag-reason-item-${item.level}`}
                                                        >
                                                            <span className="sag-model-option-main"><strong>{formatReasoningLabel(item.level)}</strong></span>
                                                            {active ? <span className="sag-model-option-check"><Icon name="check" size={14} /></span> : null}
                                                        </button>
                                                    );
                                                })}
                                                <button
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={!reasoningLevel}
                                                    className={`sag-model-option sag-reason-option${!reasoningLevel ? ' is-active' : ''}`}
                                                    title="本次对话不发送推理等级参数"
                                                    onClick={() => {
                                                        if (typeof onSelectReasoningLevel === 'function') onSelectReasoningLevel('');
                                                        closeModelMenu();
                                                    }}
                                                    data-testid="sag-reason-item-none"
                                                >
                                                    <span className="sag-model-option-main"><strong>Off</strong></span>
                                                    {!reasoningLevel ? <span className="sag-model-option-check"><Icon name="check" size={14} /></span> : null}
                                                </button>
                                            </div>
                                        </>
                                    )}
                                    {modelView === 'search' && (
                                        <>
                                            <button type="button" className="sag-model-back" onClick={() => setModelView('root')} data-testid="sag-model-back">
                                                <Icon name="chevronLeft" size={13} />
                                                <span>智能搜索</span>
                                            </button>
                                            <div className="sag-model-options" role="radiogroup" aria-label="智能搜索">
                                                <button
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={smartSearch}
                                                    className={`sag-model-option${smartSearch ? ' is-active' : ''}`}
                                                    onClick={() => {
                                                        if (typeof onToggleSmartSearch === 'function') onToggleSmartSearch(true);
                                                        closeModelMenu();
                                                    }}
                                                    data-testid="sag-search-on"
                                                >
                                                    <span className="sag-model-option-main"><strong>开启</strong></span>
                                                    {smartSearch ? <span className="sag-model-option-check"><Icon name="check" size={14} /></span> : null}
                                                </button>
                                                <button
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={!smartSearch}
                                                    className={`sag-model-option${!smartSearch ? ' is-active' : ''}`}
                                                    onClick={() => {
                                                        if (typeof onToggleSmartSearch === 'function') onToggleSmartSearch(false);
                                                        closeModelMenu();
                                                    }}
                                                    data-testid="sag-search-off"
                                                >
                                                    <span className="sag-model-option-main"><strong>关闭</strong></span>
                                                    {!smartSearch ? <span className="sag-model-option-check"><Icon name="check" size={14} /></span> : null}
                                                </button>
                                            </div>
                                        </>
                                    )}
                                </div>
                            )}
                        </span>
                        {streaming ? (
                            <button
                                type="button"
                                className="sag-round-btn sag-round-btn--stop"
                                onClick={() => { if (typeof onStop === 'function') onStop(); }}
                                title={t('停止生成（当前 Agent 正在工作）')}
                                aria-label={t('停止')}
                                data-testid="sag-stop"
                            >
                                <Icon name="stop" size={16} />
                            </button>
                        ) : (
                            <button
                                type="button"
                                className="sag-round-btn sag-round-btn--send"
                                onClick={() => { if (typeof onSend === 'function') onSend(); }}
                                title={t('发送')}
                                aria-label={t('发送')}
                                data-testid="sag-send"
                            >
                                <Icon name="send" size={16} />
                            </button>
                        )}
                    </div>
                    {(projectMissing || permWarn) ? (
                        <div
                            className="sag-composer-hint"
                            role="status"
                            data-testid={projectMissing ? 'sag-project-required-hint' : 'sag-permission-hint'}
                        >
                            <span className="sag-composer-hint-ico"><Icon name="info" size={13} /></span>
                            <span className="sag-composer-hint-text">{warnText}</span>
                            {projectMissing && typeof onCreateWorkspaceProject === 'function' ? (
                                <button
                                    type="button"
                                    className="sag-composer-hint-act"
                                    onClick={() => onCreateWorkspaceProject()}
                                    data-testid="sag-project-create-cta"
                                >
                                    新建项目
                                </button>
                            ) : null}
                            {!projectMissing && binding.state === 'inactive' && typeof onActivateBoundProject === 'function' ? (
                                <button
                                    type="button"
                                    className="sag-composer-hint-act"
                                    onClick={() => onActivateBoundProject(binding.bound)}
                                    data-testid="sag-permission-activate"
                                >
                                    切换项目
                                </button>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            </div>
        </div>
    );
}