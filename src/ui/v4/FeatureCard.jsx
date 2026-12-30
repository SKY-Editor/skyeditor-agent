/**
 * 功能卡片（R21）
 * ---------------------------------------------------------------------------
 * 注册表驱动的卡片渲染器：AI 只输出 { cardId, features: [featureId...] }，
 * 这里根据编辑器返回的 action 元数据决定每个功能的呈现方式：
 *
 *   1. 直接按钮呈现（presentation.mode === 'direct'）：
 *      不在前端仿造按钮，而是提供一个空 DOM 宿主，由 scratch-gui 的
 *      SkyAgentControlBridge 通过 React Portal 把设置窗口 / 菜单栏里的
 *      「同一个真实控件」挂载进来，样式、图标、状态、交互与设置窗口完全一致。
 *      并在控件右下角附带前端生成的小入口：「在 设置 中打开 / 在 菜单栏 中打开」。
 *   2. 间接按钮呈现（没有对应原按钮，例如跳转到新建项目）：
 *      由前端绘制统一样式的动作按钮，点击调用 onInvoke(featureId)。
 *   3. 未注册 / 未支持的功能：明确显示错误卡，不伪造按钮。
 *
 * 卡片布局、标题、间距、颜色、按钮样式全部由前端决定；AI 多传的 title、
 * description、label、options、style 等字段不会被读取。
 */

import React, {useEffect, useRef, useState} from 'react';

/** 当前编辑器已接入真实控件 Portal 的功能 id（与 scratch-gui 总线保持一致） */
const SUPPORTED_DIRECT_CONTROLS = [
    'settings.theme.accent',
    'settings.theme.guiMode',
    'settings.theme.preset',
    'settings.theme.blocks',
    'settings.theme.menuBar',
    'settings.theme.windowTabBar',
    'settings.layout.menuBarPosition',
    'settings.layout.tabLayout',
    'settings.layout.spritePaneStyle',
    'settings.layout.costumePaneStyle',
    'settings.layout.contextMenuStyle',
    'settings.advancedFeatures.audioEditorStyle',
    'settings.advancedFeatures.paintEngine',
    'settings.language.locale',
    'editor.openSettings'
];

let slotSeq = 0;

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

const errorText = result => {
    if (!result) return '执行失败：没有返回结果';
    if (typeof result === 'string') return result;
    if (result.error && result.error.message) return result.error.message;
    if (result.message) return result.message;
    return '执行失败';
};

/** 空 DOM 宿主：让编辑器真实控件 Portal 进来 */
function EmbeddedEditorControlHost({controlId}) {
    const hostRef = useRef(null);
    const slotIdRef = useRef(null);
    if (!slotIdRef.current) {
        slotSeq += 1;
        slotIdRef.current = `sag-embed-slot-${Date.now().toString(36)}-${slotSeq}`;
    }
    const [state, setState] = useState({status: 'pending', message: ''});

    useEffect(() => {
        const host = hostRef.current;
        const api = typeof window !== 'undefined' ? window.__SKY_EDITOR_CONTROLS__ : null;
        if (!host || !api || typeof api.mount !== 'function') {
            setState({
                status: 'unavailable',
                message: '编辑器真实控件桥尚未加载，无法显示此控件（请刷新编辑器后重试）'
            });
            return undefined;
        }
        let unmount = null;
        try {
            unmount = api.mount({
                slotId: slotIdRef.current,
                controlId,
                host
            });
            setState({status: 'mounted', message: ''});
        } catch (error) {
            setState({
                status: 'error',
                message: `真实控件挂载失败：${error && error.message ? error.message : String(error)}`
            });
            return undefined;
        }
        return () => {
            try {
                if (typeof unmount === 'function') {
                    unmount();
                } else if (typeof api.unmount === 'function') {
                    api.unmount(slotIdRef.current, host);
                }
            } catch (error) {
                // 卸载阶段忽略宿主已经销毁的情况
            }
        };
    }, [controlId]);

    return (
        <div className="sag-feature-control-host">
            <div
                ref={hostRef}
                className="sag-feature-control-slot"
                data-sky-agent-slot={slotIdRef.current}
                data-sky-agent-control-id={controlId}
            />
            {state.status === 'unavailable' || state.status === 'error' ? (
                <div
                    className="sag-feature-error"
                    role="alert"
                    data-testid="sag-feature-error"
                >
                    {state.message}
                </div>
            ) : null}
        </div>
    );
}

function DirectFeatureItem({featureId, meta, onOpenSettings}) {
    const presentation = meta.presentation || {};
    const controlId = presentation.controlId || featureId;
    const location = presentation.location && typeof presentation.location === 'object'
        ? presentation.location
        : null;
    const locationKind = location && location.kind === 'menubar' ? 'menubar' : 'settings';
    const locationLabel = (location && location.label) ||
        (locationKind === 'menubar' ? '菜单栏' : '设置');
    const [locateError, setLocateError] = useState('');

    const supported = SUPPORTED_DIRECT_CONTROLS.includes(controlId);

    const handleOpenIn = () => {
        setLocateError('');
        if (locationKind === 'menubar') {
            try {
                const targetControlId = (location && location.controlId) || controlId;
                document.dispatchEvent(new CustomEvent('sky-locate-control', {
                    detail: {controlId: targetControlId}
                }));
            } catch (error) {
                setLocateError(`定位失败：${error && error.message ? error.message : String(error)}`);
            }
            return;
        }
        if (typeof onOpenSettings !== 'function') {
            setLocateError('当前环境不支持打开设置');
            return;
        }
        Promise.resolve(onOpenSettings({
            tab: (location && location.tab) || 'theme',
            anchor: (location && location.anchor) || ''
        })).then(result => {
            if (result && result.ok === false) setLocateError(errorText(result));
        }).catch(error => {
            setLocateError(`打开设置失败：${error && error.message ? error.message : String(error)}`);
        });
    };

    if (!supported) {
        return (
            <div
                className="sag-feature-item sag-feature-item--error"
                data-testid="sag-feature-item"
                data-feature-id={featureId}
                data-presentation="direct"
            >
                <div className="sag-feature-unsupported" data-testid="sag-feature-unsupported" role="alert">
                    <div className="sag-feature-unsupported-title">
                        功能「{featureId}」已声明为真实控件，但编辑器尚未接入
                    </div>
                    <button
                        type="button"
                        className="sag-feature-openin"
                        data-testid="sag-feature-open-in"
                        onClick={handleOpenIn}
                    >
                        在 {locationLabel} 中打开
                    </button>
                    {locateError ? <div className="sag-feature-error">{locateError}</div> : null}
                </div>
            </div>
        );
    }

    return (
        <div
            className="sag-feature-item sag-feature-item--direct"
            data-testid="sag-feature-item"
            data-feature-id={featureId}
            data-presentation="direct"
        >
            <div className="sag-feature-control-wrap">
                <EmbeddedEditorControlHost controlId={controlId} />
                <div className="sag-feature-openin-row">
                    <button
                        type="button"
                        className="sag-feature-openin"
                        data-testid="sag-feature-open-in"
                        data-location-kind={locationKind}
                        title={`在编辑器原位置（${locationLabel}）中打开并定位`}
                        onClick={handleOpenIn}
                    >
                        在 {locationLabel} 中打开
                    </button>
                </div>
                {locateError ? (
                    <div className="sag-feature-error" role="alert">{locateError}</div>
                ) : null}
            </div>
        </div>
    );
}

function IndirectFeatureItem({featureId, meta, onInvoke}) {
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState(null);
    const title = (meta && meta.title) || featureId;
    const description = (meta && meta.description) || '';

    const handleClick = async () => {
        if (busy) return;
        if (typeof onInvoke !== 'function') {
            setFeedback({kind: 'err', text: '当前环境不支持执行编辑器动作'});
            return;
        }
        setBusy(true);
        setFeedback(null);
        try {
            const result = await onInvoke(featureId, {});
            if (result && result.ok) {
                const data = (result.data && typeof result.data === 'object') ? result.data : {};
                setFeedback({kind: 'ok', text: data.message || '已完成'});
            } else {
                setFeedback({kind: 'err', text: errorText(result)});
            }
        } catch (error) {
            setFeedback({
                kind: 'err',
                text: error && error.message ? error.message : String(error)
            });
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            className="sag-feature-item sag-feature-item--indirect"
            data-testid="sag-feature-item"
            data-feature-id={featureId}
            data-presentation="indirect"
        >
            <div className="sag-feature-indirect-row">
                <div className="sag-feature-indirect-text">
                    <div className="sag-feature-indirect-title">{title}</div>
                    {description ? <div className="sag-feature-indirect-desc">{description}</div> : null}
                </div>
                <button
                    type="button"
                    className="sag-feature-indirect-btn"
                    data-testid="sag-feature-indirect"
                    disabled={busy}
                    onClick={handleClick}
                >
                    {busy ? '执行中…' : ((meta && meta.actionLabel) || '执行')}
                </button>
            </div>
            {feedback ? (
                <div
                    className={`sag-feature-feedback${feedback.kind === 'err' ? ' is-error' : ' is-ok'}`}
                    role={feedback.kind === 'err' ? 'alert' : 'status'}
                >
                    {feedback.text}
                </div>
            ) : null}
        </div>
    );
}

/** 前端卡片模板注册表：cardId → 前端模板组件 */
const CARD_TEMPLATES = {
    'feature-card': {
        title: '快捷功能',
        render: ({cardId, features, resolveAction, onOpenSettings, onInvoke, bare}) => (
            <FeatureCardBody
                cardId={cardId}
                features={features}
                resolveAction={resolveAction}
                onOpenSettings={onOpenSettings}
                onInvoke={onInvoke}
                bare={bare}
            />
        )
    }
};

function FeatureCardBody({cardId, features, resolveAction, onOpenSettings, onInvoke, bare}) {
    const list = Array.isArray(features) ? features : [];
    const resolve = featureId => {
        if (typeof resolveAction === 'function') {
            try {
                const meta = resolveAction(featureId);
                if (meta) return meta;
            } catch (error) {
                // 回退到运行时编辑器 API
            }
        }
        return resolveRuntimeAction(featureId);
    };

    const items = list.map((featureId, index) => {
        const meta = resolve(featureId);
        if (!meta || typeof meta !== 'object') {
            return (
                <div
                    key={`${featureId}-${index}`}
                    className="sag-feature-item sag-feature-item--missing"
                    data-testid="sag-feature-missing"
                    data-feature-id={featureId}
                >
                    <div className="sag-feature-missing-title">未注册的功能：{featureId}</div>
                    <div className="sag-feature-missing-hint">
                        前端没有找到这个功能 ID，请让 Agent 先调用 editor.listActions 查询真实功能目录。
                    </div>
                </div>
            );
        }
        const presentation = meta.presentation && typeof meta.presentation === 'object'
            ? meta.presentation
            : null;
        if (presentation && presentation.mode === 'direct') {
            return (
                <DirectFeatureItem
                    key={`${featureId}-${index}`}
                    featureId={featureId}
                    meta={meta}
                    onOpenSettings={onOpenSettings}
                />
            );
        }
        return (
            <IndirectFeatureItem
                key={`${featureId}-${index}`}
                featureId={featureId}
                meta={meta}
                onInvoke={onInvoke}
            />
        );
    });

    const body = (
        <div className="sag-feature-items">
            {items.length > 0 ? items : (
                <div className="sag-feature-missing-title">这张功能卡片没有指定任何功能</div>
            )}
        </div>
    );

    if (bare) return body;

    const template = CARD_TEMPLATES[cardId];
    if (!template) {
        return (
            <div
                className="sag-feature-card sag-feature-card--error"
                data-testid="sag-feature-card"
                data-card-id={cardId}
            >
                <div className="sag-feature-missing-title">未知的卡片模板：{cardId}</div>
                <div className="sag-feature-missing-hint">
                    卡片模板由编辑器前端注册表提供，AI 只能使用已注册的 cardId。
                </div>
            </div>
        );
    }

    return (
        <div
            className="sag-feature-card"
            data-testid="sag-feature-card"
            data-card-id={cardId}
        >
            <div className="sag-feature-card-head">
                <span className="sag-feature-card-title">{template.title}</span>
                <span className="sag-feature-card-count">{list.length} 项</span>
            </div>
            {body}
        </div>
    );
}

export default function FeatureCard({
    cardId = 'feature-card',
    features = [],
    bare = false,
    resolveAction,
    onOpenSettings,
    onInvoke
}) {
    const template = CARD_TEMPLATES[cardId];
    if (!bare && !template) {
        return (
            <div
                className="sag-feature-card sag-feature-card--error"
                data-testid="sag-feature-card"
                data-card-id={cardId}
            >
                <div className="sag-feature-missing-title">未知的卡片模板：{cardId}</div>
                <div className="sag-feature-missing-hint">
                    卡片模板由编辑器前端注册表提供，AI 只能使用已注册的 cardId。
                </div>
            </div>
        );
    }
    return (
        <FeatureCardBody
            cardId={cardId}
            features={features}
            resolveAction={resolveAction}
            onOpenSettings={onOpenSettings}
            onInvoke={onInvoke}
            bare={bare}
        />
    );
}

export {SUPPORTED_DIRECT_CONTROLS};