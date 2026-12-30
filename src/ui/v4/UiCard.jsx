/**
 * SKY Agent v4 UI — 生成式 UI 渲染器（沿用 v3 12 类白名单声明式组件）
 * ---------------------------------------------------------------------------
 * 只渲染 normalizeUIComponent 收敛过的声明式组件：
 *   - 12 类白名单 type 各有专属渲染分支
 *   - 所有文本都作为 React 文本节点输出，不使用 dangerouslySetInnerHTML
 *   - 图片/音频 src 仅允许 data:image、data:audio、blob:、http(s):
 *   - 事件不直接调后端：统一交给父组件的 onAction(actionId, values) → dispatchUIEvent
 *
 * 确认流程：
 *   - action.confirm === true → 卡片内先出现“确认执行？”，用户点确认才派发
 *   - 能力端返回 E_CONFIRM_REQUIRED（如 Registry 兜底）→ 由父组件在 result 中带回，
 *     卡片显示“确认执行 / 取消”条，调用 onConfirmPending / onCancelPending
 */
import React, {useMemo, useState} from 'react';
import FeatureCard from './FeatureCard.jsx';

const TYPE_LABELS = {
    'settings-panel': '设置面板',
    'action-button': '操作按钮',
    'form': '表单',
    'select': '选择',
    'file-picker': '文件选择',
    'asset-preview': '资源预览',
    'git-panel': 'Git',
    'collab-panel': '协作',
    'progress': '进度',
    'table': '表格',
    'chart': '图表',
    'confirm': '确认',
    'project-card': '项目卡片',
    'direct-button': '快捷按钮',
    'feature-card': '快捷功能'
};

const PROJECT_TYPE_MARKS = {
    '2d': '2D',
    '3d': '3D',
    'sky3d': 'SKY'
};

const IMAGE_FORMATS = ['svg', 'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'];
const AUDIO_FORMATS = ['wav', 'mp3', 'ogg', 'm4a'];

const formatBytes = size => {
    if (typeof size !== 'number' || !Number.isFinite(size)) return '';
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / 1024 / 1024).toFixed(1)} MB`;
};

const isSafeSrc = src => (
    typeof src === 'string' &&
    /^(data:(image|audio)\/|blob:|https?:\/\/)/i.test(src)
);

const initialFormValues = component => {
    const values = {};
    const props = component.props || {};
    const fields = Array.isArray(props.fields) ? props.fields : [];
    const preset = props.values || {};
    fields.forEach(field => {
        if (preset[field.key] !== undefined) values[field.key] = preset[field.key];
        else if (field.value !== undefined) values[field.key] = field.value;
        else if (field.type === 'checkbox') values[field.key] = false;
        else if (field.type === 'number') values[field.key] = '';
        else values[field.key] = '';
    });
    Object.keys(preset).forEach(key => {
        if (values[key] === undefined) values[key] = preset[key];
    });
    return values;
};

const normalizeRow = (row, columns) => {
    if (Array.isArray(row)) return columns.map((column, index) => row[index] === undefined ? '' : row[index]);
    return columns.map(column => {
        const value = row && row[column.key] !== undefined ? row[column.key] : '';
        return value === null || value === undefined ? '' : String(value);
    });
};

const renderField = (field, value, onChange) => {
    const common = {
        className: 'sag-ui-input',
        value: value === undefined || value === null ? '' : value,
        disabled: field.disabled === true
    };
    if (field.type === 'select') {
        const options = Array.isArray(field.options) ? field.options : [];
        return (
            <select {...common} onChange={event => onChange(event.target.value)}>
                <option value="">{field.placeholder || '请选择…'}</option>
                {options.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                ))}
            </select>
        );
    }
    if (field.type === 'textarea') {
        return (
            <textarea
                {...common}
                rows={3}
                placeholder={field.placeholder || ''}
                onChange={event => onChange(event.target.value)}
            />
        );
    }
    if (field.type === 'checkbox') {
        return (
            <label className="sag-ui-check">
                <input type="checkbox" checked={!!value} onChange={event => onChange(event.target.checked)} />
                <span>{field.placeholder || '启用'}</span>
            </label>
        );
    }
    const inputType = field.type === 'number' ? 'number' : (field.type === 'password' ? 'password' : 'text');
    return (
        <input
            {...common}
            type={inputType}
            placeholder={field.placeholder || ''}
            onChange={event => {
                if (field.type === 'number') {
                    const raw = event.target.value;
                    onChange(raw === '' ? '' : Number(raw));
                } else {
                    onChange(event.target.value);
                }
            }}
        />
    );
};

export default function UIComponentCard({
    component,
    onAction,
    onPrompt,
    busyActionId = null,
    result = null,
    resolveEditorAction = null,
    onOpenSettings = null,
    onInvoke = null,
    onConfirmPending,
    onCancelPending
}) {
    const props = component.props || {};
    const actions = useMemo(
        () => (Array.isArray(component.actions) ? component.actions : []),
        [component.actions]
    );
    const [values, setValues] = useState(() => initialFormValues(component));
    const [selected, setSelected] = useState('');
    const [pending, setPending] = useState(null);
    const type = component.type;
    const usesForm = type === 'form' || type === 'settings-panel';
    const usesSelect = type === 'select';
    const usesFilePicker = type === 'file-picker';
    const needsSelection = usesSelect || usesFilePicker;

    const selectionEmpty = needsSelection && !selected;
    const busy = Boolean(busyActionId);

    const payloadFor = action => {
        if (usesForm) return values;
        if (usesSelect) return {value: selected};
        if (usesFilePicker) return {path: selected};
        return {};
    };

    const fire = (action) => {
        if (busy) return;
        if (needsSelection && !selected) return;
        if (action.confirm && !(pending && pending.actionId === action.id)) {
            setPending({actionId: action.id, label: action.label, values: payloadFor(action)});
            return;
        }
        setPending(null);
        if (typeof onAction === 'function') onAction(action.id, payloadFor(action));
    };

    const confirmPending = () => {
        if (!pending) return;
        const action = actions.find(item => item.id === pending.actionId);
        const snapshot = pending;
        setPending(null);
        if (action && typeof onAction === 'function') onAction(action.id, snapshot.values);
    };

    const renderActions = () => {
        if (actions.length === 0) return null;
        return (
            <div className="sag-ui-actions">
                {actions.map(action => {
                    const variant = action.variant || 'secondary';
                    const isBusy = busyActionId === action.id;
                    const disabled = busy || (needsSelection && selectionEmpty) || (usesSelect && selectionEmpty);
                    return (
                        <button
                            key={action.id}
                            type="button"
                            className={`sag-ui-btn is-${variant}`}
                            data-testid={`sag-ui-action-${action.id}`}
                            onClick={() => fire(action)}
                            disabled={disabled}
                        >
                            {isBusy ? `${action.label}…` : action.label}
                        </button>
                    );
                })}
            </div>
        );
    };

    const renderBody = () => {
        // R18：间接按钮呈现 —— 项目卡片（前端专门绘制 UI，Agent 只给数据与能力动作）
        if (type === 'project-card') {
            const projectType = props.projectType || '2d';
            const mark = PROJECT_TYPE_MARKS[projectType] || '2D';
            return (
                <div className="sag-project-card" data-testid="sag-project-card">
                    <div className="sag-project-card-main">
                        <span className={`sag-project-mark is-${projectType}`} aria-hidden="true">{mark}</span>
                        <div className="sag-project-info">
                            <div className="sag-project-name" data-testid="sag-project-name">
                                {props.projectName || '未命名项目'}
                            </div>
                            <div className="sag-project-meta">
                                <span className="sag-project-type" data-testid="sag-project-type">
                                    {props.typeLabel || 'Scratch 2D 项目'}
                                </span>
                                {props.description ? (
                                    <span className="sag-project-desc">{props.description}</span>
                                ) : null}
                            </div>
                        </div>
                    </div>
                </div>
            );
        }

        // R21：直接按钮呈现统一走前端真实控件桥（旧 direct-button 也使用真实控件 / 前端间接按钮）
        if (type === 'direct-button') {
            const directAction = actions[0] || null;
            const actionId = props.actionId ||
                (directAction && directAction.input && directAction.input.actionId) || '';
            return (
                <div className="sag-direct-card-body" data-testid="sag-direct-card-body">
                    <FeatureCard
                        bare
                        features={[actionId]}
                        resolveAction={resolveEditorAction}
                        onOpenSettings={onOpenSettings}
                        onInvoke={onInvoke || ((fieldId, params) => {
                            if (directAction && typeof onAction === 'function') {
                                onAction(directAction.id, params);
                            }
                        })}
                    />
                </div>
            );
        }

        if (usesForm) {
            const fields = Array.isArray(props.fields) ? props.fields : [];
            if (fields.length === 0) return <div className="sag-ui-note">没有可填写的字段</div>;
            return (
                <div className="sag-ui-form">
                    {props.description ? <div className="sag-ui-desc">{props.description}</div> : null}
                    {fields.map(field => (
                        <div key={field.key} className="sag-ui-field">
                            <label className="sag-ui-label">
                                {field.label}{field.required ? <em>*</em> : null}
                            </label>
                            {renderField(field, values[field.key], next => (
                                setValues(current => ({...current, [field.key]: next}))
                            ))}
                        </div>
                    ))}
                </div>
            );
        }

        if (usesSelect) {
            const options = Array.isArray(props.options) ? props.options : [];
            return (
                <div className="sag-ui-form">
                    {props.description ? <div className="sag-ui-desc">{props.description}</div> : null}
                    {props.label ? <div className="sag-ui-label">{props.label}</div> : null}
                    {options.length === 0 ? (
                        <div className="sag-ui-note">没有可选项</div>
                    ) : (
                        <div className="sag-ui-options" role="radiogroup">
                            {options.map(option => (
                                <button
                                    key={option.value}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected === option.value}
                                    className={`sag-ui-option${selected === option.value ? ' is-selected' : ''}`}
                                    onClick={() => setSelected(option.value)}
                                >
                                    {option.label}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            );
        }

        if (usesFilePicker) {
            const items = Array.isArray(props.items) ? props.items : [];
            return (
                <div className="sag-ui-form">
                    {props.description ? <div className="sag-ui-desc">{props.description}</div> : null}
                    {items.length === 0 ? (
                        <div className="sag-ui-note">没有可选文件</div>
                    ) : (
                        <div className="sag-ui-files">
                            {items.map(item => (
                                <button
                                    key={item.path}
                                    type="button"
                                    className={`sag-ui-file${selected === item.path ? ' is-selected' : ''}`}
                                    onClick={() => setSelected(item.path)}
                                >
                                    <span className="sag-ui-file-kind">{item.kind === 'folder' ? '夹' : '文'}</span>
                                    <span className="sag-ui-file-name">{item.name}</span>
                                    {typeof item.size === 'number' ? (
                                        <span className="sag-ui-file-size">{formatBytes(item.size)}</span>
                                    ) : null}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            );
        }

        if (type === 'asset-preview') {
            const src = props.src;
            const format = String(props.dataFormat || '').toLowerCase();
            const kind = props.kind || 'image';
            const renderPreview = () => {
                if (!src) return <div className="sag-ui-note">没有可预览的内容</div>;
                if (!isSafeSrc(src)) return <div className="sag-ui-note">不支持的预览地址</div>;
                if (kind === 'audio' || AUDIO_FORMATS.includes(format)) {
                    return <audio className="sag-ui-audio" controls src={src} />;
                }
                if (kind === 'image' || IMAGE_FORMATS.includes(format)) {
                    return <img className="sag-ui-img" alt={props.name || '预览'} src={src} />;
                }
                return <div className="sag-ui-note">该类型不支持内联预览</div>;
            };
            return (
                <div className="sag-ui-preview">
                    {renderPreview()}
                    <div className="sag-ui-preview-meta">
                        {props.name ? <span>{props.name}</span> : null}
                        {typeof props.size === 'number' ? <span>{formatBytes(props.size)}</span> : null}
                        {props.description ? <span>{props.description}</span> : null}
                    </div>
                </div>
            );
        }

        if (type === 'progress') {
            const max = typeof props.max === 'number' && props.max > 0 ? props.max : 100;
            const value = typeof props.value === 'number' ? props.value : 0;
            const percent = Math.max(0, Math.min(100, Math.round((value / max) * 100)));
            return (
                <div className="sag-ui-progress">
                    <div className="sag-ui-progress-head">
                        <span>{props.label || '进度'}</span>
                        <span>{percent}%</span>
                    </div>
                    <div className="sag-ui-progress-track">
                        <div
                            className={`sag-ui-progress-bar${props.state === 'error' ? ' is-error' : (props.state === 'done' ? ' is-done' : '')}`}
                            style={{width: `${percent}%`}}
                        />
                    </div>
                </div>
            );
        }

        if (type === 'table') {
            const columns = Array.isArray(props.columns) ? props.columns : [];
            const rows = Array.isArray(props.rows) ? props.rows : [];
            if (columns.length === 0) return <div className="sag-ui-note">表格没有列定义</div>;
            return (
                <div className="sag-ui-table-wrap">
                    {props.description ? <div className="sag-ui-desc">{props.description}</div> : null}
                    <table className="sag-ui-table">
                        <thead>
                            <tr>
                                {columns.map(column => <th key={column.key}>{column.label}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row, rowIndex) => (
                                <tr key={rowIndex}>
                                    {normalizeRow(row, columns).map((cell, cellIndex) => (
                                        <td key={cellIndex}>{cell}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {rows.length === 0 ? <div className="sag-ui-note">没有数据行</div> : null}
                </div>
            );
        }

        if (type === 'chart') {
            const items = Array.isArray(props.items) ? props.items : [];
            const max = items.reduce((peak, item) => Math.max(peak, Math.abs(item.value)), 0) || 1;
            if (items.length === 0) return <div className="sag-ui-note">图表没有数据</div>;
            return (
                <div className="sag-ui-chart">
                    {props.description ? <div className="sag-ui-desc">{props.description}</div> : null}
                    {items.map((item, index) => (
                        <div key={`${item.label}-${index}`} className="sag-ui-chart-row">
                            <span className="sag-ui-chart-label">{item.label}</span>
                            <span className="sag-ui-chart-track">
                                <span
                                    className="sag-ui-chart-bar"
                                    style={{width: `${Math.max(2, Math.round((Math.abs(item.value) / max) * 100))}%`}}
                                />
                            </span>
                            <span className="sag-ui-chart-value">
                                {item.value}{props.unit ? ` ${props.unit}` : ''}
                            </span>
                        </div>
                    ))}
                </div>
            );
        }

        if (type === 'confirm') {
            return (
                <div className={`sag-ui-confirm${props.danger ? ' is-danger' : ''}`}>
                    <div className="sag-ui-confirm-msg">{props.message || '确认执行该操作吗？'}</div>
                    {props.detail ? <div className="sag-ui-confirm-detail">{props.detail}</div> : null}
                </div>
            );
        }

        if (type === 'action-button') {
            const buttons = Array.isArray(props.buttons) ? props.buttons : [];
            return (
                <div className="sag-ui-actions">
                    {buttons.map(button => (
                        <button
                            key={button.id}
                            type="button"
                            className={`sag-ui-btn is-${button.variant || 'secondary'}`}
                            disabled={busy}
                            onClick={() => {
                                if (busy) return;
                                if (button.prompt && typeof onPrompt === 'function') onPrompt(button.prompt);
                            }}
                        >
                            {button.label}
                        </button>
                    ))}
                    {actions.map(action => (
                        <button
                            key={action.id}
                            type="button"
                            className={`sag-ui-btn is-${action.variant || 'secondary'}`}
                            disabled={busy}
                            onClick={() => fire(action)}
                        >
                            {busyActionId === action.id ? `${action.label}…` : action.label}
                        </button>
                    ))}
                </div>
            );
        }

        if (type === 'git-panel' || type === 'collab-panel') {
            const list = type === 'git-panel'
                ? (Array.isArray(props.changes) ? props.changes : [])
                : (Array.isArray(props.members) ? props.members : []);
            const heading = type === 'git-panel'
                ? (props.branch || 'Git 面板')
                : (props.room || '协作面板');
            return (
                <div className="sag-ui-panel">
                    <div className="sag-ui-panel-head">
                        <strong>{heading}</strong>
                        {props.status ? <span>{props.status}</span> : null}
                    </div>
                    {list.length > 0 ? (
                        <ul className="sag-ui-panel-list">
                            {list.map((item, index) => <li key={index}>{item}</li>)}
                        </ul>
                    ) : (
                        <div className="sag-ui-note">
                            {type === 'git-panel' ? '没有变更信息' : '没有成员信息'}
                        </div>
                    )}
                    {props.description ? <div className="sag-ui-desc">{props.description}</div> : null}
                </div>
            );
        }

        return <div className="sag-ui-note">暂不支持渲染该组件</div>;
    };

    // R21：feature-card 直接交给前端卡片模板渲染（无 AI 标题壳，样式与控件全部前端决定）
    if (type === 'feature-card') {
        return (
            <FeatureCard
                cardId={props.cardId || 'feature-card'}
                features={Array.isArray(props.features) ? props.features : []}
                resolveAction={resolveEditorAction}
                onOpenSettings={onOpenSettings}
                onInvoke={onInvoke}
            />
        );
    }

    const actionButtons = (type === 'action-button' || type === 'direct-button') ? null : renderActions();
    const pendingConfirmRequired = result && !result.ok && result.error &&
        result.error.code === 'E_CONFIRM_REQUIRED';

    return (
        <div className="sag-uicard" data-ui-type={type} data-ui-id={component.id}>
            <div className="sag-uicard-head">
                <span className="sag-uicard-title">{component.title || TYPE_LABELS[type] || type}</span>
                <span className="sag-uicard-badge">{TYPE_LABELS[type] || type}</span>
            </div>
            {renderBody()}
            {pending ? (
                <div className="sag-ui-pending" role="alert">
                    <span>确认执行「{pending.label}」？</span>
                    <div className="sag-ui-pending-actions">
                        <button type="button" className="sag-ui-btn is-primary" onClick={confirmPending}>确认</button>
                        <button type="button" className="sag-ui-btn is-secondary" onClick={() => setPending(null)}>取消</button>
                    </div>
                </div>
            ) : null}
            {actionButtons}
            {pendingConfirmRequired ? (
                <div className="sag-ui-pending" role="alert">
                    <span>该操作需要确认</span>
                    <div className="sag-ui-pending-actions">
                        <button type="button" className="sag-ui-btn is-primary" onClick={onConfirmPending}>确认执行</button>
                        <button type="button" className="sag-ui-btn is-secondary" onClick={onCancelPending}>取消</button>
                    </div>
                </div>
            ) : null}
            {result ? (
                <div className={`sag-ui-result${result.ok ? ' is-ok' : ' is-error'}`}>
                    {result.ok
                        ? (result.kind === 'prompt' ? '已发送到对话' : '已完成')
                        : `${result.error && result.error.code ? result.error.code : 'E_INTERNAL'}${result.error && result.error.message ? ` · ${result.error.message}` : ''}`}
                </div>
            ) : null}
        </div>
    );
}