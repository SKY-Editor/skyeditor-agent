/**
 * 直接按钮呈现（R18）
 * ---------------------------------------------------------------------------
 * 「直接按钮呈现」：编辑器里本来就存在的功能入口（例如顶部菜单栏真实「设置」齿轮按钮），
 * 卡片不重新设计外观，而是按 editor.listActions 快照里的 presentation 元数据，
 * 把真实按钮的图标 / 颜色 / 样式 / 功能原样呈现在卡片里。
 *
 * 样式由前端定义（这里负责），Agent 只通过 actionId 引用真实功能，不传 HTML/CSS。
 */

import React from 'react';

const resolveRuntimeAction = actionId => {
    if (!actionId || typeof window === 'undefined') return null;
    try {
        const kernel = window.__SKY_AGENT_V3__ && window.__SKY_AGENT_V3__.kernel;
        const editor = kernel && kernel.host && kernel.host.editor;
        if (!editor || typeof editor.getAction !== 'function') return null;
        const meta = editor.getAction(actionId);
        return meta && typeof meta.then !== 'function' ? meta : null;
    } catch (error) {
        return null;
    }
};

/** 与编辑器菜单栏 icon--settings.svg 同一齿轮轮廓，使用 currentColor 跟随真实顶栏文字色 */
const SettingsGearIcon = ({size = 20}) => (
    <svg
        className="sag-direct-gear"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
    >
        <path
            fill="currentColor"
            d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.07-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.61-.22l-2.39.96a7.03 7.03 0 0 0-1.62-.94l-.36-2.54a.49.49 0 0 0-.49-.42h-3.84a.49.49 0 0 0-.49.42l-.36 2.54c-.58.24-1.12.55-1.62.94l-2.39-.96a.5.5 0 0 0-.61.22L2.68 8.96a.5.5 0 0 0 .12.64l2.03 1.58c-.05.31-.07.63-.07.94s.02.63.07.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.14.24.42.34.68.22l2.39-.96c.5.39 1.04.7 1.62.94l.36 2.54c.04.24.25.42.49.42h3.84c.24 0 .45-.18.49-.42l.36-2.54c.58-.24 1.12-.55 1.62-.94l2.39.96c.26.12.54.02.68-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"
        />
    </svg>
);

export default function DirectActionButton({
    actionId = '',
    label = '',
    meta: metaProp = null,
    description = '',
    disabled = false,
    busy = false,
    onClick
}) {
    const meta = metaProp || resolveRuntimeAction(actionId);
    const presentation = (meta && meta.presentation && typeof meta.presentation === 'object')
        ? meta.presentation
        : {};
    const appearance = presentation.appearance ||
        (actionId === 'editor.openSettings' ? 'menubar-settings' : 'generic');
    const text = label ||
        presentation.label ||
        (meta && meta.title) ||
        (actionId === 'editor.openSettings' ? '设置' : actionId || '执行');
    const title = description || (meta && meta.description) || text;
    const isDisabled = !!disabled || !!busy;

    if (appearance === 'menubar-settings') {
        return (
            <span
                className="sag-direct-menubar-slice"
                data-testid="sag-direct-menubar-slice"
                data-appearance="menubar-settings"
            >
                <button
                    type="button"
                    className={`sag-direct-menubar-btn${busy ? ' is-busy' : ''}`}
                    data-testid="sag-direct-settings"
                    title={title}
                    aria-label={text}
                    disabled={isDisabled}
                    onClick={onClick}
                >
                    <SettingsGearIcon size={20} />
                    <span className="sag-direct-menubar-label">{text}</span>
                </button>
            </span>
        );
    }

    return (
        <button
            type="button"
            className={`sag-direct-btn sag-direct-btn--generic${busy ? ' is-busy' : ''}`}
            data-testid="sag-direct-button"
            data-action-id={actionId}
            title={title}
            disabled={isDisabled}
            onClick={onClick}
        >
            <span className="sag-direct-btn-dot" aria-hidden="true" />
            <span>{busy ? `${text}…` : text}</span>
        </button>
    );
}