/**
 * 生成式 UI 契约（R4）
 * ---------------------------------------------------------------------------
 * 职责：
 *   - 把模型（或内部模块）给出的 UIComponent 声明收敛成**白名单内的安全形状**：
 *     未知 type 拒绝、未知 props 字段丢弃、字符串截断、动作绑定的能力必须已注册。
 *   - 不渲染任何 HTML / JS：渲染层（React）只按 type 分支输出受控元素，
 *     所有文本都作为纯文本节点，禁止 dangerouslySetInnerHTML。
 *
 * 安全规则（对应规划 8.5）：
 *   1. type 必须在 UI_TYPES 白名单内；
 *   2. props 按每种 type 的字段白名单过滤，未知字段直接丢弃；
 *   3. action.capability 必须在能力注册表中存在，且不允许经 UI 调用未注册能力；
 *   4. 字符串统一截断，data URI 单独放宽上限（预览用）；
 *   5. 动作数量、字段数量、表格行数都有上限，避免超大卡片拖垮界面。
 * ---------------------------------------------------------------------------
 */

import {UI_TYPES} from '../shared/types.js';

const MAX_TITLE = 120;
const MAX_LABEL = 200;
const MAX_TEXT = 2000;
const MAX_ACTIONS = 12;
const MAX_FIELDS = 40;
const MAX_OPTIONS = 60;
const MAX_ITEMS = 200;
const MAX_ROWS = 200;
const MAX_COLUMNS = 12;
const MAX_SRC = 6 * 1024 * 1024;

const ACTION_VARIANTS = ['primary', 'secondary', 'danger'];
const FIELD_TYPES = ['text', 'password', 'number', 'select', 'textarea', 'checkbox'];
const CHART_KINDS = ['bar'];

// 每种组件允许的 props 字段（值为字段类型；未列出的字段一律丢弃）
const PROP_WHITELIST = {
    'action-button': {description: 'text', buttons: 'buttons'},
    'confirm': {message: 'text', detail: 'text', danger: 'boolean'},
    'form': {fields: 'fields', values: 'values', submitLabel: 'text', description: 'text'},
    'settings-panel': {fields: 'fields', values: 'values', submitLabel: 'text', description: 'text'},
    'select': {options: 'options', value: 'text', label: 'text', description: 'text'},
    'file-picker': {items: 'fileItems', multiple: 'boolean', description: 'text'},
    'asset-preview': {kind: 'text', src: 'src', name: 'text', size: 'number', description: 'text'},
    'progress': {value: 'number', max: 'number', label: 'text', state: 'text'},
    'table': {columns: 'columns', rows: 'rows', description: 'text'},
    'chart': {kind: 'text', items: 'chartItems', unit: 'text', description: 'text'},
    'git-panel': {branch: 'text', status: 'text', changes: 'strings', description: 'text'},
    'collab-panel': {room: 'text', members: 'strings', description: 'text'},
    // R18：直接按钮呈现（引用编辑器真实功能入口，样式由前端按 action 元数据决定）
    'direct-button': {actionId: 'text', description: 'text'},
    // R21：注册表驱动功能卡片：AI 只给卡片 ID 与功能 ID，样式 / 控件全由前端决定
    'feature-card': {cardId: 'text', features: 'featureIds'},
    // R18：间接按钮呈现（项目卡片：前端绘制功能按钮，数据由 Agent / 内部能力提供）
    'project-card': {
        projectId: 'text',
        projectName: 'text',
        projectType: 'text',
        typeLabel: 'text',
        description: 'text'
    }
};

export const isPlainObject = value => (
    value !== null && typeof value === 'object' && !Array.isArray(value)
);

const truncate = (value, max) => {
    const text = String(value);
    return text.length > max ? `${text.slice(0, max)}…` : text;
};

const asText = (value, max = MAX_TEXT) => {
    if (typeof value === 'string') return truncate(value, max);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return null;
};

const normalizeField = raw => {
    if (!isPlainObject(raw)) return null;
    const key = asText(raw.key, 64);
    if (!key) return null;
    const type = FIELD_TYPES.includes(raw.type) ? raw.type : 'text';
    const field = {
        key,
        label: asText(raw.label, MAX_LABEL) || key,
        type
    };
    if (raw.placeholder !== undefined) field.placeholder = asText(raw.placeholder, 200);
    if (raw.required !== undefined) field.required = Boolean(raw.required);
    if (raw.value !== undefined) field.value = normalizeValue(raw.value);
    if (raw.min !== undefined && typeof raw.min === 'number') field.min = raw.min;
    if (raw.max !== undefined && typeof raw.max === 'number') field.max = raw.max;
    // options 与 type 无关地保留：renderer 只对 select 使用，其余类型忽略
    if (Array.isArray(raw.options)) {
        field.options = normalizeOptions(raw.options);
    }
    return field;
};

const normalizeOptions = raw => {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_OPTIONS).map(item => {
        if (typeof item === 'string' || typeof item === 'number') {
            return {label: truncate(item, MAX_LABEL), value: String(item)};
        }
        if (isPlainObject(item)) {
            const value = item.value !== undefined ? item.value : item.label;
            return {
                label: asText(item.label !== undefined ? item.label : item.value, MAX_LABEL) || '',
                value: value === undefined ? '' : truncate(value, MAX_LABEL)
            };
        }
        return null;
    }).filter(item => item && item.value !== '');
};

const normalizeValue = value => {
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'string') return truncate(value, MAX_TEXT);
    return null;
};

const normalizeValues = raw => {
    if (!isPlainObject(raw)) return {};
    const out = {};
    Object.keys(raw).slice(0, MAX_FIELDS).forEach(key => {
        const value = normalizeValue(raw[key]);
        if (value !== null && value !== undefined) out[truncate(key, 64)] = value;
    });
    return out;
};

const normalizeColumns = raw => {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_COLUMNS).map(item => {
        if (typeof item === 'string' || typeof item === 'number') {
            return {key: String(item), label: truncate(item, MAX_LABEL)};
        }
        if (isPlainObject(item)) {
            const key = asText(item.key, 64);
            if (!key) return null;
            return {key, label: asText(item.label, MAX_LABEL) || key};
        }
        return null;
    }).filter(Boolean);
};

const normalizeRows = raw => {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_ROWS).map(row => {
        if (Array.isArray(row)) {
            return row.slice(0, MAX_COLUMNS).map(cell => asText(cell, MAX_LABEL) || '');
        }
        if (isPlainObject(row)) {
            const out = {};
            Object.keys(row).slice(0, MAX_COLUMNS).forEach(key => {
                out[truncate(key, 64)] = asText(row[key], MAX_LABEL) || '';
            });
            return out;
        }
        return null;
    }).filter(Boolean);
};

const normalizeFileItems = raw => {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_ITEMS).map(item => {
        if (!isPlainObject(item)) return null;
        const path = asText(item.path !== undefined ? item.path : item.id, 512);
        if (!path) return null;
        return {
            path,
            name: asText(item.name, MAX_LABEL) || path,
            kind: item.kind === 'folder' ? 'folder' : 'file',
            ...(typeof item.size === 'number' ? {size: item.size} : {}),
            ...(item.ext ? {ext: asText(item.ext, 16)} : {})
        };
    }).filter(Boolean);
};

const normalizeChartItems = raw => {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_ITEMS).map(item => {
        if (!isPlainObject(item)) return null;
        const value = typeof item.value === 'number' ? item.value : Number(item.value);
        if (!Number.isFinite(value)) return null;
        return {label: asText(item.label, MAX_LABEL) || '', value};
    }).filter(Boolean);
};

const normalizeStrings = raw => {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_ITEMS).map(item => asText(item, MAX_LABEL)).filter(Boolean);
};

const MAX_FEATURES = 40;
const normalizeFeatureIds = raw => {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    raw.forEach(item => {
        if (typeof item !== 'string') return;
        const id = item.trim();
        if (!id || seen.has(id) || out.length >= MAX_FEATURES) return;
        seen.add(id);
        out.push(id);
    });
    return out;
};

const normalizePropValue = (kind, raw) => {
    switch (kind) {
        case 'text':
            return asText(raw);
        case 'boolean':
            return typeof raw === 'boolean' ? raw : undefined;
        case 'number':
            return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
        case 'src':
            return typeof raw === 'string' && raw.length <= MAX_SRC ? raw : undefined;
        case 'strings':
            return normalizeStrings(raw);
        case 'featureIds':
            return normalizeFeatureIds(raw);
        case 'options':
            return normalizeOptions(raw);
        case 'values':
            return normalizeValues(raw);
        case 'columns':
            return normalizeColumns(raw);
        case 'rows':
            return normalizeRows(raw);
        case 'fileItems':
            return normalizeFileItems(raw);
        case 'chartItems':
            return normalizeChartItems(raw);
        case 'fields': {
            if (!Array.isArray(raw)) return [];
            return raw.slice(0, MAX_FIELDS).map(normalizeField).filter(Boolean);
        }
        case 'buttons':
            return normalizeSimpleButtons(raw);
        default:
            return undefined;
    }
};

// action-button 的 buttons 是轻量按钮：{id, label, variant?, prompt?}
const normalizeSimpleButtons = raw => {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_ACTIONS).map(item => {
        if (!isPlainObject(item)) return null;
        const id = asText(item.id, 64);
        const label = asText(item.label, MAX_LABEL);
        if (!id || !label) return null;
        const button = {id, label};
        if (ACTION_VARIANTS.includes(item.variant)) button.variant = item.variant;
        if (typeof item.prompt === 'string') button.prompt = truncate(item.prompt, MAX_TEXT);
        return button;
    }).filter(Boolean);
};

const normalizeAction = (raw, index) => {
    if (!isPlainObject(raw)) return {error: `actions[${index}] 必须是对象`};
    const id = asText(raw.id, 64) || `action_${index + 1}`;
    const label = asText(raw.label, MAX_LABEL);
    if (!label) return {error: `actions[${index}] 缺少 label`};
    const action = {id, label};
    if (raw.capability !== undefined && raw.capability !== null && raw.capability !== '') {
        if (typeof raw.capability !== 'string') return {error: `actions[${index}].capability 必须是字符串`};
        action.capability = raw.capability;
    }
    if (raw.input !== undefined) {
        if (!isPlainObject(raw.input)) return {error: `actions[${index}].input 必须是对象`};
        action.input = JSON.parse(JSON.stringify(raw.input));
    }
    if (raw.inputFrom === 'form') action.inputFrom = 'form';
    if (typeof raw.prompt === 'string' && raw.prompt.trim()) {
        action.prompt = truncate(raw.prompt, MAX_TEXT);
    }
    if (ACTION_VARIANTS.includes(raw.variant)) action.variant = raw.variant;
    if (raw.confirm === true) action.confirm = true;
    if (!action.capability && !action.prompt) {
        return {error: `actions[${index}] 必须绑定 capability 或 prompt 之一`};
    }
    return {action};
};

let autoSeq = 0;
const nextComponentId = () => (
    `ui_${Date.now().toString(36)}_${(autoSeq += 1).toString(36)}_${Math.random().toString(36).slice(2, 6)}`
);

/**
 * 校验并规范化 UI 组件声明
 * @param {object} raw
 * @param {{getCapability?: (id: string) => object|null}} [options]
 * @returns {{valid: boolean, errors: string[], component: object|null}}
 */
export const normalizeUIComponent = (raw, {getCapability} = {}) => {
    const errors = [];
    if (!isPlainObject(raw)) {
        return {valid: false, errors: ['UIComponent 必须是对象'], component: null};
    }
    if (!UI_TYPES.includes(raw.type)) {
        return {valid: false, errors: [`未知组件类型：${String(raw.type)}`], component: null};
    }
    const type = raw.type;
    const id = asText(raw.id, 80) || nextComponentId();
    const title = asText(raw.title, MAX_TITLE);

    const rawProps = isPlainObject(raw.props) ? raw.props : {};

    // R21：feature-card 只接受 cardId 与 features；AI 传入的 title/actions/样式字段全部忽略，
    // 卡片布局、控件样式、文案与交互完全由前端注册表决定。
    if (type === 'feature-card') {
        const cardId = asText(rawProps.cardId, 64) || 'feature-card';
        const features = normalizeFeatureIds(rawProps.features);
        if (features.length === 0) {
            errors.push('feature-card 需要非空的 features 功能 ID 数组');
        }
        if (errors.length > 0) return {valid: false, errors, component: null};
        return {
            valid: true,
            errors: [],
            component: {
                type,
                id,
                props: {cardId, features},
                actions: []
            }
        };
    }

    const whitelist = PROP_WHITELIST[type] || {};
    const props = {};
    Object.keys(whitelist).forEach(key => {
        if (rawProps[key] === undefined) return;
        const value = normalizePropValue(whitelist[key], rawProps[key]);
        if (value !== undefined) props[key] = value;
    });

    const actions = [];
    if (Array.isArray(raw.actions)) {
        if (raw.actions.length > MAX_ACTIONS) {
            errors.push(`actions 数量超过上限 ${MAX_ACTIONS}`);
        }
        raw.actions.slice(0, MAX_ACTIONS).forEach((item, index) => {
            const result = normalizeAction(item, index);
            if (result.error) {
                errors.push(result.error);
                return;
            }
            const action = result.action;
            if (action.capability && typeof getCapability === 'function') {
                const descriptor = getCapability(action.capability);
                if (!descriptor) {
                    errors.push(`actions[${index}] 绑定了未注册的能力：${action.capability}`);
                    return;
                }
                if (descriptor.risk === 'destructive' || descriptor.risk === 'external') {
                    action.confirm = true;
                }
            }
            actions.push(action);
        });
    }

    if (errors.length > 0) {
        return {valid: false, errors, component: null};
    }
    return {
        valid: true,
        errors: [],
        component: {
            type,
            id,
            ...(title ? {title} : {}),
            props,
            actions
        }
    };
};

export const UI_CONTRACT_LIMITS = Object.freeze({
    MAX_TITLE,
    MAX_LABEL,
    MAX_TEXT,
    MAX_ACTIONS,
    MAX_FIELDS,
    MAX_OPTIONS,
    MAX_ITEMS,
    MAX_ROWS,
    MAX_COLUMNS,
    MAX_SRC
});