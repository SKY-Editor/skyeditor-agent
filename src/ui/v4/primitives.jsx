/**
 * SKY Agent v4 UI — 基础原语
 * 图标 / 品牌标 / 加载态 / Markdown 流式渲染 / 复制与点赞 / 大图灯箱 / 附件小工具
 */
import React, { useState, useRef, useEffect, useMemo, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { t } from '../../i18n/index.js';

marked.setOptions({ gfm: true, breaks: true });

// ---------- 图标（16px 线性，currentColor） ----------
const ICON_PATHS = {
    plus: <path d="M8 3.2v9.6M3.2 8h9.6" />,
    plusCircle: <><circle cx="8" cy="8" r="5.7" /><path d="M8 5.3v5.4M5.3 8h5.4" /></>,
    home: <><path d="M2.6 7.3 8 2.7l5.4 4.6" /><path d="M4.2 6.5v6.2c0 .4.3.8.8.8h6c.5 0 .8-.4.8-.8V6.5" /></>,
    plugins: <path d="M4.6 2.8h2a1.4 1.4 0 1 1 2.8 0h2A1.2 1.2 0 0 1 12.6 4v2.2a1.4 1.4 0 1 1 0 2.8V11.2a1.2 1.2 0 0 1-1.2 1.2H4.6A1.2 1.2 0 0 1 3.4 11.2V9a1.4 1.4 0 1 1 0-2.8V4A1.2 1.2 0 0 1 4.6 2.8Z" />,
    overview: <><rect x="2.4" y="2.4" width="4.6" height="4.6" rx="1" /><rect x="9" y="2.4" width="4.6" height="4.6" rx="1" /><rect x="2.4" y="9" width="4.6" height="4.6" rx="1" /><rect x="9" y="9" width="4.6" height="4.6" rx="1" /></>,
    model: <><path d="M2.5 4.5h6M11.5 4.5h2M2.5 8h2M7 8h6.5M2.5 11.5h8M13 11.5h.5" /><circle cx="10" cy="4.5" r="1.3" /><circle cx="5.8" cy="8" r="1.3" /><circle cx="12" cy="11.5" r="1" /></>,
    chat: <><path d="M2.6 4.4A1.8 1.8 0 0 1 4.4 2.6h7.2a1.8 1.8 0 0 1 1.8 1.8v4a1.8 1.8 0 0 1-1.8 1.8H8l-2.6 2.6V10.2h-1a1.8 1.8 0 0 1-1.8-1.8z" /><path d="M5.4 5.4h5.2M5.4 7.6h3.4" /></>,
    settings: <><circle cx="8" cy="8" r="2.1" /><path d="M13.1 9.7a1.1 1.1 0 0 0 .2 1.2l.1.1a1.3 1.3 0 1 1-1.9 1.9l-.1-.1a1.1 1.1 0 0 0-1.2-.2 1.1 1.1 0 0 0-.7 1v.2a1.3 1.3 0 1 1-2.6 0v-.1a1.1 1.1 0 0 0-.7-1 1.1 1.1 0 0 0-1.2.2l-.1.1a1.3 1.3 0 1 1-1.9-1.9l.1-.1a1.1 1.1 0 0 0 .2-1.2 1.1 1.1 0 0 0-1-.7h-.2a1.3 1.3 0 1 1 0-2.6h.1a1.1 1.1 0 0 0 1-.7 1.1 1.1 0 0 0-.2-1.2l-.1-.1a1.3 1.3 0 1 1 1.9-1.9l.1.1a1.1 1.1 0 0 0 1.2.2h.1a1.1 1.1 0 0 0 .7-1v-.2a1.3 1.3 0 1 1 2.6 0v.1a1.1 1.1 0 0 0 .7 1 1.1 1.1 0 0 0 1.2-.2l.1-.1a1.3 1.3 0 1 1 1.9 1.9l-.1.1a1.1 1.1 0 0 0-.2 1.2v.1a1.1 1.1 0 0 0 1 .7h.2a1.3 1.3 0 1 1 0 2.6h-.1a1.1 1.1 0 0 0-1 .7z" /></>,
    sidebar: <><rect x="2.2" y="2.6" width="11.6" height="10.8" rx="2" /><path d="M6.2 2.8v10.4" /></>,
    panel: <><rect x="2.2" y="2.6" width="11.6" height="10.8" rx="2" /><path d="M9.8 2.8v10.4" /></>,
    more: <><circle cx="3.4" cy="8" r="1" fill="currentColor" stroke="none" /><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" /><circle cx="12.6" cy="8" r="1" fill="currentColor" stroke="none" /></>,
    send: <><path d="M8 12.6V3.4" /><path d="M4 7.2 8 3.2l4 4" /></>,
    stop: <rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.2" fill="currentColor" stroke="none" />,
    upload: <><path d="M13 9.6v2.6a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 12.2V9.6" /><path d="M8 10.2V2.6M5 5.5 8 2.5l3 3" /></>,
    download: <><path d="M13 9.8v2.4a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 12.2V9.8" /><path d="M8 2.6v7.6M5 7.4 8 10.4l3-3" /></>,
    close: <path d="M3.6 3.6l8.8 8.8M12.4 3.6 3.6 12.4" />,
    chevronDown: <path d="M3.6 6 8 10.4 12.4 6" />,
    chevronRight: <path d="M6 3.6 10.4 8 6 12.4" />,
    chevronLeft: <path d="M10 3.6 5.6 8 10 12.4" />,
    check: <path d="M3 8.4 6.4 11.6 13 4.6" />,
    error: <><circle cx="8" cy="8" r="5.6" /><path d="M8 5v3.6M8 10.9v.1" /></>,
    copy: <><rect x="5.4" y="5.4" width="7.6" height="8" rx="1.4" /><path d="M10.4 5.2V3.8A1.2 1.2 0 0 0 9.2 2.6H4.2A1.2 1.2 0 0 0 3 3.8v6.4A1.2 1.2 0 0 0 4.2 11.4h1.2" /></>,
    like: <><path d="M2.6 7.1h1.6v5.3H2.6z" /><path d="M4.2 12.4V7l2.5-4.2c.5-.8 1.6-.4 1.6.5v2.2h2.5c.9 0 1.5.7 1.4 1.6l-.6 3.6c-.1.7-.7 1.2-1.4 1.2H4.2z" /></>,
    dislike: <><g transform="rotate(180 8 8)"><path d="M2.6 7.1h1.6v5.3H2.6z" /><path d="M4.2 12.4V7l2.5-4.2c.5-.8 1.6-.4 1.6.5v2.2h2.5c.9 0 1.5.7 1.4 1.6l-.6 3.6c-.1.7-.7 1.2-1.4 1.2H4.2z" /></g></>,
    refresh: <><path d="M13 8a5 5 0 1 1-1.5-3.5" /><path d="M13 2.6v2.8h-2.8" /></>,
    pin: <><path d="M9.8 2.4 13.6 6.2 12.2 7.6l-.5-.5-2.4 2.4.2 2.7-1 1-2.6-2.6-2.8 2.8-.8-.8 2.8-2.8L2.5 7.2l1-1 2.7.2 2.4-2.4-.5-.5z" /></>,
    trash: <><path d="M2.8 4.4h10.4M6 4.4V3a.8.8 0 0 1 .8-.8h2.4a.8.8 0 0 1 .8.8v1.4M4.2 4.4l.6 8.2a1 1 0 0 0 1 .9h4.4a1 1 0 0 0 1-.9l.6-8.2" /></>,
    edit: <><path d="M9.6 3 13 6.4 5.6 13.8H2.2v-3.4z" /><path d="M8.2 4.4 11.6 7.8" /></>,
    spark: <><path d="M8 2.2 9.5 6.5 13.8 8 9.5 9.5 8 13.8 6.5 9.5 2.2 8 6.5 6.5z" /></>,
    search: <><circle cx="7" cy="7" r="4.4" /><path d="M10.3 10.3 13.8 13.8" /></>,
    terminal: <><rect x="2.2" y="3" width="11.6" height="10" rx="1.8" /><path d="M5 6.4 7.2 8 5 9.6M8.4 10h2.8" /></>,
    folder: <path d="M2.2 4.4a1.2 1.2 0 0 1 1.2-1.2h3l1.4 1.6h4.8a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2z" />,
    file: <><path d="M4 2.4h5.4L12.4 5.4v8.2H4z" /><path d="M9.2 2.6v3h3" /></>,
    external: <><path d="M9.2 2.6h4.2v4.2M13.4 2.6 7.8 8.2" /><path d="M11.4 9.2v3.2a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V5.8a1 1 0 0 1 1-1h3.2" /></>,
    arrowRight: <><path d="M3 8h10M9 4l4 4-4 4" /></>,
    image: <><rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" /><circle cx="5.8" cy="6" r="1.1" /><path d="M2.6 11.4 6 8.2l2.4 2.2 2-1.8 3 2.8" /></>,
    doc: <><path d="M4 2.4h5.4L12.4 5.4v8.2H4z" /><path d="M9.2 2.6v3h3M6 8.2h4.4M6 10.6h3" /></>,
    volume: <><path d="M2.6 6v4h2.2l3.2 2.6V3.4L4.8 6z" /><path d="M10.4 5.6a3.4 3.4 0 0 1 0 4.8M12.2 3.8a6 6 0 0 1 0 8.4" /></>,
    info: <><circle cx="8" cy="8" r="5.6" /><path d="M8 7.4v3.4M8 5.1v.1" /></>,
    user: <><circle cx="8" cy="5.6" r="2.6" /><path d="M3 13.4c.6-2.4 2.6-3.7 5-3.7s4.4 1.3 5 3.7" /></>,
    clock: <><circle cx="8" cy="8" r="5.6" /><path d="M8 4.8V8l2.2 1.4" /></>,
    gauge: <><path d="M2.3 11.4a5.8 5.8 0 1 1 11.4 0" /><path d="M8 9.2 10.9 5.8" /><circle cx="8" cy="9.6" r="0.9" fill="currentColor" stroke="none" /></>,
    database: <><ellipse cx="8" cy="4.2" rx="5.1" ry="2.2" /><path d="M2.9 4.2v3.6c0 1.2 2.3 2.2 5.1 2.2s5.1-1 5.1-2.2V4.2" /><path d="M2.9 7.8v3.6c0 1.2 2.3 2.2 5.1 2.2s5.1-1 5.1-2.2V7.8" /></>,
    link: <><path d="M6.6 9.4a2.8 2.8 0 0 0 4 0l1.8-1.8a2.8 2.8 0 1 0-4-4l-.9.9" /><path d="M9.4 6.6a2.8 2.8 0 0 0-4 0L3.6 8.4a2.8 2.8 0 1 0 4 4l.9-.9" /></>,
    code: <><path d="M5.6 4.6 2.2 8l3.4 3.4M10.4 4.6 13.8 8l-3.4 3.4M9 3.2 7 12.8" /></>,
    eye: <><path d="M1.6 8S4 3.6 8 3.6 14.4 8 14.4 8 12 12.4 8 12.4 1.6 8 1.6 8z" /><circle cx="8" cy="8" r="2" /></>,
    shield: <><path d="M8 2 13 3.8v3.8c0 3-2.1 5.2-5 6.4-2.9-1.2-5-3.4-5-6.4V3.8z" /></>,
    shieldEdit: <><path d="M8 2 13 3.8v3.8c0 3-2.1 5.2-5 6.4-2.9-1.2-5-3.4-5-6.4V3.8z" /><path d="M5.4 9.8 9.4 5.8l1.2 1.2-4 4H5.4z" /></>,
    shieldAlert: <><path d="M8 2 13 3.8v3.8c0 3-2.1 5.2-5 6.4-2.9-1.2-5-3.4-5-6.4V3.8z" /><path d="M8 5.5v3.1M8 10.6v.1" /></>,
    shieldCheck: <><path d="M8 2 13 3.8v3.8c0 3-2.1 5.2-5 6.4-2.9-1.2-5-3.4-5-6.4V3.8z" /><path d="M5.6 7.9 7.4 9.7 10.6 6.4" /></>,
    folderPlus: <><path d="M2.2 4.4a1.2 1.2 0 0 1 1.2-1.2h3l1.4 1.6h4.8a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2z" /><path d="M8 7v3.2M6.4 8.6h3.2" /></>,
    target: <><circle cx="8" cy="8" r="5.6" /><circle cx="8" cy="8" r="2.2" /><path d="M8 1.6v1.6M8 12.8v1.6M1.6 8h1.6M12.8 8h1.6" /></>,
    key: <><circle cx="5.4" cy="9.4" r="2.8" /><path d="M7.4 7.4 13.2 2.8M11 2.6h2.6v2.6M9.4 4.6 11 6.2" /></>,
    login: <><path d="M9.4 2.8h2.7a1.1 1.1 0 0 1 1.1 1.1v8.2a1.1 1.1 0 0 1-1.1 1.1H9.4" /><path d="M2.8 8h6.4M6.6 5.2 3.8 8l2.8 2.8" /></>,
    logout: <><path d="M6.6 2.8H3.9a1.1 1.1 0 0 0-1.1 1.1v8.2a1.1 1.1 0 0 0 1.1 1.1h2.7" /><path d="M6.8 8h6.4M10.6 5.2 13.4 8l-2.8 2.8" /></>,
    folderOpen: <><path d="M2.2 5.2V4.4a1.2 1.2 0 0 1 1.2-1.2h3l1.4 1.6h4.8a1.2 1.2 0 0 1 1.2 1.2v.4" /><path d="M2.2 5.2h11.6l-1.1 6.4a1.2 1.2 0 0 1-1.2 1H3.5a1.2 1.2 0 0 1-1.2-1z" /></>,
    folderTree: <><path d="M2.2 4.4a1.2 1.2 0 0 1 1.2-1.2h3l1.4 1.6h4.8a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2z" /><path d="M5.2 7.4h5.6M5.2 10h3.8" /></>,
    workspaceAdd: <><path d="M8.6 2.8H3.6a1.2 1.2 0 0 0-1.2 1.2v8.2a1.2 1.2 0 0 0 1.2 1.2h8.4a1.2 1.2 0 0 0 1.2-1.2V8.2" /><path d="M11.8 2.2v4.2M9.7 4.3h4.2" /></>,
    list: <><path d="M5.6 4h7.6M5.6 8h7.6M5.6 12h7.6" /><circle cx="2.8" cy="4" r=".75" fill="currentColor" stroke="none" /><circle cx="2.8" cy="8" r=".75" fill="currentColor" stroke="none" /><circle cx="2.8" cy="12" r=".75" fill="currentColor" stroke="none" /></>,
    sort: <><path d="M5 3.2v9.6M5 3.2 3.2 5M5 3.2l1.8 1.8" /><path d="M11 12.8V3.2M11 12.8l-1.8-1.8M11 12.8l1.8-1.8" /></>,
    archive: <><rect x="2.2" y="2.8" width="11.6" height="3.2" rx="1" /><path d="M3.4 6v6.2a1.2 1.2 0 0 0 1.2 1.2h6.8a1.2 1.2 0 0 0 1.2-1.2V6" /><path d="M6.2 8.8h3.6" /></>,
    mail: <><rect x="2.2" y="3.4" width="11.6" height="9.2" rx="1.6" /><path d="M2.8 4.6 8 8.6l5.2-4" /></>,
    branch: <><circle cx="4.2" cy="3.6" r="1.6" /><circle cx="4.2" cy="12.4" r="1.6" /><circle cx="11.8" cy="5.8" r="1.6" /><path d="M4.2 5.2v5.6M11.8 7.4c0 2.4-2.2 3.2-5 3.2" /></>,
    archiveOff: <><path d="M2.2 2.8h9.4M13.8 3.8v1.2a1 1 0 0 1-1 1h-3.4M3.4 6v6.2a1.2 1.2 0 0 0 1.2 1.2h6.8a1.2 1.2 0 0 0 1.2-1.2V8.2" /><path d="M2 2 14 14" /></>,
    layers: <><path d="M8 2 14 5.2 8 8.4 2 5.2z" /><path d="M2 8.2 8 11.4l6-3.2M2 11 8 14.2l6-3.2" /></>,
    globe: <><circle cx="8" cy="8" r="5.6" /><path d="M2.4 8h11.2M8 2.4c1.8 1.8 1.8 9.4 0 11.2M8 2.4c-1.8 1.8-1.8 9.4 0 11.2" /></>,
    wave: <><path d="M2 8h1.6l1.4-4 2 8 2-10 2 8 1.4-2H14" /></>,
    palette: <><path d="M8 2.2a5.8 5.8 0 1 0 0 11.6c.8 0 1.2-.5 1.2-1.1 0-.4-.1-.7-.3-1-.2-.3-.3-.6-.3-1 0-.7.6-1.2 1.3-1.2h1.4a2.6 2.6 0 0 0 2.6-2.6C13.8 4.5 11.3 2.2 8 2.2z" /><circle cx="5.2" cy="6.4" r="0.7" fill="currentColor" stroke="none" /><circle cx="7.4" cy="4.6" r="0.7" fill="currentColor" stroke="none" /><circle cx="10" cy="5.2" r="0.7" fill="currentColor" stroke="none" /></>,
    rocket: <><path d="M8.6 10.2c2.4-2.2 4-5 4.2-8-3 .2-5.8 1.8-8 4.2L3 8.2l2.4.6L7 11l.6 2.4z" /><circle cx="9.6" cy="6.4" r="1" /><path d="M4.8 11.2c-.9.9-1.2 2.6-1.2 2.6s1.7-.3 2.6-1.2" /></>,
    wand: <><path d="M3 13 11 5M9.6 3.6l1.2 1.2M12 2.8v1.6M13.4 5.6h-1.6M5 3v1.2M4.4 3.6H3.2M12.6 9.6v1.2M13.2 10.2h-1.2" /></>
};

export function Icon({ name, size = 16, className }) {
    const d = ICON_PATHS[name];
    if (!d) return null;
    return (
        <svg
            className={className}
            width={size}
            height={size}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            {d}
        </svg>
    );
}

/** 品牌标：立方体六边形（与旧首页 mark 同源） */
export function BrandGlyph({ size = 16 }) {
    return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 1.9 13.6 5v6L8 14.1 2.4 11V5z" />
            <path d="M8 8v6.1M8 8 13.6 5M8 8 2.4 5" />
        </svg>
    );
}

// ---------- 加载态 ----------
export function Loader({ label, inline }) {
    if (inline) {
        return (
            <span className="sag-inline-loading" role="status" aria-live="polite" data-testid="sag-inline-loading">
                <span className="sag-inline-spin" aria-hidden="true"><span className="sag-spin" /></span>
                {label ? <span>{label}</span> : null}
            </span>
        );
    }
    return (
        <div className="sag-loader" role="status" aria-live="polite">
            <span className="sag-loader-row">
                <span className="sag-loader-mark" aria-hidden="true"><BrandGlyph size={18} /></span>
                <span className="sag-loader-dots" aria-hidden="true"><i /><i /><i /></span>
            </span>
            {label ? <span className="sag-loader-label">{label}</span> : null}
        </div>
    );
}

// ---------- Markdown ----------
export function renderMarkdownHtml(text) {
    const src = String(text || '');
    if (!src) return '';
    try {
        return DOMPurify.sanitize(marked.parse(src));
    } catch (e) {
        return src;
    }
}

export function Markdown({ text }) {
    const html = useMemo(() => renderMarkdownHtml(text), [text]);
    return <div className="sag-md" dangerouslySetInnerHTML={{ __html: html }} />;
}

const MAX_ANIM_CHARS = 240;

// 计算 stable / tail 切分点：未闭合代码块优先，否则按空行边界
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
        return { stable: s.slice(0, lastFence), tail: s.slice(lastFence) };
    }
    let boundary = 0;
    let p = s.indexOf('\n\n');
    while (p !== -1) {
        let q = p;
        while (q < s.length && s[q] === '\n') q += 1;
        boundary = q;
        p = s.indexOf('\n\n', q);
    }
    return { stable: s.slice(0, boundary), tail: s.slice(boundary) };
}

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
    for (let k = nodes.length - 1; k >= 0 && remain > 0; k -= 1) {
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
            span.className = 'sag-char';
            span.textContent = ch;
            frag.appendChild(span);
        });
        if (textNode.parentNode) textNode.parentNode.replaceChild(frag, textNode);
        remain -= take;
    }
}

/**
 * 流式逐字 + Markdown 兼容渲染：stable 区走 marked+DOMPurify，tail 区逐字符做淡入动画；
 * 结束（done）时整段按 Markdown 重渲染一次。与旧版 StreamMarkdown 行为一致，类名改为 sag-*。
 */
export function StreamMarkdown({ text, done }) {
    const stableRef = useRef(null);
    const tailRef = useRef(null);
    const stRef = useRef({ stable: null, tailLen: 0, everStreamed: false });

    useLayoutEffect(() => {
        const str = String(text || '');
        const st = stRef.current;
        const stableEl = stableRef.current;
        const tailEl = tailRef.current;
        if (!done) st.everStreamed = true;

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
            for (let i = 0; i < added.length; i += 1) {
                const ch = added.charAt(i);
                if (/\s/.test(ch)) {
                    frag.appendChild(document.createTextNode(ch));
                    continue;
                }
                const span = document.createElement('span');
                if (i >= animFrom) {
                    span.className = 'sag-char sag-char--new';
                    // R41：缩短逐字入场延迟（14ms × 最多 220ms → 4ms × 最多 72ms），高速流出时不拖慢显示
                    span.style.animationDelay = `${Math.min((i - animFrom) * 4, 72)}ms`;
                } else {
                    span.className = 'sag-char';
                }
                span.textContent = ch;
                frag.appendChild(span);
            }
            tailEl.appendChild(frag);
            st.tailLen = tail.length;
        }
    }, [text, done]);

    return (
        <div className="sag-md">
            <div className="sag-md-stable" ref={stableRef} />
            <div className="sag-md-tail" ref={tailRef} />
        </div>
    );
}

// ---------- 复制按钮 / 回答操作行 ----------
export function CopyButton({ text }) {
    const [copied, setCopied] = useState(false);
    const timerRef = useRef(null);
    const copiedRef = useRef(false);
    useEffect(() => () => clearTimeout(timerRef.current), []);

    const handleCopy = e => {
        e.stopPropagation();
        if (!text) return;
        try {
            navigator.clipboard.writeText(text);
        } catch (err) {
            // 剪贴板不可用时静默失败，不阻断反馈
        }
        if (copiedRef.current) clearTimeout(timerRef.current);
        copiedRef.current = true;
        setCopied(true);
        timerRef.current = setTimeout(() => {
            copiedRef.current = false;
            setCopied(false);
        }, 2500);
    };

    return (
        <button
            type="button"
            className={`sag-copy-btn${copied ? ' is-done' : ''}`}
            onClick={handleCopy}
            title={copied ? t('已复制') : t('复制')}
            aria-label={t('复制')}
        >
            <Icon name={copied ? 'check' : 'copy'} size={14} />
        </button>
    );
}

/** 消息时间格式：11月18日 21:45（与 DSH 一致） */
export function formatMsgTime(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    const pad = v => String(v).padStart(2, '0');
    return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatTokenFull(n) {
    const value = Math.max(0, Number(n) || 0);
    return Math.round(value).toLocaleString('en-US');
}

export function formatTokenShort(n) {
    const value = Math.max(0, Number(n) || 0);
    if (value >= 1000000000) return `${(value / 1000000000).toFixed(1)}B`;
    if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
    if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
    return String(Math.round(value));
}

function usageMetrics(usage) {
    if (!usage || typeof usage !== 'object') return null;
    const input = Math.max(0, Number(usage.inputTokens) || 0);
    const output = Math.max(0, Number(usage.outputTokens) || 0);
    const cachedRaw = Math.max(0, Number(usage.cachedTokens) || 0);
    const cached = Math.min(cachedRaw, input);
    const total = input + output;
    if (total <= 0) return null;
    return {
        input,
        output,
        cached,
        uncached: Math.max(0, input - cached),
        total,
        hitRate: input > 0 ? (cached / input) * 100 : 0
    };
}

export function AnswerActions({ text, usage, provider, model, finishedAt, onFork, forkDisabled }) {
    const [vote, setVote] = useState(null);
    const [usageDown, setUsageDown] = useState(false);
    const [usageOpen, setUsageOpen] = useState(false);
    const usageWrapRef = useRef(null);
    const toggle = v => setVote(prev => (prev === v ? null : v));
    const metrics = usageMetrics(usage);
    const modelText = [provider, model].filter(Boolean).join('/') || '—';
    const timeText = formatMsgTime(finishedAt);
    // 靠近视口顶部时将用量浮层改为向下展开，避免被滚动容器裁切
    const placeUsage = () => {
        const el = usageWrapRef.current;
        if (!el) return;
        try {
            const rect = el.getBoundingClientRect();
            const scroller = typeof el.closest === 'function' ? el.closest('.sag-scroll') : null;
            const topBound = scroller ? scroller.getBoundingClientRect().top : 0;
            // 上方剩余空间不足以容纳 183px 浮层时向下展开，避免被滚动容器裁切
            setUsageDown(rect.top - topBound < 230);
        } catch (e) { /* ignore */ }
    };
    // 用量详情仅由点击按钮展开；点击外部或按 Esc 关闭
    useEffect(() => {
        if (!usageOpen) return undefined;
        const onPointerDown = e => {
            const el = usageWrapRef.current;
            if (el && !el.contains(e.target)) setUsageOpen(false);
        };
        const onKeyDown = e => {
            if (e.key === 'Escape') setUsageOpen(false);
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [usageOpen]);
    return (
        <div className="sag-answer-actions" data-testid="sag-answer-actions">
            <CopyButton text={text} />
            <button
                type="button"
                className={`sag-act-btn${vote === 'like' ? ' is-on' : ''}`}
                aria-pressed={vote === 'like'}
                title={vote === 'like' ? t('已点赞') : t('点赞')}
                aria-label={t('点赞')}
                onClick={e => { e.stopPropagation(); toggle('like'); }}
            >
                <Icon name="like" size={14} />
            </button>
            <button
                type="button"
                className={`sag-act-btn${vote === 'dislike' ? ' is-on' : ''}`}
                aria-pressed={vote === 'dislike'}
                title={vote === 'dislike' ? t('已点踩') : t('点踩')}
                aria-label={t('点踩')}
                onClick={e => { e.stopPropagation(); toggle('dislike'); }}
            >
                <Icon name="dislike" size={14} />
            </button>
            <button
                type="button"
                className="sag-act-btn"
                title={forkDisabled ? t('当前正在回复，稍后可分支') : t('在新会话中分支')}
                aria-label={t('在新会话中分支')}
                data-testid="sag-answer-fork"
                disabled={!!forkDisabled || typeof onFork !== 'function'}
                onClick={e => { e.stopPropagation(); if (typeof onFork === 'function') onFork(); }}
            >
                <Icon name="branch" size={14} />
            </button>
            {metrics ? (
                <span
                    className={`sag-usage-wrap${usageDown ? ' is-down' : ''}${usageOpen ? ' is-open' : ''}`}
                    ref={usageWrapRef}
                    onMouseEnter={placeUsage}
                    onFocus={placeUsage}
                >
                    <button
                        type="button"
                        className={`sag-usage-pill${usageOpen ? ' is-open' : ''}`}
                        data-testid="sag-usage-pill"
                        aria-label={t('本轮 Token 用量')}
                        aria-haspopup="true"
                        aria-expanded={usageOpen}
                        onClick={e => {
                            e.stopPropagation();
                            placeUsage();
                            setUsageOpen(prev => !prev);
                        }}
                    >
                        <Icon name="database" size={13} />
                        <span>{t('用量')} {formatTokenShort(metrics.total)} tok</span>
                    </button>
                    <span className="sag-usage-pop" role="tooltip" data-testid="sag-usage-pop">
                        <span className="sag-usage-pop-head">
                            <span className="sag-usage-pop-title"><Icon name="database" size={14} />{t('本轮用量')}</span>
                            <span className="sag-usage-pop-total">{formatTokenFull(metrics.total)} tok</span>
                        </span>
                        <span className="sag-usage-pop-sep" />
                        <span className="sag-msg-usage-row"><span>{t('提供方 / 模型')}</span><b>{modelText}</b></span>
                        <span className="sag-msg-usage-row"><span>{t('缓存命中')}</span><b>{metrics.hitRate.toFixed(1)}%</b></span>
                        <span className="sag-msg-usage-row"><span>{t('未缓存输入')}</span><b>{formatTokenFull(metrics.uncached)} tok</b></span>
                        <span className="sag-msg-usage-row"><span>{t('缓存读取')}</span><b>{formatTokenFull(metrics.cached)} tok</b></span>
                        <span className="sag-msg-usage-row"><span>{t('输出')}</span><b>{formatTokenFull(metrics.output)} tok</b></span>
                    </span>
                </span>
            ) : null}
            {timeText ? <span className="sag-msg-time" data-testid="sag-answer-time">{timeText}</span> : null}
        </div>
    );
}

// ---------- 大图灯箱 ----------
export function Lightbox({ src, caption, onClose }) {
    useEffect(() => {
        if (!src) return undefined;
        const onKey = e => {
            if (e.key === 'Escape' && typeof onClose === 'function') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [src, onClose]);
    if (!src) return null;
    return createPortal(
        <div
            className="sag-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={caption || t('图片预览')}
            onClick={() => { if (typeof onClose === 'function') onClose(); }}
        >
            <img src={src} alt={caption || ''} onClick={e => e.stopPropagation()} />
        </div>,
        document.body
    );
}

// ---------- 附件小工具 ----------
export function attTypeLabel(a) {
    const name = String(a && a.name ? a.name : '');
    const dot = name.lastIndexOf('.');
    if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1).toUpperCase();
    const mime = String(a && a.mime ? a.mime : '');
    if (mime) {
        const sub = mime.split('/').pop();
        if (sub) return sub.toUpperCase();
    }
    return t('文件');
}

/** 是否具备浏览器端可打开的本体（图片 dataUrl / 文本正文）；二进制仅元信息返回 false */
export function attHasBody(a) {
    if (!a) return false;
    if (a.preview) return true;
    return typeof a.text === 'string' && a.text.length > 0;
}

export function attBodyUrl(a) {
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

// ---------- 账户名 / 时段问候 ----------
function pickDisplayName(u) {
    if (!u || typeof u !== 'object') return '';
    const keys = ['nickname', 'nickName', 'displayName', 'name', 'username', 'userName'];
    for (let i = 0; i < keys.length; i += 1) {
        const v = u[keys[i]];
        if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
}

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
    } catch (e) { /* 宿主未注入账户信息：静默降级 */ }
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('skyeditor:account:user') : null;
        if (raw) {
            const parsed = JSON.parse(raw);
            const fromStore = pickDisplayName(parsed) || pickDisplayName(parsed && (parsed.user || parsed.account));
            if (fromStore) return fromStore;
        }
    } catch (e) { /* 快照不可解析：忽略 */ }
    return '';
}

export function greetingWord(date) {
    const d = date instanceof Date ? date : new Date();
    const h = d.getHours();
    if (h >= 5 && h < 11) return t('早上好');
    if (h >= 11 && h < 18) return t('中午好');
    return t('晚上好');
}

export const WELCOME_SUGGESTIONS = [
    '帮我看看这个项目里有哪些角色和造型',
    '帮我检查当前脚本有没有明显的逻辑问题',
    '给我解释一下舞台上的变量现在是什么状态',
    '帮我设计一个计分系统并直接搭好积木'
];