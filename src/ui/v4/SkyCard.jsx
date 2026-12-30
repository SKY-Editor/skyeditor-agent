/**
 * SKY Agent v4 — 对话内「功能卡片」（skycard）
 * ---------------------------------------------------------------------------
 * 渲染由 AI 以 ```skycard``` Markdown 代码块输出的 JSON 功能卡片：
 *   - 不限卡片数量、单个卡片的项目数量、选项数量与按钮数量；
 *   - 控件类型：button / options / select / toggle / input(text|number|color|slider)，未知类型回退为 button；
 *   - 每个项目绑定一个编辑器动作 id（editor.listActions 返回），点击后真正执行编辑器 API；
 *   - 设置类动作（动作目录带 settings.tab / settings.anchor，或卡片项显式给 openInSettings）
 *     自动附带「在设置中打开」按钮，调用编辑器 API 打开设置并滚动高亮到对应设置项。
 */
import React, { useState } from 'react';
import FeatureCard from './FeatureCard.jsx';

const CONTROLS = ['options', 'select', 'toggle', 'input', 'text', 'number', 'color', 'slider', 'button', 'direct-button'];

const normalizeParams = (item, param, value) => {
    const base = (item && item.params && typeof item.params === 'object' && !Array.isArray(item.params))
        ? { ...item.params }
        : {};
    if (param) base[param] = value;
    return base;
};

const resolveLocator = (item, meta) => {
    if (!item || item.openInSettings === false) return null;
    const explicit = item.openInSettings && typeof item.openInSettings === 'object' ? item.openInSettings : null;
    const base = meta && meta.settings && typeof meta.settings === 'object' ? meta.settings : null;
    const tab = (explicit && explicit.tab) || (base && base.tab) || '';
    const anchor = (explicit && explicit.anchor) || (base && base.anchor) || '';
    if (!tab && !anchor) return null;
    return {
        tab: tab || 'theme',
        anchor,
        label: (explicit && explicit.label) || '在设置中打开'
    };
};

const errorText = value => {
    if (!value) return '执行失败';
    if (typeof value === 'string') return value;
    if (value.error && value.error.message) return value.error.message;
    if (value.message) return value.message;
    return '执行失败';
};

function SkyCardActionRow({
    card,
    onInvoke,
    onOpenSettings,
    resolveAction
}) {
    const items = Array.isArray(card.items) ? card.items : [];
    const [valueMap, setValueMap] = useState({});
    const [draftMap, setDraftMap] = useState({});
    const [feedbackMap, setFeedbackMap] = useState({});
    const [busyKey, setBusyKey] = useState(null);

    const setFeedback = (key, feedback) => {
        setFeedbackMap(prev => ({ ...prev, [key]: feedback }));
    };

    const setBusy = key => setBusyKey(key);

    const runAction = async (key, item, param, nextValue, extraParams) => {
        const actionId = item && item.action;
        if (!actionId) {
            setFeedback(key, { kind: 'err', text: '该功能项没有绑定编辑器动作' });
            return;
        }
        if (typeof onInvoke !== 'function') {
            setFeedback(key, { kind: 'err', text: '当前环境不支持执行编辑器动作' });
            return;
        }
        setBusy(key);
        setFeedback(key, null);
        try {
            const params = extraParams || normalizeParams(item, param, nextValue);
            const result = await onInvoke(actionId, params);
            if (result && result.ok) {
                const data = (result.data && typeof result.data === 'object') ? result.data : {};
                const applied = data.value !== undefined ? data.value : nextValue;
                if (applied !== undefined) {
                    setValueMap(prev => ({ ...prev, [key]: applied }));
                    setDraftMap(prev => ({ ...prev, [key]: applied }));
                }
                setFeedback(key, { kind: 'ok', text: data.message || '已完成' });
            } else {
                setFeedback(key, { kind: 'err', text: errorText(result) });
            }
        } catch (error) {
            setFeedback(key, { kind: 'err', text: error && error.message ? error.message : String(error) });
        } finally {
            setBusy(null);
        }
    };

    const openLocator = async (key, locator) => {
        if (typeof onOpenSettings !== 'function') {
            setFeedback(key, { kind: 'err', text: '当前环境不支持打开设置' });
            return;
        }
        setBusy(`settings:${key}`);
        setFeedback(key, null);
        try {
            const result = await onOpenSettings({ tab: locator.tab, anchor: locator.anchor });
            if (result && result.ok) {
                const data = (result.data && typeof result.data === 'object') ? result.data : {};
                setFeedback(key, { kind: 'ok', text: data.message || '已打开设置并定位到对应设置项' });
            } else {
                setFeedback(key, { kind: 'err', text: errorText(result) });
            }
        } catch (error) {
            setFeedback(key, { kind: 'err', text: error && error.message ? error.message : String(error) });
        } finally {
            setBusy(null);
        }
    };

    if (items.length === 0) {
        return <div className="sag-skycard-empty">这张功能卡片没有可操作的项目</div>;
    }

    return (
        <div className="sag-skycard-items">
            {items.map((rawItem, index) => {
                const item = rawItem && typeof rawItem === 'object' ? rawItem : { label: String(rawItem) };
                const key = String(index);
                const meta = item.action && typeof resolveAction === 'function'
                    ? resolveAction(item.action)
                    : null;
                const control = CONTROLS.includes(item.type)
                    ? item.type
                    : (CONTROLS.includes(meta && meta.control) ? meta.control : 'button');
                const options = Array.isArray(item.options)
                    ? item.options
                    : (Array.isArray(meta && meta.options) ? meta.options : []);
                const param = item.param || (meta && meta.param) || 'value';
                const hasLocalValue = Object.prototype.hasOwnProperty.call(valueMap, key);
                const currentValue = hasLocalValue
                    ? valueMap[key]
                    : (item.value !== undefined ? item.value : (meta ? meta.value : undefined));
                const draftValue = Object.prototype.hasOwnProperty.call(draftMap, key)
                    ? draftMap[key]
                    : (currentValue === undefined || currentValue === null ? '' : currentValue);
                const title = item.label || (meta && meta.title) || item.action || `功能 ${index + 1}`;
                const description = item.description || (!item.label && meta && meta.description) || '';
                const locator = resolveLocator(item, meta);
                const busy = busyKey === key || busyKey === `settings:${key}`;
                const anyBusy = busyKey !== null;
                const feedback = feedbackMap[key];
                const variant = item.variant === 'primary' || item.variant === 'danger' ? item.variant : 'secondary';

                const settingsButton = locator ? (
                    <button
                        type="button"
                        className="sag-skycard-settings-btn"
                        disabled={anyBusy}
                        onClick={() => openLocator(key, locator)}
                        data-testid={`sag-skycard-open-settings-${index}`}
                    >
                        {locator.label}
                    </button>
                ) : null;

                const feedbackNode = feedback ? (
                    <div
                        className={`sag-skycard-feedback${feedback.kind === 'err' ? ' is-error' : ' is-ok'}`}
                        role={feedback.kind === 'err' ? 'alert' : 'status'}
                        data-testid={`sag-skycard-feedback-${index}`}
                    >
                        {feedback.text}
                    </div>
                ) : null;

                /* ── R21：直接按钮呈现统一走前端真实控件桥（旧卡片中的 direct item 也自动升级）── */
                const directFeatureId = item.action || (control === 'direct-button' ? item.actionId : '') || '';
                const isDirect = !!directFeatureId && (
                    control === 'direct-button' ||
                    item.action === 'editor.openSettings' ||
                    !!(meta && meta.presentation && meta.presentation.mode === 'direct')
                );
                if (isDirect) {
                    return (
                        <div className="sag-skycard-item sag-skycard-item--direct" key={key}>
                            <FeatureCard
                                bare
                                features={[directFeatureId]}
                                resolveAction={resolveAction}
                                onOpenSettings={onOpenSettings}
                                onInvoke={onInvoke}
                            />
                        </div>
                    );
                }

                /* ── 普通按钮 ───────────────────────────────────────── */
                if (control === 'button') {
                    return (
                        <div className="sag-skycard-item sag-skycard-item--button" key={key}>
                            <div className="sag-skycard-btn-row">
                                <button
                                    type="button"
                                    className={`sag-skycard-action-btn is-${variant}`}
                                    disabled={anyBusy}
                                    onClick={() => runAction(key, item, null, undefined, normalizeParams(item, null, undefined))}
                                    data-testid={`sag-skycard-action-${index}`}
                                >
                                    {title}
                                </button>
                                {settingsButton}
                            </div>
                            {description ? <div className="sag-skycard-desc">{description}</div> : null}
                            {feedbackNode}
                        </div>
                    );
                }

                /* ── 选项按钮组（options） ──────────────────────────── */
                if (control === 'options') {
                    return (
                        <div className="sag-skycard-item" key={key}>
                            <div className="sag-skycard-item-head">
                                <div className="sag-skycard-item-titles">
                                    <div className="sag-skycard-label">{title}</div>
                                    {description ? <div className="sag-skycard-desc">{description}</div> : null}
                                </div>
                                {settingsButton}
                            </div>
                            <div className="sag-skycard-options" role="group" aria-label={title}>
                                {options.map((option, optIndex) => {
                                    const optionValue = option && typeof option === 'object' ? option.value : option;
                                    const optionLabel = option && typeof option === 'object'
                                        ? (option.label !== undefined ? option.label : String(option.value))
                                        : String(option);
                                    const selected = currentValue !== undefined && String(currentValue) === String(optionValue);
                                    return (
                                        <button
                                            key={`${key}-${optIndex}`}
                                            type="button"
                                            className={`sag-skycard-option${selected ? ' is-selected' : ''}`}
                                            aria-pressed={selected}
                                            disabled={anyBusy}
                                            title={option && option.description ? option.description : undefined}
                                            onClick={() => runAction(key, item, param, optionValue)}
                                            data-testid={`sag-skycard-option-${index}-${optIndex}`}
                                        >
                                            {optionLabel}
                                        </button>
                                    );
                                })}
                                {options.length === 0 ? (
                                    <span className="sag-skycard-empty-inline">没有可用选项</span>
                                ) : null}
                            </div>
                            {feedbackNode}
                        </div>
                    );
                }

                /* ── 下拉选择（select） ─────────────────────────────── */
                if (control === 'select') {
                    return (
                        <div className="sag-skycard-item" key={key}>
                            <div className="sag-skycard-item-head">
                                <div className="sag-skycard-item-titles">
                                    <div className="sag-skycard-label">{title}</div>
                                    {description ? <div className="sag-skycard-desc">{description}</div> : null}
                                </div>
                                {settingsButton}
                            </div>
                            <select
                                className="sag-skycard-select"
                                value={currentValue === undefined || currentValue === null ? '' : String(currentValue)}
                                disabled={anyBusy}
                                onChange={event => {
                                    const picked = event.target.value;
                                    const matched = options.find(option => String(option && option.value !== undefined ? option.value : option) === String(picked));
                                    const nextValue = matched && typeof matched === 'object' && matched.value !== undefined ? matched.value : picked;
                                    runAction(key, item, param, nextValue);
                                }}
                                data-testid={`sag-skycard-select-${index}`}
                            >
                                {currentValue === undefined || currentValue === null ? (
                                    <option value="">请选择</option>
                                ) : null}
                                {options.map((option, optIndex) => {
                                    const optionValue = option && typeof option === 'object' ? option.value : option;
                                    const optionLabel = option && typeof option === 'object' ? option.label : String(option);
                                    return (
                                        <option key={`${key}-${optIndex}`} value={String(optionValue)}>{optionLabel}</option>
                                    );
                                })}
                            </select>
                            {feedbackNode}
                        </div>
                    );
                }

                /* ── 开关（toggle） ─────────────────────────────────── */
                if (control === 'toggle') {
                    const checked = currentValue === true || currentValue === 1 ||
                        currentValue === 'true' || currentValue === '1';
                    return (
                        <div className="sag-skycard-item" key={key}>
                            <div className="sag-skycard-item-head">
                                <div className="sag-skycard-item-titles">
                                    <div className="sag-skycard-label">{title}</div>
                                    {description ? <div className="sag-skycard-desc">{description}</div> : null}
                                </div>
                                <div className="sag-skycard-item-actions">
                                    {settingsButton}
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={checked}
                                        aria-label={title}
                                        className={`sag-skycard-switch${checked ? ' is-on' : ''}`}
                                        disabled={anyBusy}
                                        onClick={() => runAction(key, item, param, !checked)}
                                        data-testid={`sag-skycard-toggle-${index}`}
                                    >
                                        <span className="sag-skycard-switch-thumb" />
                                        <span className="sag-skycard-switch-text">{checked ? '已开启' : '已关闭'}</span>
                                    </button>
                                </div>
                            </div>
                            {feedbackNode}
                        </div>
                    );
                }

                /* ── 输入类（text / number / color / slider） ───────── */
                const inputType = control === 'number' || control === 'slider'
                    ? 'number'
                    : (control === 'color' ? 'color' : 'text');
                return (
                    <div className="sag-skycard-item" key={key}>
                        <div className="sag-skycard-item-head">
                            <div className="sag-skycard-item-titles">
                                <div className="sag-skycard-label">{title}</div>
                                {description ? <div className="sag-skycard-desc">{description}</div> : null}
                            </div>
                            {settingsButton}
                        </div>
                        <div className="sag-skycard-input-row">
                            <input
                                className="sag-skycard-input"
                                type={inputType}
                                value={draftValue}
                                min={item.min}
                                max={item.max}
                                step={item.step}
                                placeholder={item.placeholder || ''}
                                disabled={anyBusy}
                                onChange={event => {
                                    const nextDraft = event.target.value;
                                    setDraftMap(prev => ({ ...prev, [key]: nextDraft }));
                                }}
                                data-testid={`sag-skycard-input-${index}`}
                            />
                            <button
                                type="button"
                                className="sag-skycard-action-btn is-primary"
                                disabled={anyBusy}
                                onClick={() => {
                                    const toSend = inputType === 'number'
                                        ? (draftValue === '' ? NaN : Number(draftValue))
                                        : draftValue;
                                    if (inputType === 'number' && !Number.isFinite(toSend)) {
                                        setFeedback(key, { kind: 'err', text: '请输入有效数字' });
                                        return;
                                    }
                                    runAction(key, item, param, toSend);
                                }}
                                data-testid={`sag-skycard-apply-${index}`}
                            >
                                {item.submitLabel || '应用'}
                            </button>
                        </div>
                        {feedbackNode}
                    </div>
                );
            })}
        </div>
    );
}

export default function SkyCard({
    card,
    error,
    raw,
    onInvoke,
    onOpenSettings,
    resolveAction
}) {
    if (error || !card) {
        return (
            <div className="sag-skycard sag-skycard--error" data-testid="sag-skycard-error" role="alert">
                <div className="sag-skycard-title">功能卡片解析失败</div>
                <div className="sag-skycard-error-text">{error || '卡片数据无效'}</div>
                {raw ? (
                    <details className="sag-skycard-raw">
                        <summary>查看原始内容</summary>
                        <pre>{raw}</pre>
                    </details>
                ) : null}
            </div>
        );
    }
    if (card.kind === 'feature') {
        return (
            <FeatureCard
                cardId={card.cardId || 'feature-card'}
                features={card.features || []}
                resolveAction={resolveAction}
                onOpenSettings={onOpenSettings}
                onInvoke={onInvoke}
            />
        );
    }
    const hasHeader = Boolean(card.title || card.description);
    return (
        <div className="sag-skycard" data-testid="sag-skycard">
            {hasHeader ? (
                <div className="sag-skycard-head">
                    {card.title ? <div className="sag-skycard-title">{card.title}</div> : null}
                    {card.description ? <div className="sag-skycard-subtitle">{card.description}</div> : null}
                </div>
            ) : null}
            <SkyCardActionRow
                card={card}
                onInvoke={onInvoke}
                onOpenSettings={onOpenSettings}
                resolveAction={resolveAction}
            />
        </div>
    );
}