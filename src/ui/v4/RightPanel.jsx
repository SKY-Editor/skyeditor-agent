/**
 * SKY Agent v4 UI — 右侧面板（工作区文件 / 本会话附件）
 *  - 工作区：走 v3 kernel 真实能力 file.listTree / file.read / file.reveal（只读），可选引用到对话；
 *  - 附件：汇集本会话用户消息附件 + 输入框待发附件（图片网格 / 文件列表 / 大图 / 详情 / 下载 / 新标签 / 文本预览，Esc 返回）。
 * 默认不渲染（open=false 返回 null），不做窄条占位。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { t } from '../../i18n/index.js';
import { Icon, Loader, attTypeLabel, attHasBody, attBodyUrl } from './primitives.jsx';

const IMAGE_FORMATS = ['svg', 'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'];
const AUDIO_FORMATS = ['wav', 'mp3', 'ogg', 'm4a'];

const formatBytes = size => {
    if (typeof size !== 'number' || !Number.isFinite(size)) return '';
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / 1024 / 1024).toFixed(1)} MB`;
};

const nodeKindLabel = node => {
    if (node.kind === 'folder') return '';
    const ext = (node.ext || '').toLowerCase();
    if (IMAGE_FORMATS.includes(ext)) return 'IMG';
    if (AUDIO_FORMATS.includes(ext)) return 'AUD';
    if (ext === 'js') return 'JS';
    if (ext === 'json') return 'JSON';
    if (ext === 'md') return 'MD';
    if (ext === 'sb3') return 'SB3';
    return 'FILE';
};

function getStack(stack) {
    if (stack) return stack;
    try {
        const v3 = typeof window !== 'undefined' ? window.__SKY_AGENT_V3__ : null;
        return v3 && v3.stack ? v3.stack : null;
    } catch (e) {
        return null;
    }
}

// ---------- 右侧工具侧栏：图标与首页 ----------
// DSH 右侧边栏：居中圆环罗盘 + 四张工具卡片（工作区文件 / 新建终端 / 浏览器 / 更多工具）。
function CompassGlyph() {
    return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M18.6 5.4 15.2 15.2 5.4 18.6 8.8 8.8Z" fill="currentColor" />
        </svg>
    );
}

function TerminalPromptGlyph() {
    return (
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
                d="M4.4 6.2 9.6 12l-5.2 5.8M12.2 17.4h7.4"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

function MoreToolsGlyph() {
    return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3.8" y="3.8" width="6.2" height="6.2" rx="1.2" stroke="currentColor" strokeWidth="1.7" />
            <path d="M15.4 3.4v7.2M11.8 7h7.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            <rect x="3.8" y="14" width="6.2" height="6.2" rx="1.2" stroke="currentColor" strokeWidth="1.7" />
            <rect x="14" y="14" width="6.2" height="6.2" rx="1.2" stroke="currentColor" strokeWidth="1.7" />
        </svg>
    );
}

function ToolSubHeader({ title, onBack, onClose }) {
    return (
        <div className="sag-right-subhead">
            <button
                type="button"
                className="sag-right-back"
                onClick={onBack}
                title={t('返回工具列表')}
                aria-label={t('返回工具列表')}
                data-testid="sag-right-back"
            >
                <Icon name="chevronLeft" size={16} />
            </button>
            <span className="sag-right-subtitle">{title}</span>
            <button
                type="button"
                className="sag-iconbtn"
                onClick={onClose}
                title={t('收起面板')}
                aria-label={t('收起面板')}
                data-testid="sag-right-close"
            >
                <Icon name="close" size={15} />
            </button>
        </div>
    );
}

function ToolsHome({ attachmentCount, onTabChange, onOpenPanel }) {
    const openTab = key => { if (typeof onTabChange === 'function') onTabChange(key); };
    return (
        <div className="sag-tools" data-testid="sag-right-tools">
            <div className="sag-tools-inner">
                <div className="sag-tools-logo" aria-hidden="true">
                    <CompassGlyph />
                </div>
                <div className="sag-tools-list">
                    <button
                        type="button"
                        className="sag-tool-card"
                        onClick={() => openTab('workspace')}
                        data-testid="sag-tool-files"
                    >
                        <span className="sag-tool-ico sag-tool-ico--folder" aria-hidden="true">
                            <Icon name="folder" size={23} />
                        </span>
                        <span className="sag-tool-text">
                            <span className="sag-tool-title">{t('工作区文件')}</span>
                            <span className="sag-tool-desc">{t('浏览会话工作区的文件')}</span>
                        </span>
                        <span className="sag-tool-shortcut">Ctrl + P</span>
                    </button>
                    <button
                        type="button"
                        className="sag-tool-card"
                        onClick={() => { if (typeof onOpenPanel === 'function') onOpenPanel('terminal'); }}
                        data-testid="sag-tool-terminal"
                    >
                        <span className="sag-tool-ico sag-tool-ico--terminal" aria-hidden="true">
                            <TerminalPromptGlyph />
                        </span>
                        <span className="sag-tool-text">
                            <span className="sag-tool-title">
                                {t('新建终端')}
                                <span className="sag-tool-chevron" aria-hidden="true"><Icon name="chevronDown" size={15} /></span>
                            </span>
                            <span className="sag-tool-desc">{t('在会话工作区运行命令')}</span>
                        </span>
                        <span className="sag-tool-shortcut">Ctrl + `</span>
                    </button>
                    <button
                        type="button"
                        className="sag-tool-card"
                        onClick={() => openTab('browser')}
                        data-testid="sag-tool-browser"
                    >
                        <span className="sag-tool-ico sag-tool-ico--globe" aria-hidden="true">
                            <Icon name="globe" size={23} />
                        </span>
                        <span className="sag-tool-text">
                            <span className="sag-tool-title">{t('浏览器')}</span>
                            <span className="sag-tool-desc">{t('浏览网页')}</span>
                        </span>
                        <span className="sag-tool-shortcut">Ctrl + T</span>
                    </button>
                    <button
                        type="button"
                        className="sag-tool-card sag-tool-card--simple"
                        onClick={() => openTab('more')}
                        data-testid="sag-tool-more"
                    >
                        <span className="sag-tool-ico sag-tool-ico--more" aria-hidden="true">
                            <MoreToolsGlyph />
                        </span>
                        <span className="sag-tool-text">
                            <span className="sag-tool-title">{t('更多工具')}</span>
                        </span>
                        {attachmentCount > 0 ? <span className="sag-tool-count">{attachmentCount}</span> : null}
                    </button>
                </div>
            </div>
        </div>
    );
}

function BrowserUnavailable() {
    return (
        <div className="sag-right-body" data-testid="sag-tool-browser-empty">
            <div className="sag-tool-empty">
                <span className="sag-tool-empty-ico" aria-hidden="true"><Icon name="globe" size={26} /></span>
                <strong>{t('浏览器尚未接入')}</strong>
                <span>{t('当前版本的 SKYEditor 宿主没有内置网页浏览器，暂时无法在 Agent 内打开网页。')}</span>
            </div>
        </div>
    );
}

function MoreToolsView({ attachmentCount, onTabChange, onOpenPanel }) {
    const openTab = key => { if (typeof onTabChange === 'function') onTabChange(key); };
    return (
        <div className="sag-right-body" data-testid="sag-tool-more-view">
            <div className="sag-right-scroll">
                <div className="sag-tool-more-list">
                    <button type="button" className="sag-tool-row" onClick={() => openTab('att')} data-testid="sag-tool-more-att">
                        <span className="sag-tool-row-ico"><Icon name="doc" size={16} /></span>
                        <span className="sag-tool-row-text">
                            <strong>{t('本会话附件')}</strong>
                            <span>{t('{n} 个附件', { n: attachmentCount || 0 })}</span>
                        </span>
                        <Icon name="chevronRight" size={14} />
                    </button>
                    <button type="button" className="sag-tool-row" onClick={() => openTab('workspace')} data-testid="sag-tool-more-workspace">
                        <span className="sag-tool-row-ico"><Icon name="folderTree" size={16} /></span>
                        <span className="sag-tool-row-text">
                            <strong>{t('工作区文件树')}</strong>
                            <span>{t('只读预览并引用文件到对话')}</span>
                        </span>
                        <Icon name="chevronRight" size={14} />
                    </button>
                    <button
                        type="button"
                        className="sag-tool-row"
                        onClick={() => { if (typeof onOpenPanel === 'function') onOpenPanel('terminal'); }}
                        data-testid="sag-tool-more-terminal"
                    >
                        <span className="sag-tool-row-ico"><Icon name="terminal" size={16} /></span>
                        <span className="sag-tool-row-text">
                            <strong>{t('宿主终端窗口')}</strong>
                            <span>{t('在浏览器端终端运行命令')}</span>
                        </span>
                        <Icon name="chevronRight" size={14} />
                    </button>
                    <div className="sag-tool-more-note">{t('更多工具能力将在后续版本接入。')}</div>
                </div>
            </div>
        </div>
    );
}

// ---------- 工作区文件树节点 ----------
function TreeNode({ node, depth, stack, preview, onPreview, referencedPaths, onToggleReference }) {
    const [open, setOpen] = useState(false);
    const [children, setChildren] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const isFolder = node.kind === 'folder';
    const isActive = !!preview && preview.node && preview.node.id === node.id;

    const toggle = async () => {
        if (!isFolder) {
            onPreview(node);
            return;
        }
        if (!open && children === null) {
            setLoading(true);
            setError('');
            try {
                const result = await stack.kernel.invoke('file.listTree', { path: node.id, depth: 0 });
                if (result && result.ok && result.data) setChildren(result.data.items || []);
                else {
                    setChildren([]);
                    setError(result && result.error ? result.error.message : t('读取目录失败'));
                }
            } catch (err) {
                setChildren([]);
                setError(err && err.message ? err.message : String(err));
            }
            setLoading(false);
        }
        setOpen(current => !current);
    };

    return (
        <div role="treeitem" aria-expanded={isFolder ? open : undefined}>
            <div
                className={`sag-ws-row${isActive ? ' is-active' : ''}`}
                style={{ paddingLeft: `${6 + depth * 14}px` }}
                onClick={toggle}
                title={node.id}
            >
                <span className="sag-ws-caret">
                    {isFolder ? (loading ? '…' : (open ? '▾' : '▸')) : ''}
                </span>
                <span className="sag-ws-kind">{isFolder ? '' : nodeKindLabel(node)}</span>
                <span className="sag-ws-name">{node.name}</span>
                {isFolder && typeof node.childCount === 'number'
                    ? <span className="sag-ws-meta">{node.childCount}</span> : null}
                {!isFolder && typeof node.size === 'number'
                    ? <span className="sag-ws-meta">{formatBytes(node.size)}</span> : null}
            </div>
            {isFolder && open && (
                <div role="group">
                    {error ? <div className="sag-ws-note is-error" style={{ paddingLeft: `${20 + depth * 14}px` }}>{error}</div> : null}
                    {children && children.length === 0 && !error ? (
                        <div className="sag-ws-note" style={{ paddingLeft: `${20 + depth * 14}px` }}>{t('空目录')}</div>
                    ) : null}
                    {(children || []).map(child => (
                        <TreeNode
                            key={child.id}
                            node={child}
                            depth={depth + 1}
                            stack={stack}
                            preview={preview}
                            onPreview={onPreview}
                            referencedPaths={referencedPaths}
                            onToggleReference={onToggleReference}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

export function WorkspaceView({ stack, referenced, onToggleReference }) {
    const resolvedStack = getStack(stack);
    const [rootItems, setRootItems] = useState(null);
    const [rootError, setRootError] = useState('');
    const [rootLoading, setRootLoading] = useState(false);
    const [preview, setPreview] = useState(null);
    const [revealNote, setRevealNote] = useState('');
    const referencedPaths = useMemo(
        () => new Set((Array.isArray(referenced) ? referenced : []).map(item => item && item.path).filter(Boolean)),
        [referenced]
    );

    const loadRoot = useCallback(async () => {
        if (!resolvedStack) {
            setRootItems([]);
            setRootError(t('v3 内核尚未就绪'));
            return;
        }
        setRootLoading(true);
        setRootError('');
        try {
            const result = await resolvedStack.kernel.invoke('file.listTree', { path: '/', depth: 0 });
            if (result && result.ok && result.data) setRootItems(result.data.items || []);
            else {
                setRootItems([]);
                setRootError(result && result.error
                    ? `${result.error.code || ''} ${result.error.message || ''}`.trim()
                    : t('读取工作区失败'));
            }
        } catch (err) {
            setRootItems([]);
            setRootError(err && err.message ? err.message : String(err));
        }
        setRootLoading(false);
    }, [resolvedStack]);

    useEffect(() => {
        loadRoot();
    }, [loadRoot]);

    const onPreview = useCallback(async node => {
        if (!resolvedStack) return;
        setRevealNote('');
        setPreview({ status: 'loading', node });
        try {
            const result = await resolvedStack.kernel.invoke('file.read', {
                path: node.id,
                includeData: true,
                maxChars: 12000
            });
            if (result && result.ok && result.data) {
                setPreview({ status: 'done', node, data: result.data });
            } else {
                setPreview({
                    status: 'error',
                    node,
                    message: result && result.error
                        ? `${result.error.code || ''} ${result.error.message || ''}`.trim()
                        : t('读取失败')
                });
            }
        } catch (err) {
            setPreview({ status: 'error', node, message: err && err.message ? err.message : String(err) });
        }
    }, [resolvedStack]);

    const locate = async () => {
        if (!preview || !preview.node || !resolvedStack) return;
        try {
            const result = await resolvedStack.kernel.invoke('file.reveal', { path: preview.node.id });
            if (result && result.ok && result.data) {
                setRevealNote(result.data.revealed
                    ? t('已在文件管理器中定位')
                    : t('未定位：{reason}', { reason: result.data.reason || 'no_bridge' }));
            } else {
                setRevealNote(result && result.error
                    ? `${result.error.code || ''} ${result.error.message || ''}`.trim()
                    : t('定位失败'));
            }
        } catch (err) {
            setRevealNote(err && err.message ? err.message : String(err));
        }
    };

    const renderPreviewBody = () => {
        if (!preview) {
            return <div className="sag-ws-note">{t('点击文件查看内容；点击文件夹展开目录。')}</div>;
        }
        if (preview.status === 'loading') {
            return <Loader inline label={t('读取中…')} />;
        }
        if (preview.status === 'error') {
            return <div className="sag-ws-note is-error">{preview.message}</div>;
        }
        const data = preview.data || {};
        const content = data.content;
        if (data.encoding === 'text' && typeof content === 'string') {
            return (
                <>
                    <div className="sag-ws-meta-row">
                        <span>{data.dataFormat || 'text'}</span>
                        <span>{t('{n} 字符{cut}', { n: content.length, cut: data.truncated ? t('（已截断）') : '' })}</span>
                    </div>
                    <pre className="sag-ws-pre">{content}</pre>
                </>
            );
        }
        if (data.encoding === 'dataUri' && typeof content === 'string') {
            const format = String(data.dataFormat || '').toLowerCase();
            if (format === 'svg' || IMAGE_FORMATS.includes(format) || /^data:image\//i.test(content)) {
                return (
                    <>
                        <img className="sag-ws-img" src={content} alt={preview.node.name} />
                        <div className="sag-ws-meta-row">
                            <span>{format || 'image'}</span>
                            <span>{formatBytes(data.size)}</span>
                        </div>
                    </>
                );
            }
            if (AUDIO_FORMATS.includes(format) || /^data:audio\//i.test(content)) {
                return (
                    <>
                        <audio className="sag-ws-audio" controls src={content} />
                        <div className="sag-ws-meta-row">
                            <span>{format || 'audio'}</span>
                            <span>{formatBytes(data.size)}</span>
                        </div>
                    </>
                );
            }
            return (
                <div className="sag-ws-note">
                    {t('{format} 数据（{size}），此类型不支持内联预览。', {
                        format: format || t('二进制'),
                        size: formatBytes(data.size) || t('未知大小')
                    })}
                </div>
            );
        }
        return (
            <>
                <div className="sag-ws-note">{data.note || t('没有可预览的内容')}</div>
                {data.dataFormat || data.size ? (
                    <div className="sag-ws-meta-row">
                        {data.dataFormat ? <span>{data.dataFormat}</span> : null}
                        {typeof data.size === 'number' ? <span>{formatBytes(data.size)}</span> : null}
                    </div>
                ) : null}
            </>
        );
    };

    const previewNode = preview && preview.node ? preview.node : null;
    const isReferenced = previewNode ? referencedPaths.has(previewNode.id) : false;
    const isFile = previewNode && previewNode.kind !== 'folder';

    return (
        <div className="sag-right-body" data-testid="sag-workspace">
            <div className="sag-right-bar">
                <span className="sag-right-bar-name">{previewNode ? previewNode.id : t('项目工作区')}</span>
                <button type="button" className="sag-iconbtn" onClick={loadRoot} disabled={rootLoading} title={t('刷新')} aria-label={t('刷新')}>
                    <Icon name="refresh" size={14} />
                </button>
            </div>
            <div className="sag-right-scroll" role="tree">
                {rootLoading && rootItems === null ? <Loader inline label={t('读取工作区…')} /> : null}
                {rootError ? <div className="sag-ws-note is-error">{rootError}</div> : null}
                {(rootItems || []).map(item => (
                    <TreeNode
                        key={item.id}
                        node={item}
                        depth={0}
                        stack={resolvedStack}
                        preview={preview}
                        onPreview={onPreview}
                        referencedPaths={referencedPaths}
                        onToggleReference={onToggleReference}
                    />
                ))}
                {rootItems && rootItems.length === 0 && !rootError ? (
                    <div className="sag-ws-note">{t('工作区为空')}</div>
                ) : null}
            </div>
            <div className="sag-ws-preview">
                <div className="sag-ws-preview-head">
                    <span className="sag-ws-preview-name">{previewNode ? previewNode.name : t('预览')}</span>
                    {isFile && typeof onToggleReference === 'function' ? (
                        <button
                            type="button"
                            className={`sag-chip-sm${isReferenced ? ' is-on' : ''}`}
                            onClick={() => onToggleReference({ path: previewNode.id, name: previewNode.name })}
                        >
                            {isReferenced ? t('取消引用') : t('引用到对话')}
                        </button>
                    ) : null}
                    {isFile ? (
                        <button type="button" className="sag-chip-sm" onClick={locate}>{t('定位')}</button>
                    ) : null}
                </div>
                {previewNode ? <div className="sag-ws-preview-path" title={previewNode.id}>{previewNode.id}</div> : null}
                {revealNote ? <div className="sag-ws-note">{revealNote}</div> : null}
                {renderPreviewBody()}
            </div>
        </div>
    );
}

// ---------- 本会话附件 ----------
export function AttachmentsView({ items, focus, onOpenPanel }) {
    const rows = useMemo(() => (Array.isArray(items)
        ? items.filter(a => a && a.name).map((a, i) => ({ att: a, key: String(a.id || `att-${i}-${a.name}`) }))
        : []), [items]);
    const imageRows = useMemo(() => rows.filter(r => r.att.kind === 'image' && !!r.att.preview), [rows]);
    const fileRows = useMemo(() => rows.filter(r => !(r.att.kind === 'image' && !!r.att.preview)), [rows]);
    const [previewKey, setPreviewKey] = useState(null);
    const [detailKey, setDetailKey] = useState(null);
    const [activeKey, setActiveKey] = useState(null);

    const previewRow = previewKey ? (rows.find(r => r.key === previewKey) || null) : null;
    const detailRow = detailKey ? (rows.find(r => r.key === detailKey) || null) : null;

    // 对话内点击附件定位：图片直达大图，文本/二进制直达详情，并高亮滚动到该条目
    useEffect(() => {
        if (!focus || !focus.item) return undefined;
        const f = focus.item;
        const row = rows.find(r => (f.id && r.att.id === f.id)
            || (r.att.name === f.name && (f.size == null || r.att.size === f.size)));
        if (!row) return undefined;
        setActiveKey(row.key);
        if (row.att.kind === 'image' && row.att.preview) {
            setDetailKey(null);
            setPreviewKey(row.key);
        } else {
            setPreviewKey(null);
            setDetailKey(row.key);
        }
        const timer = window.setTimeout(() => {
            const el = document.querySelector(`[data-att-key="${row.key}"]`);
            if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
        }, 80);
        return () => window.clearTimeout(timer);
    }, [focus, rows]);

    // Esc 仅退出面板内部的大图 / 详情，不拦截其它按键
    useEffect(() => {
        if (!previewKey && !detailKey) return undefined;
        const onKey = e => {
            if (e.key === 'Escape') {
                setPreviewKey(null);
                setDetailKey(null);
            }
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

    if (total === 0) {
        return (
            <div className="sag-right-body">
                <div className="sag-right-scroll">
                    <div className="sag-att-empty">
                        {t('当前会话还没有附件')}
                        <span>{t('发送图片或文件后会自动汇集到这里')}</span>
                        {typeof onOpenPanel === 'function' && (
                            <div className="sag-btn-row" style={{ justifyContent: 'center', marginTop: 10 }}>
                                <button type="button" className="sag-btn sag-btn--sm" onClick={() => onOpenPanel('files')}>
                                    <Icon name="folder" size={13} />{t('工作区文件')}
                                </button>
                                <button type="button" className="sag-btn sag-btn--sm" onClick={() => onOpenPanel('terminal')}>
                                    <Icon name="terminal" size={13} />{t('新建终端')}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="sag-right-body" data-testid="sag-att-panel">
            <div className="sag-right-scroll">
                {imageRows.length > 0 && (
                    <section className="sag-att-sec">
                        <div className="sag-att-sec-title">
                            <Icon name="image" size={12} />
                            <span>{t('图片')}</span>
                            <span className="sag-att-sec-num">{imageRows.length}</span>
                        </div>
                        <div className="sag-att-grid">
                            {imageRows.map(row => (
                                <button
                                    type="button"
                                    key={row.key}
                                    className={`sag-att-thumb${activeKey === row.key || previewKey === row.key ? ' is-active' : ''}`}
                                    data-att-key={row.key}
                                    onClick={() => { setActiveKey(row.key); setPreviewKey(row.key); setDetailKey(null); }}
                                    title={t('{name}（查看大图）', { name: row.att.name })}
                                >
                                    <img src={row.att.preview} alt={row.att.name} loading="lazy" />
                                    <span>{row.att.name}</span>
                                </button>
                            ))}
                        </div>
                    </section>
                )}
                {fileRows.length > 0 && (
                    <section className="sag-att-sec">
                        <div className="sag-att-sec-title">
                            <Icon name="doc" size={12} />
                            <span>{t('文件')}</span>
                            <span className="sag-att-sec-num">{fileRows.length}</span>
                        </div>
                        <ul className="sag-att-files">
                            {fileRows.map(row => (
                                <li key={row.key}>
                                    <button
                                        type="button"
                                        className={`sag-att-file${activeKey === row.key || detailKey === row.key ? ' is-active' : ''}`}
                                        data-att-key={row.key}
                                        onClick={() => { setActiveKey(row.key); setDetailKey(row.key); setPreviewKey(null); }}
                                        title={t('{name}（打开）', { name: row.att.name })}
                                    >
                                        <span className="sag-att-file-ico"><Icon name="file" size={15} /></span>
                                        <span className="sag-att-file-main">
                                            <span className="sag-att-file-name">{row.att.name}</span>
                                            <span className="sag-att-file-meta">
                                                {attTypeLabel(row.att)} · {row.att.sizeText || t('大小未知')}
                                            </span>
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
            </div>

            {previewRow && (
                <div className="sag-ws-preview">
                    <div className="sag-att-viewer">
                        <div className="sag-att-viewer-head">
                            <button type="button" className="sag-iconbtn" onClick={() => setPreviewKey(null)} title={t('返回列表')} aria-label={t('返回列表')}>
                                <Icon name="chevronLeft" size={15} />
                            </button>
                            <span className="sag-att-viewer-name" title={previewRow.att.name}>{previewRow.att.name}</span>
                            <button type="button" className="sag-iconbtn" onClick={() => handleDownload(previewRow)} title={t('下载原图')} aria-label={t('下载原图')}>
                                <Icon name="upload" size={14} />
                            </button>
                        </div>
                        <div className="sag-att-viewer-body">
                            <img className="sag-att-viewer-img" src={previewRow.att.preview} alt={previewRow.att.name} />
                        </div>
                        <div className="sag-att-foot">{attTypeLabel(previewRow.att)} · {previewRow.att.sizeText || t('大小未知')}</div>
                    </div>
                </div>
            )}
            {detailRow && (
                <div className="sag-ws-preview">
                    <div className="sag-att-viewer">
                        <div className="sag-att-viewer-head">
                            <button type="button" className="sag-iconbtn" onClick={() => setDetailKey(null)} title={t('返回列表')} aria-label={t('返回列表')}>
                                <Icon name="chevronLeft" size={15} />
                            </button>
                            <span className="sag-att-viewer-name" title={detailRow.att.name}>{detailRow.att.name}</span>
                            {attHasBody(detailRow.att) && (
                                <button type="button" className="sag-iconbtn" onClick={() => handleOpenNewTab(detailRow)} title={t('在新标签打开')} aria-label={t('在新标签打开')}>
                                    <Icon name="external" size={14} />
                                </button>
                            )}
                            {attHasBody(detailRow.att) && (
                                <button type="button" className="sag-iconbtn" onClick={() => handleDownload(detailRow)} title={t('下载文件')} aria-label={t('下载文件')}>
                                    <Icon name="upload" size={14} />
                                </button>
                            )}
                        </div>
                        <div className="sag-att-viewer-body">
                            <div className="sag-att-meta">
                                <div><span>{t('类型')}</span><b>{attTypeLabel(detailRow.att)}</b></div>
                                <div><span>{t('大小')}</span><b>{detailRow.att.sizeText || '—'}</b></div>
                                <div><span>{t('形式')}</span><b>{detailRow.att.mime || t('未提供')}</b></div>
                            </div>
                            {typeof detailRow.att.text === 'string' && detailRow.att.text.length > 0 ? (
                                <>
                                    <div className="sag-att-text-head">
                                        <span>{t('文本内容预览')}</span>
                                        <span>{detailRow.att.truncated ? t('附件过长，仅显示前段正文') : t('共 {n} 字', { n: detailRow.att.text.length })}</span>
                                    </div>
                                    <pre className="sag-att-pre">{detailRow.att.text.slice(0, 6000)}</pre>
                                </>
                            ) : (
                                <div className="sag-att-note">
                                    {detailRow.att.kind === 'image'
                                        ? t('该图片的缩略图仅存在于当前会话内存，重新打开会话后不再保留，这里只展示文件元信息。')
                                        : t('该格式为二进制文件，浏览器端没有可内联预览的文本，这里只展示文件元信息。')}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

// ---------- 右侧面板外壳：工具首页 / 工作区 / 附件 / 浏览器 / 更多工具 ----------
export default function RightPanel({
    open,
    leaving,
    tab,
    onTabChange,
    onClose,
    attachments,
    focus,
    stack,
    onOpenPanel,
    referenced,
    onToggleReference
}) {
    // 右侧栏宽度展开 / 收起由 CSS transition 驱动（非线性缓动）；先以 0 宽度挂载，
    // 经两帧布局确认后再切换 is-open，保证首次展开有完整的 0 → 目标宽度动画。
    const [entered, setEntered] = useState(false);
    useEffect(() => {
        if (!open) {
            if (entered) setEntered(false);
            return undefined;
        }
        if (leaving || entered) return undefined;
        let raf1 = 0;
        let raf2 = 0;
        raf1 = window.requestAnimationFrame(() => {
            raf2 = window.requestAnimationFrame(() => setEntered(true));
        });
        return () => {
            window.cancelAnimationFrame(raf1);
            window.cancelAnimationFrame(raf2);
        };
    }, [open, leaving, entered]);
    if (!open) return null;
    const active = tab === 'att' || tab === 'workspace' || tab === 'browser' || tab === 'more'
        ? tab : 'tools';
    const count = Array.isArray(attachments) ? attachments.length : 0;
    const titles = {
        workspace: t('工作区文件'),
        att: t('本会话附件'),
        browser: t('浏览器'),
        more: t('更多工具')
    };
    return (
        <aside
            className={`sag-right sag-right--tools${entered && !leaving ? ' is-open' : ''}${leaving ? ' is-leaving' : ''}`}
            data-testid="sag-right-panel"
            data-view={active}
            aria-label={t('侧栏')}
        >
            <div className="sag-right-inner">
                {active === 'tools' ? (
                    <ToolsHome attachmentCount={count} onTabChange={onTabChange} onOpenPanel={onOpenPanel} />
                ) : (
                    <>
                        <ToolSubHeader
                            title={titles[active]}
                            onBack={() => { if (onTabChange) onTabChange('tools'); }}
                            onClose={onClose}
                        />
                        {active === 'workspace' ? (
                            <WorkspaceView stack={stack} referenced={referenced} onToggleReference={onToggleReference} />
                        ) : active === 'att' ? (
                            <AttachmentsView items={attachments} focus={focus} onOpenPanel={onOpenPanel} />
                        ) : active === 'browser' ? (
                            <BrowserUnavailable />
                        ) : (
                            <MoreToolsView attachmentCount={count} onTabChange={onTabChange} onOpenPanel={onOpenPanel} />
                        )}
                    </>
                )}
            </div>
        </aside>
    );
}