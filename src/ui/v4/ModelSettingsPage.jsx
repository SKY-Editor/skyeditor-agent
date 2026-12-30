/**
 * SKY Agent v4 UI — 模型设置页（R9 对齐 DeepSeekHarness 模型配置体验）
 * ---------------------------------------------------------------------------
 * 结构：
 *   - 模型列表页：提供商卡片、添加模型提供商、默认模型、Fallback 与 Token 用量
 *   - 提供商编辑页：第三方模板 / 自定义模型 API 双入口、密钥遮罩、模型折叠卡片、
 *     选择模型弹窗、高级设置（API 地址 / 重试策略 / 密钥引用 / 启用状态）
 * 真实读写 window.__SKY_AGENT_V3__.stack；非敏感配置持久化到 localStorage，密钥写入 secretStore。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadModelConfig, saveModelConfig } from '../../v3/model/modelStore.js';
import { REASONING_LEVELS, normalizeReasoningConfig } from '../../v3/model/modelRegistry.js';
import { Icon } from './primitives.jsx';

const TYPE_LABELS = {
    'openai-compatible': 'OpenAI 兼容',
    'openai-responses': 'OpenAI Responses',
    anthropic: 'Anthropic',
    gemini: 'Gemini',
    ollama: 'Ollama 本地',
    lmstudio: 'LM Studio 本地',
    'custom-gateway': '自建网关'
};

const BASE_URL_HINTS = {
    'openai-compatible': 'https://api.openai.com/v1',
    'openai-responses': 'https://api.openai.com/v1',
    anthropic: 'https://api.anthropic.com',
    gemini: 'https://generativelanguage.googleapis.com',
    ollama: 'http://localhost:11434',
    lmstudio: 'http://localhost:1234/v1',
    'custom-gateway': 'https://your-gateway.example.com/v1'
};

const PROTOCOL_OPTIONS = [
    { value: 'openai-compatible', label: 'OpenAI Chat Completions' },
    { value: 'openai-responses', label: 'OpenAI Responses' },
    { value: 'anthropic', label: 'Anthropic Messages' },
    { value: 'gemini', label: 'Gemini API' },
    { value: 'custom-gateway', label: '自建网关（OpenAI 兼容）' }
];

const DEFAULT_REASONING_ROWS = [
    { level: 'low', value: 'low' },
    { level: 'medium', value: 'medium' },
    { level: 'high', value: 'high' }
];

const RETRY_OPTIONS = [
    { value: 'default', label: '默认（仅临时错误）' },
    { value: 'transient', label: '仅临时错误' },
    { value: 'all', label: '所有错误' }
];

const DEFAULT_KEY_REF = 'default-key';

const PROVIDER_CATALOG = [
    {
        id: 'deepseek-official',
        label: 'DeepSeek',
        type: 'openai-compatible',
        baseUrl: 'https://api.deepseek.com/v1',
        keyEnv: 'DEEPSEEK_API_KEY',
        models: [
            { id: 'deepseek-chat', label: 'DeepSeek Chat', contextWindow: 128000, maxOutput: 8192 },
            { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', contextWindow: 128000, maxOutput: 8192 }
        ]
    },
    {
        id: 'openai',
        label: 'OpenAI',
        type: 'openai-responses',
        baseUrl: 'https://api.openai.com/v1',
        keyEnv: 'OPENAI_API_KEY',
        models: [
            { id: 'gpt-4o', label: 'GPT-4o', contextWindow: 128000, maxOutput: 16384 },
            { id: 'gpt-4o-mini', label: 'GPT-4o mini', contextWindow: 128000, maxOutput: 16384 }
        ]
    },
    {
        id: 'anthropic',
        label: 'Anthropic',
        type: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        keyEnv: 'ANTHROPIC_API_KEY',
        models: [
            { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', contextWindow: 200000, maxOutput: 64000 }
        ]
    },
    {
        id: 'gemini',
        label: 'Google Gemini',
        type: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        keyEnv: 'GEMINI_API_KEY',
        models: [
            { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', contextWindow: 1048576, maxOutput: 65536 },
            { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', contextWindow: 1048576, maxOutput: 65536 }
        ]
    },
    {
        id: 'moonshot',
        label: 'Kimi（Moonshot）',
        type: 'openai-compatible',
        baseUrl: 'https://api.moonshot.cn/v1',
        keyEnv: 'MOONSHOT_API_KEY',
        models: [
            { id: 'moonshot-v1-8k', label: 'Moonshot v1 8K', contextWindow: 8000, maxOutput: 4096 },
            { id: 'moonshot-v1-32k', label: 'Moonshot v1 32K', contextWindow: 32000, maxOutput: 4096 },
            { id: 'moonshot-v1-128k', label: 'Moonshot v1 128K', contextWindow: 128000, maxOutput: 4096 }
        ]
    },
    {
        id: 'zai',
        label: 'Z.ai（智谱）',
        type: 'openai-compatible',
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        keyEnv: 'ZAI_API_KEY',
        models: [
            { id: 'glm-4.5', label: 'GLM-4.5', contextWindow: 128000, maxOutput: 8192 },
            { id: 'glm-4.5-flash', label: 'GLM-4.5-Flash', contextWindow: 128000, maxOutput: 8192 }
        ]
    },
    {
        id: 'qwen',
        label: '通义千问（DashScope）',
        type: 'openai-compatible',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        keyEnv: 'DASHSCOPE_API_KEY',
        models: [
            { id: 'qwen-max', label: 'Qwen Max', contextWindow: 128000, maxOutput: 8192 },
            { id: 'qwen-plus', label: 'Qwen Plus', contextWindow: 128000, maxOutput: 8192 }
        ]
    },
    {
        id: 'ollama',
        label: 'Ollama（本地）',
        type: 'ollama',
        baseUrl: 'http://localhost:11434',
        keyEnv: '',
        local: true,
        models: [
            { id: 'qwen2.5', label: 'Qwen 2.5', contextWindow: 32000, maxOutput: 4096 }
        ]
    },
    {
        id: 'lmstudio',
        label: 'LM Studio（本地）',
        type: 'lmstudio',
        baseUrl: 'http://localhost:1234/v1',
        keyEnv: '',
        local: true,
        models: [
            { id: 'local-model', label: '本地模型', contextWindow: 32000, maxOutput: 4096 }
        ]
    }
];

const CATALOG_BY_ID = PROVIDER_CATALOG.reduce((map, item) => {
    map[item.id] = item;
    return map;
}, {});

let modelKeySeq = 0;
const nextModelKey = () => {
    modelKeySeq += 1;
    return `model-${Date.now()}-${modelKeySeq}`;
};

const isLocalProviderType = type => type === 'ollama' || type === 'lmstudio';

/** 把数字格式化为紧凑的 1M / 128K / 4096；仅对整数千/百万倍格式化 */
const formatTokenLimit = value => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n % 1000000 === 0) return `${n / 1000000}M`;
    if (n % 1000 === 0) return `${n / 1000}K`;
    return String(n);
};

/** 解析 1M / 128K / 1048576 之类的 token 上限 */
const parseTokenLimit = (value, fallback) => {
    if (value === '' || value == null) return fallback;
    if (typeof value === 'number') return Math.round(value);
    const text = String(value).trim().replace(/,/g, '').replace(/\s+/g, '');
    if (!text) return fallback;
    const match = text.match(/^(\d+(?:\.\d+)?)([kKmM])?$/);
    if (!match) return NaN;
    const num = Number(match[1]);
    const unit = match[2] ? match[2].toLowerCase() : '';
    const multiplier = unit === 'm' ? 1000000 : unit === 'k' ? 1000 : 1;
    return Math.round(num * multiplier);
};

const maskSecret = key => {
    const value = String(key || '');
    if (!value) return '';
    if (value.length <= 10) return '••••••••';
    const dots = Math.max(8, Math.min(24, value.length - 12));
    return `${value.slice(0, 8)}${'•'.repeat(dots)}${value.slice(-4)}`;
};

const normalizeReasoningRows = reasoning => {
    const src = reasoning && typeof reasoning === 'object' ? reasoning : {};
    return {
        enabled: !!src.enabled,
        levels: (Array.isArray(src.levels) ? src.levels : []).map(item => {
            const rawLevel = item && item.level != null ? String(item.level) : '';
            const level = REASONING_LEVELS.includes(rawLevel) ? rawLevel : 'low';
            return {
                level,
                value: item && item.value != null ? String(item.value) : level
            };
        })
    };
};

const makeModel = (partial = {}) => ({
    _key: nextModelKey(),
    id: partial.id || '',
    label: partial.label && partial.label !== partial.id ? partial.label : (partial.label || ''),
    contextWindow: partial.contextWindow != null ? formatTokenLimit(partial.contextWindow) || String(partial.contextWindow) : '128K',
    maxOutput: partial.maxOutput != null ? formatTokenLimit(partial.maxOutput) || String(partial.maxOutput) : '4096',
    capabilities: { ...(partial.capabilities || {}) },
    reasoning: normalizeReasoningRows(partial.reasoning)
});

const normalizeError = (error, fallbackCode) => {
    if (!error) return { code: fallbackCode, message: '未知错误' };
    if (typeof error === 'string') return { code: fallbackCode, message: error };
    return { code: error.code || fallbackCode, message: error.message || String(error) };
};

const formatTime = ts => {
    if (!ts) return '';
    try {
        return new Date(ts).toLocaleString();
    } catch (error) {
        return '';
    }
};

const formFromTemplate = template => ({
    id: template.id,
    type: template.type,
    label: template.label,
    baseUrl: template.baseUrl,
    apiKeyRef: '',
    apiKey: '',
    enabled: true,
    retryPolicy: 'default',
    timeoutMs: 120000,
    maxRetries: 3,
    // R13：模板只预填提供商信息与 API 地址，不再自动塞入默认模型
    models: []
});

const emptyCustomForm = () => ({
    id: '',
    type: 'openai-compatible',
    label: '',
    baseUrl: '',
    apiKeyRef: '',
    apiKey: '',
    enabled: true,
    retryPolicy: 'default',
    timeoutMs: 120000,
    maxRetries: 3,
    models: []
});

function Field({ label, hint, children, className = '' }) {
    return (
        <label className={`sag-field${className ? ` ${className}` : ''}`}>
            <span className="sag-field-label">{label}</span>
            {children}
            {hint ? <span className="sag-field-hint">{hint}</span> : null}
        </label>
    );
}

export default function ModelSettingsPage({ onBack, embedded = false, onConfigChanged }) {
    const [stack, setStack] = useState(null);
    const [providers, setProviders] = useState([]);
    const [routing, setRouting] = useState({ default: '', fallback: [] });
    const [fallbackText, setFallbackText] = useState('');
    const [status, setStatus] = useState(null);
    const [busy, setBusy] = useState('');
    const [savedAt, setSavedAt] = useState(0);
    const [confirmDeleteId, setConfirmDeleteId] = useState('');
    const [usage, setUsage] = useState(null);

    // 编辑页状态
    const [editorOpen, setEditorOpen] = useState(false);
    const [editingId, setEditingId] = useState('');
    const [editorTab, setEditorTab] = useState('catalog');
    const [catalogId, setCatalogId] = useState(PROVIDER_CATALOG[0].id);
    const [form, setForm] = useState(() => formFromTemplate(PROVIDER_CATALOG[0]));
    const [expandedModels, setExpandedModels] = useState({});
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [savedKey, setSavedKey] = useState('');
    const [savedKeyRef, setSavedKeyRef] = useState('');
    const [keyEditing, setKeyEditing] = useState(true);
    const [keyCleared, setKeyCleared] = useState(false);
    const [showKey, setShowKey] = useState(false);
    const [discoverDialog, setDiscoverDialog] = useState(null);

    // kernel 在窗口 effect 之后挂载，轮询到 stack 可用为止
    useEffect(() => {
        let alive = true;
        let timer = 0;
        const pick = () => {
            const candidate = typeof window !== 'undefined' && window.__SKY_AGENT_V3__
                ? window.__SKY_AGENT_V3__.stack
                : null;
            if (candidate && alive) {
                setStack(candidate);
                window.clearInterval(timer);
                return true;
            }
            return false;
        };
        if (!pick()) timer = window.setInterval(pick, 300);
        return () => {
            alive = false;
            window.clearInterval(timer);
        };
    }, []);

    const refresh = useCallback(target => {
        const s = target || stack;
        if (!s) return;
        const nextRouting = s.registry.getRouting();
        setProviders(s.registry.listProviders({ safe: true }));
        setRouting(nextRouting);
        setFallbackText((nextRouting.fallback || []).join(', '));
        if (s.meter) {
            setUsage({
                task: s.meter.getTaskUsage(),
                session: s.meter.getSessionUsage(),
                day: s.meter.getDayUsage(),
                byModel: s.meter.getByModel()
            });
        }
    }, [stack]);

    // stack 就绪后：优先用已保存配置恢复注册表（重复 add 幂等）
    useEffect(() => {
        if (!stack) return;
        const saved = loadModelConfig();
        if (saved) {
            saved.providers.forEach(provider => {
                try {
                    stack.registry.addProvider({ ...provider, headers: {} });
                } catch (error) {
                    // 单条坏配置不阻断其它 Provider
                }
            });
            if (saved.routing) stack.registry.setRouting(saved.routing);
            setSavedAt(saved.savedAt || 0);
        }
        refresh(stack);
    }, [stack, refresh]);

    const models = stack ? stack.registry.listModels() : [];

    const hasSecret = useCallback((ref, target) => {
        const s = target || stack;
        if (!s || !ref || !s.secretStore || typeof s.secretStore.has !== 'function') return false;
        try {
            return !!s.secretStore.has(ref);
        } catch (error) {
            return false;
        }
    }, [stack]);

    const persist = useCallback(target => {
        const s = target || stack;
        if (!s) return false;
        const raw = s.registry.listProviders({ safe: false }).map(provider => ({ ...provider, headers: {} }));
        const ok = saveModelConfig({ providers: raw, routing: s.registry.getRouting() });
        if (ok) {
            setSavedAt(Date.now());
            if (typeof onConfigChanged === 'function') onConfigChanged();
        }
        return ok;
    }, [stack, onConfigChanged]);

    // ---------- 表单辅助 ----------
    const setField = (key, value) => setForm(current => ({ ...current, [key]: value }));

    const setModelField = (index, key, value) => {
        setForm(current => ({
            ...current,
            models: current.models.map((model, i) => (i === index ? { ...model, [key]: value } : model))
        }));
    };

    const setModelCapability = (index, key, value) => {
        setForm(current => ({
            ...current,
            models: current.models.map((model, i) => (
                i === index
                    ? { ...model, capabilities: { ...(model.capabilities || {}), [key]: value } }
                    : model
            ))
        }));
    };

    const updateModelReasoning = (index, updater) => {
        setForm(current => ({
            ...current,
            models: current.models.map((model, i) => {
                if (i !== index) return model;
                const reasoning = normalizeReasoningRows(model.reasoning);
                return { ...model, reasoning: updater(reasoning) };
            })
        }));
    };

    const toggleModelReasoning = (index, enabled) => {
        updateModelReasoning(index, reasoning => {
            const levels = reasoning.levels.length > 0
                ? reasoning.levels
                : DEFAULT_REASONING_ROWS.map(item => ({ ...item }));
            return { enabled: !!enabled, levels };
        });
    };

    const addReasoningLevel = index => {
        updateModelReasoning(index, reasoning => {
            const used = new Set(reasoning.levels.map(item => item.level));
            const level = REASONING_LEVELS.find(item => !used.has(item)) || 'medium';
            return {
                ...reasoning,
                levels: [...reasoning.levels, { level, value: level }]
            };
        });
    };

    const setReasoningRow = (index, rowIndex, key, value) => {
        updateModelReasoning(index, reasoning => ({
            ...reasoning,
            levels: reasoning.levels.map((item, i) => (i === rowIndex ? { ...item, [key]: value } : item))
        }));
    };

    const removeReasoningRow = (index, rowIndex) => {
        updateModelReasoning(index, reasoning => ({
            ...reasoning,
            levels: reasoning.levels.filter((_, i) => i !== rowIndex)
        }));
    };

    const toggleModel = key => setExpandedModels(current => ({ ...current, [key]: !current[key] }));

    const addModelRow = () => {
        const model = makeModel({ contextWindow: 128000, maxOutput: 4096 });
        setForm(current => ({ ...current, models: [...current.models, model] }));
        setExpandedModels(current => ({ ...current, [model._key]: true }));
    };

    const removeModelRow = index => {
        setForm(current => ({
            ...current,
            models: current.models.filter((_, i) => i !== index)
        }));
    };

    const resetModelsFromTemplate = template => {
        if (!template) return;
        setForm(current => ({
            ...current,
            models: template.models.map(model => makeModel(model))
        }));
        setExpandedModels({});
    };

    const resetEditorMeta = () => {
        setExpandedModels({});
        setAdvancedOpen(false);
        setDiscoverDialog(null);
        setShowKey(false);
        setKeyCleared(false);
        setConfirmDeleteId('');
    };

    const openCreate = () => {
        const template = PROVIDER_CATALOG[0];
        setEditingId('');
        setEditorTab('catalog');
        setCatalogId(template.id);
        setForm(formFromTemplate(template));
        resetEditorMeta();
        setSavedKey('');
        setSavedKeyRef('');
        setKeyEditing(true);
        setStatus(null);
        setEditorOpen(true);
    };

    const startEdit = provider => {
        const keyRef = provider.apiKeyRef || `${provider.id}-key`;
        let existingKey = '';
        try {
            if (stack && stack.secretStore && typeof stack.secretStore.get === 'function') {
                existingKey = stack.secretStore.get(keyRef) || '';
            }
        } catch (error) {
            existingKey = '';
        }
        setEditingId(provider.id);
        setEditorOpen(true);
        setEditorTab('catalog');
        setCatalogId(CATALOG_BY_ID[provider.id] ? provider.id : '');
        setForm({
            id: provider.id,
            type: provider.type,
            label: provider.label || '',
            baseUrl: provider.baseUrl || '',
            apiKeyRef: keyRef,
            apiKey: existingKey,
            enabled: provider.enabled !== false,
            retryPolicy: provider.retryPolicy || 'default',
            timeoutMs: provider.timeoutMs || 120000,
            maxRetries: Number.isFinite(provider.maxRetries) ? provider.maxRetries : 3,
            models: (provider.models || []).map(model => makeModel({
                id: model.id,
                label: model.label && model.label !== model.id ? model.label : '',
                contextWindow: model.contextWindow,
                maxOutput: model.maxOutput,
                capabilities: model.capabilities,
                reasoning: model.reasoning
            }))
        });
        resetEditorMeta();
        setSavedKey(existingKey);
        setSavedKeyRef(keyRef);
        setKeyEditing(!existingKey);
        setStatus(null);
    };

    const cancelEditor = () => {
        setEditorOpen(false);
        setEditingId('');
        setDiscoverDialog(null);
        setConfirmDeleteId('');
        refresh(stack);
    };

    const handleCatalogChange = nextId => {
        const template = CATALOG_BY_ID[nextId];
        if (!template) return;
        setCatalogId(nextId);
        setForm(formFromTemplate(template));
        setExpandedModels({});
        setKeyEditing(true);
        setKeyCleared(false);
        setShowKey(false);
        setStatus(null);
    };

    const handleTabChange = tab => {
        if (tab === editorTab) return;
        setEditorTab(tab);
        setExpandedModels({});
        setAdvancedOpen(false);
        setKeyEditing(true);
        setKeyCleared(false);
        setShowKey(false);
        setStatus(null);
        if (tab === 'catalog') {
            const template = CATALOG_BY_ID[catalogId] || PROVIDER_CATALOG[0];
            setCatalogId(template.id);
            setForm(formFromTemplate(template));
            setExpandedModels({});
        } else {
            const next = emptyCustomForm();
            setForm(next);
            setExpandedModels({});
        }
    };

    const isCustomLayout = editorOpen && (editingId ? !CATALOG_BY_ID[form.id] : editorTab === 'custom');
    const protocolOptions = PROTOCOL_OPTIONS.some(option => option.value === form.type)
        ? PROTOCOL_OPTIONS
        : [...PROTOCOL_OPTIONS, { value: form.type, label: TYPE_LABELS[form.type] || form.type }];
    const currentTemplate = !isCustomLayout ? (CATALOG_BY_ID[form.id] || null) : null;
    const defaultBaseUrl = (currentTemplate && currentTemplate.baseUrl) || BASE_URL_HINTS[form.type] || '';
    const templateModelsMatch = useMemo(() => {
        if (!currentTemplate) return true;
        const templateIds = currentTemplate.models.map(model => model.id).join('|');
        const formIds = form.models.map(model => String(model.id || '').trim()).join('|');
        return templateIds === formIds;
    }, [currentTemplate, form.models]);

    const allModelsOpen = form.models.length > 0 && form.models.every(model => !!expandedModels[model._key]);
    const toggleAllModels = () => {
        const next = {};
        form.models.forEach(model => {
            next[model._key] = !allModelsOpen;
        });
        setExpandedModels(next);
    };

    const buildConfig = ({ requireModels = true } = {}) => {
        const id = String(form.id || '').trim();
        const baseUrl = String(form.baseUrl || '').trim() || (isCustomLayout ? '' : defaultBaseUrl);
        const label = String(form.label || '').trim() || id;
        if (!id) throw new Error('Provider ID 不能为空');
        if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Provider ID 只能包含字母、数字、下划线和连字符');
        if (!baseUrl) throw new Error('API 地址不能为空');
        const seen = new Set();
        const modelsToSave = [];
        form.models.forEach(model => {
            const modelId = String(model.id || '').trim();
            if (!modelId) return;
            if (seen.has(modelId)) throw new Error(`模型 ID 重复：${modelId}`);
            seen.add(modelId);
            const contextWindow = parseTokenLimit(model.contextWindow, 128000);
            const maxOutput = parseTokenLimit(model.maxOutput, 4096);
            if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
                throw new Error(`模型 ${modelId} 的上下文窗口格式无效`);
            }
            if (!Number.isFinite(maxOutput) || maxOutput < 0 || maxOutput >= contextWindow) {
                throw new Error(`模型 ${modelId} 的最大输出必须小于上下文窗口`);
            }
            const reasoningForm = normalizeReasoningRows(model.reasoning);
            const reasoningEnabled = !!reasoningForm.enabled;
            const levels = [];
            const seenLevels = new Set();
            reasoningForm.levels.forEach(item => {
                const level = String(item.level || '').trim();
                const value = String(item.value == null ? '' : item.value).trim();
                if (reasoningEnabled) {
                    if (!REASONING_LEVELS.includes(level)) {
                        throw new Error(`模型 ${modelId} 的推理等级无效：${level || '（空）'}`);
                    }
                    if (seenLevels.has(level)) {
                        throw new Error(`模型 ${modelId} 的推理等级重复：${level}`);
                    }
                    if (!value) {
                        throw new Error(`模型 ${modelId} 的推理档位 ${level} 缺少 API 参数值`);
                    }
                }
                if (!level || !REASONING_LEVELS.includes(level) || seenLevels.has(level)) return;
                seenLevels.add(level);
                const finalValue = value || level;
                if (finalValue) levels.push({ level, value: finalValue });
            });
            if (reasoningEnabled && levels.length === 0) {
                throw new Error(`模型 ${modelId} 已开启推理等级，请至少添加一个档位`);
            }
            modelsToSave.push({
                id: modelId,
                label: String(model.label || '').trim() || modelId,
                contextWindow,
                maxOutput,
                capabilities: {
                    ...(model.capabilities || {}),
                    vision: !!(model.capabilities && model.capabilities.vision),
                    reasoning: reasoningEnabled
                },
                reasoning: normalizeReasoningConfig({ enabled: reasoningEnabled, levels })
            });
        });
        if (requireModels && modelsToSave.length === 0) {
            throw new Error('请手动添加模型，或点击「获取可用模型」联网拉取');
        }
        const apiKeyRef = String(form.apiKeyRef || '').trim() || `${id}-key`;
        return {
            id,
            type: form.type,
            label,
            baseUrl,
            apiKeyRef,
            headers: {},
            enabled: form.enabled !== false,
            retryPolicy: form.retryPolicy || 'default',
            timeoutMs: Number(form.timeoutMs) > 0 ? Number(form.timeoutMs) : 120000,
            maxRetries: Number.isFinite(form.maxRetries) ? form.maxRetries : 3,
            models: modelsToSave
        };
    };

    const canUseConnectionActions = () => {
        if (!String(form.id || '').trim()) return false;
        if (!String(form.baseUrl || '').trim() && (isCustomLayout || !defaultBaseUrl)) return false;
        return true;
    };

    const applyProvider = () => {
        if (!stack) throw new Error('Agent 内核尚未就绪');
        const config = buildConfig();
        if (!editingId && providers.some(provider => provider.id === config.id)) {
            throw new Error(`Provider ID「${config.id}」已存在，请直接在列表中编辑，或改用自定义 API`);
        }
        const rawKey = String(form.apiKey || '').trim();
        if (rawKey) {
            stack.secretStore.set(config.apiKeyRef, rawKey);
        }
        const saved = stack.registry.addProvider(config);
        if (!rawKey && keyCleared && savedKeyRef) {
            const stillUsed = stack.registry.listProviders({ safe: false })
                .some(provider => provider.id !== config.id && provider.apiKeyRef === savedKeyRef);
            if (!stillUsed) stack.secretStore.delete(savedKeyRef);
        }
        refresh(stack);
        return saved;
    };

    const handleSave = () => {
        setStatus(null);
        try {
            const saved = applyProvider();
            const persisted = persist(stack);
            setEditorOpen(false);
            setEditingId('');
            setDiscoverDialog(null);
            setStatus({
                kind: persisted ? 'ok' : 'warn',
                text: persisted
                    ? `已保存 ${saved.label}（配置与密钥保存在本机）`
                    : '已应用到当前会话，但写入本地配置失败'
            });
            refresh(stack);
        } catch (error) {
            const normalized = normalizeError(error, 'E_MODEL_CONFIG_INVALID');
            setStatus({ kind: 'error', text: `${normalized.code}：${normalized.message}` });
        }
    };

    const handleDelete = provider => {
        if (!stack) return;
        if (confirmDeleteId !== provider.id) {
            setConfirmDeleteId(provider.id);
            window.setTimeout(() => {
                setConfirmDeleteId(current => (current === provider.id ? '' : current));
            }, 3000);
            return;
        }
        setConfirmDeleteId('');
        const removedKeyRef = provider.apiKeyRef || '';
        stack.registry.removeProvider(provider.id);
        const current = stack.registry.getRouting();
        if (String(current.default || '').startsWith(`${provider.id}/`)) {
            stack.registry.setRouting({ default: '' });
        }
        const fallback = (current.fallback || []).filter(ref => !String(ref).startsWith(`${provider.id}/`));
        stack.registry.setRouting({ fallback });
        if (removedKeyRef) {
            const stillUsed = stack.registry.listProviders({ safe: false }).some(item => item.apiKeyRef === removedKeyRef);
            if (!stillUsed) {
                try { stack.secretStore.delete(removedKeyRef); } catch (error) { /* ignore */ }
            }
        }
        if (editingId === provider.id) {
            setEditorOpen(false);
            setEditingId('');
        }
        refresh(stack);
        persist(stack);
        setStatus({ kind: 'ok', text: `已删除 ${provider.id}` });
    };

    const handleTest = async () => {
        if (!stack) return;
        setBusy('test');
        setStatus(null);
        try {
            // 连接测试不需要模型列表：新提供商默认零模型时也可先验证连通性
            const config = buildConfig({ requireModels: false });
            if (String(form.apiKey || '').trim()) stack.secretStore.set(config.apiKeyRef, String(form.apiKey).trim());
            const result = await stack.chatClient.testConnectionForProvider(config);
            if (result.ok) {
                setStatus({
                    kind: 'ok',
                    text: `连接成功：${config.label}${result.latencyMs ? `（${result.latencyMs} ms）` : ''}`
                });
            } else {
                const normalized = normalizeError(result.error || result, result.code || 'MODEL_REQUEST_FAILED');
                setStatus({ kind: 'error', text: `${normalized.code}：${normalized.message}` });
            }
        } catch (error) {
            const normalized = normalizeError(error, 'MODEL_REQUEST_FAILED');
            setStatus({ kind: 'error', text: `${normalized.code}：${normalized.message}` });
        } finally {
            setBusy('');
        }
    };

    const handleDiscover = async () => {
        if (!stack) return;
        setBusy('discover');
        setStatus(null);
        try {
            // 获取模型列表不需要已有模型：新提供商默认零模型时可直接联网拉取
            const config = buildConfig({ requireModels: false });
            if (String(form.apiKey || '').trim()) stack.secretStore.set(config.apiKeyRef, String(form.apiKey).trim());
            const result = await stack.chatClient.discoverModelsForProvider(config);
            if (!result.ok) {
                const normalized = normalizeError(result.error || result, result.code || 'MODEL_REQUEST_FAILED');
                setStatus({ kind: 'error', text: `${normalized.code}：${normalized.message}` });
                return;
            }
            const found = Array.isArray(result.models) ? result.models : [];
            const seen = new Set();
            const items = [];
            found.forEach(item => {
                const meta = typeof item === 'string' ? { id: item } : (item || {});
                const text = String(meta.id || meta.name || '').trim();
                if (text && !seen.has(text)) {
                    seen.add(text);
                    items.push({
                        id: text,
                        checked: true,
                        contextWindow: Number(meta.contextWindow) || 0,
                        maxOutput: Number(meta.maxOutput) || 0,
                        capabilities: meta.capabilities && typeof meta.capabilities === 'object' ? { ...meta.capabilities } : {}
                    });
                }
            });
            if (items.length === 0) {
                setStatus({ kind: 'warn', text: 'Provider 未返回任何模型' });
                return;
            }
            setDiscoverDialog({
                items,
                query: ''
            });
        } catch (error) {
            const normalized = normalizeError(error, 'MODEL_REQUEST_FAILED');
            setStatus({ kind: 'error', text: `${normalized.code}：${normalized.message}` });
        } finally {
            setBusy('');
        }
    };

    const updateDiscoverDialog = updater => {
        setDiscoverDialog(current => (current ? { ...current, ...updater(current) } : current));
    };

    const applyDiscoverSelection = () => {
        if (!discoverDialog) return;
        const selectedItems = discoverDialog.items.filter(item => item.checked);
        if (selectedItems.length === 0) {
            setDiscoverDialog(null);
            setStatus({ kind: 'warn', text: '未选择任何模型，模型列表保持不变' });
            return;
        }
        setForm(current => ({
            ...current,
            models: selectedItems.map(item => {
                const id = item.id;
                const existing = current.models.find(model => String(model.id || '').trim() === id);
                if (existing) return existing;
                const contextWindow = item.contextWindow > 0 ? item.contextWindow : 128000;
                let maxOutput = item.maxOutput > 0 ? item.maxOutput : 4096;
                if (maxOutput >= contextWindow) maxOutput = Math.max(0, Math.min(maxOutput, contextWindow - 1));
                return makeModel({
                    id,
                    contextWindow,
                    maxOutput,
                    capabilities: item.capabilities || {}
                });
            })
        }));
        setExpandedModels({});
        setDiscoverDialog(null);
        setStatus({ kind: 'ok', text: `已更新模型列表（${selectedItems.length} 个模型），保存后生效` });
    };

    const handleRoutingChange = (key, value) => {
        if (!stack) return;
        stack.registry.setRouting({ [key]: value });
        refresh(stack);
        const ok = persist(stack);
        setStatus({
            kind: ok ? 'ok' : 'warn',
            text: ok ? '路由已保存' : '路由已应用到当前会话，写入本地配置失败'
        });
    };

    const handleFallbackChange = value => {
        const list = value.split(',').map(item => item.trim()).filter(Boolean);
        handleRoutingChange('fallback', list);
    };

    // ---------- 渲染：内核未就绪 ----------
    if (!stack) {
        return (
            <div className="sag-page" data-testid="sag-model-settings">
                <div className="sag-page-inner sag-mpage-inner">
                    <div className="sag-page-head">
                        <div className="sag-page-head-text">
                            <h1 className="sag-page-title">模型</h1>
                            <p className="sag-page-sub">填入各提供商的 API 密钥即可使用其模型。</p>
                        </div>
                        <div className="sag-page-actions">
                            <button type="button" className="sag-btn sag-btn--sm" onClick={onBack}>
                                <Icon name="chevronLeft" size={13} />返回
                            </button>
                        </div>
                    </div>
                    <div className="sag-empty">Agent 内核尚未就绪，请稍候…</div>
                </div>
            </div>
        );
    }

    const renderKeyControl = () => {
        const existingMasked = !!(savedKey && !keyEditing && !keyCleared);
        const localProvider = isLocalProviderType(form.type);
        const placeholder = localProvider ? '本地服务可留空' : '输入 API 密钥';
        return (
            <div className="sag-field sag-mfield-full">
                <span className="sag-field-label">API 密钥</span>
                {existingMasked ? (
                    <div className="sag-mkey-mask" data-testid="sag-key-mask">
                        <span className="sag-mkey-value">{maskSecret(savedKey)}</span>
                        <button
                            type="button"
                            className="sag-iconbtn"
                            title="编辑密钥"
                            aria-label="编辑密钥"
                            onClick={() => {
                                setKeyEditing(true);
                                setKeyCleared(false);
                                setShowKey(false);
                            }}
                        >
                            <Icon name="edit" size={14} />
                        </button>
                        <button
                            type="button"
                            className="sag-iconbtn sag-mdanger-icon"
                            title="清除密钥"
                            aria-label="清除密钥"
                            onClick={() => {
                                setSavedKey('');
                                setForm(current => ({ ...current, apiKey: '' }));
                                setKeyEditing(true);
                                setKeyCleared(true);
                                setShowKey(false);
                            }}
                        >
                            <Icon name="trash" size={14} />
                        </button>
                    </div>
                ) : (
                    <div className="sag-mkey-input">
                        <input
                            className="sag-input"
                            type={showKey ? 'text' : 'password'}
                            value={form.apiKey}
                            onChange={event => setField('apiKey', event.target.value)}
                            placeholder={placeholder}
                            autoComplete="off"
                            data-testid="sag-key-input"
                        />
                        <button
                            type="button"
                            className={`sag-iconbtn${showKey ? ' is-on' : ''}`}
                            title={showKey ? '隐藏密钥' : '显示密钥'}
                            aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                            onClick={() => setShowKey(value => !value)}
                        >
                            <Icon name="eye" size={15} />
                        </button>
                    </div>
                )}
                <span className="sag-field-hint">
                    {keyCleared
                        ? '保存后将清除已保存的密钥。'
                        : existingMasked
                            ? '已保存到本机文件（localStorage），点击铅笔编辑或垃圾桶清除。'
                            : localProvider
                                ? '本地服务通常无需密钥，可留空。'
                                : '密钥保存在本机浏览器 localStorage，不写入非敏感模型配置文件。'}
                </span>
            </div>
        );
    };

    const renderModelsSection = () => {
        const noteText = currentTemplate
            ? `正在使用「${currentTemplate.label}」模板的 API 地址与协议；不会自动添加模型，请手动添加或点击「获取可用模型」联网拉取。`
            : '展开模型卡片可配置上下文窗口、最大输出 token 数、输入类型（文本 / 图片）与推理等级。';
        const discoverDisabled = busy !== '' || !canUseConnectionActions();
        return (
            <div className="sag-msection">
                <div className="sag-msection-head">
                    <div className="sag-msection-title">
                        <button
                            type="button"
                            className="sag-mchevbtn"
                            onClick={toggleAllModels}
                            aria-label={allModelsOpen ? '收起全部模型' : '展开全部模型'}
                            title={allModelsOpen ? '收起全部模型' : '展开全部模型'}
                        >
                            <span>模型</span>
                            <Icon name={allModelsOpen ? 'chevronDown' : 'chevronRight'} size={13} />
                        </button>
                        {currentTemplate && form.models.length > 0 && !templateModelsMatch ? (
                            <span className="sag-mcustom-flag">
                                <span className="sag-badge">已自定义</span>
                                <button type="button" className="sag-mlinkbtn" onClick={() => resetModelsFromTemplate(currentTemplate)}>
                                    恢复默认
                                </button>
                            </span>
                        ) : null}
                    </div>
                    <button
                        type="button"
                        className="sag-btn sag-btn--sm"
                        onClick={handleDiscover}
                        disabled={discoverDisabled}
                        title={discoverDisabled ? '请先填写 Provider ID 和 API 地址' : '从该提供商拉取可用模型列表'}
                        data-testid="sag-provider-discover"
                    >
                        <Icon name="refresh" size={13} />
                        {busy === 'discover' ? '正在获取…' : '获取可用模型'}
                    </button>
                </div>
                <div className="sag-mmodels-note">
                    <Icon name="info" size={13} />
                    <span>{noteText}</span>
                </div>
                {form.models.length === 0 ? (
                    <div className="sag-mmodels-empty">还没有模型，点击下方「添加模型」或使用「获取可用模型」。</div>
                ) : (
                    <div className="sag-mmodels-list">
                        {form.models.map((model, index) => {
                            const open = !!expandedModels[model._key];
                            const displayLabel = String(model.label || '').trim();
                            const ctxText = formatTokenLimit(model.contextWindow) || String(model.contextWindow || '');
                            const outText = formatTokenLimit(model.maxOutput) || String(model.maxOutput || '');
                            return (
                                <div key={model._key} className={`sag-mmodel${open ? ' is-open' : ''}`} data-testid="sag-model-card">
                                    <div
                                        className="sag-mmodel-head"
                                        role="button"
                                        tabIndex={0}
                                        aria-expanded={open}
                                        onClick={() => toggleModel(model._key)}
                                        onKeyDown={event => {
                                            if (event.key === 'Enter' || event.key === ' ') {
                                                event.preventDefault();
                                                toggleModel(model._key);
                                            }
                                        }}
                                    >
                                        <div className="sag-mmodel-summary">
                                            <span className="sag-mmodel-id">{String(model.id || '').trim() || '未命名模型'}</span>
                                            {displayLabel && displayLabel !== model.id ? (
                                                <span className="sag-mmodel-label">{displayLabel}</span>
                                            ) : null}
                                            {!open && (ctxText || outText) ? (
                                                <span className="sag-mmodel-meta">{ctxText || '—'} · {outText || '—'}</span>
                                            ) : null}
                                        </div>
                                        <div className="sag-mmodel-actions">
                                            <button
                                                type="button"
                                                className="sag-iconbtn"
                                                aria-label={open ? '收起模型' : '展开模型'}
                                                onClick={event => {
                                                    event.stopPropagation();
                                                    toggleModel(model._key);
                                                }}
                                            >
                                                <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
                                            </button>
                                            <button
                                                type="button"
                                                className="sag-iconbtn sag-mdanger-icon"
                                                aria-label="删除模型"
                                                title="删除模型"
                                                onClick={event => {
                                                    event.stopPropagation();
                                                    removeModelRow(index);
                                                }}
                                            >
                                                <Icon name="trash" size={14} />
                                            </button>
                                        </div>
                                    </div>
                                    {open ? (
                                        <div className="sag-mmodel-body">
                                            <div className="sag-mform-grid">
                                                <Field label="模型 ID">
                                                    <input
                                                        className="sag-input"
                                                        value={model.id}
                                                        onChange={event => setModelField(index, 'id', event.target.value)}
                                                        placeholder="例如 deepseek-chat"
                                                    />
                                                </Field>
                                                <Field label="显示名称">
                                                    <input
                                                        className="sag-input"
                                                        value={model.label}
                                                        onChange={event => setModelField(index, 'label', event.target.value)}
                                                        placeholder="留空则使用模型 ID"
                                                    />
                                                </Field>
                                                <Field label="上下文窗口" hint="支持 1M、128K 或 1048576">
                                                    <input
                                                        className="sag-input"
                                                        value={model.contextWindow}
                                                        onChange={event => setModelField(index, 'contextWindow', event.target.value)}
                                                        placeholder="1M"
                                                    />
                                                </Field>
                                                <Field label="最大输出 token 数" hint="必须小于上下文窗口">
                                                    <input
                                                        className="sag-input"
                                                        value={model.maxOutput}
                                                        onChange={event => setModelField(index, 'maxOutput', event.target.value)}
                                                        placeholder="128K"
                                                    />
                                                </Field>
                                            </div>
                                            <div className="sag-mcaps-row">
                                                <span className="sag-field-label">输入类型</span>
                                                <label className="sag-mcheck">
                                                    <input type="checkbox" checked disabled />
                                                    <span>文本</span>
                                                </label>
                                                <label className="sag-mcheck">
                                                    <input
                                                        type="checkbox"
                                                        checked={!!(model.capabilities && model.capabilities.vision)}
                                                        onChange={event => setModelCapability(index, 'vision', event.target.checked)}
                                                    />
                                                    <span>图片</span>
                                                </label>
                                            </div>
                                            <div className="sag-mreason" data-testid="sag-model-reasoning">
                                                <div className="sag-mreason-head">
                                                    <div className="sag-mreason-title">
                                                        <span className="sag-field-label">推理等级</span>
                                                        <span className="sag-field-hint">开启后可在输入框选择档位，并把对应的 API 参数值发送给模型协议。</span>
                                                    </div>
                                                    <label className="sag-switch sag-mreason-switch" title="开启推理等级">
                                                        <input
                                                            type="checkbox"
                                                            checked={!!(model.reasoning && model.reasoning.enabled)}
                                                            onChange={event => toggleModelReasoning(index, event.target.checked)}
                                                            data-testid="sag-model-reasoning-toggle"
                                                        />
                                                        <span className="sag-switch-track"><i /></span>
                                                    </label>
                                                </div>
                                                {model.reasoning && model.reasoning.enabled ? (
                                                    <div className="sag-mreason-body">
                                                        <div className="sag-mreason-cols">
                                                            <span>档位</span>
                                                            <span>API 参数值</span>
                                                            <span />
                                                        </div>
                                                        {(model.reasoning.levels || []).map((row, rowIndex) => (
                                                            <div
                                                                className="sag-mreason-row"
                                                                key={`${model._key}-reason-${rowIndex}`}
                                                                data-testid="sag-reasoning-row"
                                                            >
                                                                <select
                                                                    className="sag-select"
                                                                    value={row.level}
                                                                    aria-label="推理档位"
                                                                    onChange={event => setReasoningRow(index, rowIndex, 'level', event.target.value)}
                                                                    data-testid="sag-reasoning-level"
                                                                >
                                                                    {REASONING_LEVELS.map(level => (
                                                                        <option key={level} value={level}>{level}</option>
                                                                    ))}
                                                                </select>
                                                                <input
                                                                    className="sag-input"
                                                                    value={row.value}
                                                                    placeholder={row.level}
                                                                    onChange={event => setReasoningRow(index, rowIndex, 'value', event.target.value)}
                                                                    data-testid="sag-reasoning-value"
                                                                />
                                                                <button
                                                                    type="button"
                                                                    className="sag-iconbtn sag-mdanger-icon"
                                                                    aria-label="删除档位"
                                                                    title="删除档位"
                                                                    onClick={() => removeReasoningRow(index, rowIndex)}
                                                                    data-testid="sag-reasoning-remove"
                                                                >
                                                                    <Icon name="trash" size={14} />
                                                                </button>
                                                            </div>
                                                        ))}
                                                        {!(model.reasoning.levels || []).length ? (
                                                            <div className="sag-mreason-empty">还没有档位，点击下方按钮添加。</div>
                                                        ) : null}
                                                        <button
                                                            type="button"
                                                            className="sag-maddmodel sag-maddreason"
                                                            onClick={() => addReasoningLevel(index)}
                                                            data-testid="sag-reasoning-add"
                                                        >
                                                            <Icon name="plus" size={14} />添加档位
                                                        </button>
                                                    </div>
                                                ) : null}
                                            </div>
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}
                    </div>
                )}
                <button type="button" className="sag-maddmodel" onClick={addModelRow} data-testid="sag-model-add">
                    <Icon name="plus" size={14} />添加模型
                </button>
            </div>
        );
    };

    const renderAdvancedSection = () => (
        <div className={`sag-madv${advancedOpen ? ' is-open' : ''}`}>
            <button
                type="button"
                className="sag-madv-toggle"
                onClick={() => setAdvancedOpen(value => !value)}
                aria-expanded={advancedOpen}
            >
                <Icon name={advancedOpen ? 'chevronDown' : 'chevronRight'} size={13} />
                <span>高级设置</span>
                <span className="sag-madv-sub">{isCustomLayout ? '重试策略与启用状态' : 'API 地址、重试策略与启用状态'}</span>
            </button>
            {advancedOpen ? (
                <div className="sag-madv-body" data-testid="sag-advanced-body">
                    {!isCustomLayout && editingId ? (
                        <Field label="显示名称">
                            <input
                                className="sag-input"
                                value={form.label}
                                onChange={event => setField('label', event.target.value)}
                                placeholder={form.id}
                            />
                        </Field>
                    ) : null}
                    {!isCustomLayout ? (
                        <Field
                            label="API 地址"
                            hint={`默认地址：${defaultBaseUrl || '按协议自动拼接'}；留空则使用默认地址。`}
                        >
                            <input
                                className="sag-input"
                                value={form.baseUrl}
                                onChange={event => setField('baseUrl', event.target.value)}
                                placeholder={defaultBaseUrl || ''}
                            />
                        </Field>
                    ) : null}
                    <Field
                        label="重试策略"
                        hint="默认与「仅临时错误」会重试限流、超时和网络错误；「所有错误」还会重试鉴权等非临时错误。"
                    >
                        <select
                            className="sag-select"
                            value={form.retryPolicy || 'default'}
                            onChange={event => setField('retryPolicy', event.target.value)}
                            data-testid="sag-retry-policy"
                        >
                            {RETRY_OPTIONS.map(option => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                        </select>
                    </Field>
                    <Field
                        label="密钥引用名"
                        hint="secretStore 中的键名；留空将按「Provider ID-key」自动生成。"
                    >
                        <input
                            className="sag-input"
                            value={form.apiKeyRef}
                            onChange={event => setField('apiKeyRef', event.target.value)}
                            placeholder={`${form.id || 'provider'}-key`}
                        />
                    </Field>
                    <label className="sag-switch sag-madv-switch">
                        <div className="sag-switch-text">
                            <span className="sag-switch-label">启用此提供商</span>
                            <span className="sag-switch-desc">停用后，其模型不会出现在对话模型列表中。</span>
                        </div>
                        <input
                            type="checkbox"
                            checked={form.enabled !== false}
                            onChange={event => setField('enabled', event.target.checked)}
                        />
                        <span className="sag-switch-track"><i /></span>
                    </label>
                </div>
            ) : null}
        </div>
    );

    // ---------- 渲染：提供商编辑页 ----------
    if (editorOpen) {
        const isEditing = !!editingId;
        const customLayout = isCustomLayout;
        const connectionDisabled = busy !== '' || !canUseConnectionActions();
        const editorTitle = isEditing ? (form.label || form.id) : '添加模型提供商';
        return (
            <div className={`sag-page sag-mpage${embedded ? ' is-embed' : ''}`} data-testid="sag-model-settings" data-embedded={embedded ? 'true' : 'false'}>
                <div className="sag-page-inner sag-mpage-inner">
                    <div className="sag-meditor-top">
                        <button type="button" className="sag-mback" onClick={cancelEditor} data-testid="sag-provider-back">
                            <Icon name="chevronLeft" size={14} />
                            <span>模型</span>
                        </button>
                        <div className="sag-meditor-top-actions">
                            <button
                                type="button"
                                className="sag-btn sag-btn--ghost sag-btn--sm"
                                onClick={handleTest}
                                disabled={connectionDisabled}
                                title={connectionDisabled ? '请先填写 Provider ID 与 API 地址' : '使用当前表单配置测试连接'}
                                data-testid="sag-provider-test"
                            >
                                {busy === 'test' ? '测试中…' : '测试连接'}
                            </button>
                            <button type="button" className="sag-iconbtn" onClick={cancelEditor} aria-label="关闭" title="关闭">
                                <Icon name="close" size={15} />
                            </button>
                        </div>
                    </div>

                    {status ? (
                        <div className={`sag-status is-${status.kind} sag-mstatus`} role="status" data-testid="sag-model-status">{status.text}</div>
                    ) : null}

                    <section className="sag-meditor" data-testid="sag-provider-editor">
                        <div className="sag-meditor-head">
                            <div className="sag-meditor-title-wrap">
                                <h1 className="sag-meditor-title">{editorTitle}</h1>
                                {isEditing ? (
                                    <span className="sag-meditor-id">
                                        <span className={`sag-mprov-dot is-${form.enabled === false ? 'off' : 'ok'}`} />
                                        {form.id}
                                    </span>
                                ) : (
                                    <span className="sag-meditor-id">配置提供商与模型参数</span>
                                )}
                            </div>
                        </div>

                        {!isEditing ? (
                            <div className="sag-mtabs" role="tablist">
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={editorTab === 'catalog'}
                                    className={`sag-mtab${editorTab === 'catalog' ? ' is-active' : ''}`}
                                    onClick={() => handleTabChange('catalog')}
                                    data-testid="sag-tab-catalog"
                                >
                                    第三方模型提供商
                                </button>
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={editorTab === 'custom'}
                                    className={`sag-mtab${editorTab === 'custom' ? ' is-active' : ''}`}
                                    onClick={() => handleTabChange('custom')}
                                    data-testid="sag-tab-custom"
                                >
                                    自定义模型 API
                                </button>
                            </div>
                        ) : null}

                        <div className="sag-meditor-body">
                            <p className="sag-mdesc">
                                {customLayout
                                    ? '使用任意兼容 OpenAI、Anthropic 或 Gemini 协议的服务地址接入自定义提供商。'
                                    : !isEditing
                                        ? '从内置模板中选择 OpenAI、Anthropic、Kimi 等提供商，填入其 API 密钥即可使用。'
                                        : '管理该提供商的 API 密钥、模型列表与高级请求设置。'}
                            </p>

                            {!customLayout && !isEditing ? (
                                <div className="sag-mbasic-grid">
                                    <Field label="模型提供商">
                                        <select
                                            className="sag-select"
                                            value={catalogId}
                                            onChange={event => handleCatalogChange(event.target.value)}
                                            data-testid="sag-catalog-select"
                                        >
                                            {PROVIDER_CATALOG.map(item => (
                                                <option key={item.id} value={item.id}>{item.label}</option>
                                            ))}
                                        </select>
                                    </Field>
                                    <div className="sag-mcatalog-meta">
                                        <span className="sag-badge">{TYPE_LABELS[CATALOG_BY_ID[catalogId] ? CATALOG_BY_ID[catalogId].type : form.type] || form.type}</span>
                                        <span className="sag-muted">{CATALOG_BY_ID[catalogId] ? CATALOG_BY_ID[catalogId].baseUrl : form.baseUrl}</span>
                                    </div>
                                    {renderKeyControl()}
                                </div>
                            ) : null}

                            {customLayout ? (
                                <div className="sag-mform-grid sag-mcustom-grid">
                                    <Field label="Provider ID" hint={isEditing ? 'Provider ID 创建后不可修改' : '字母 / 数字 / 下划线 / 连字符'}>
                                        <input
                                            className="sag-input"
                                            value={form.id}
                                            onChange={event => setField('id', event.target.value)}
                                            placeholder="例如 my-provider"
                                            readOnly={isEditing}
                                            data-testid="sag-provider-id"
                                        />
                                    </Field>
                                    <Field label="显示名称">
                                        <input
                                            className="sag-input"
                                            value={form.label}
                                            onChange={event => setField('label', event.target.value)}
                                            placeholder="例如 My Provider"
                                            data-testid="sag-provider-label"
                                        />
                                    </Field>
                                    <Field label="API 协议">
                                        <select
                                            className="sag-select"
                                            value={form.type}
                                            onChange={event => setField('type', event.target.value)}
                                            data-testid="sag-provider-protocol"
                                        >
                                            {protocolOptions.map(option => (
                                                <option key={option.value} value={option.value}>{option.label}</option>
                                            ))}
                                        </select>
                                    </Field>
                                    <Field label="API 地址" hint="填写服务基础地址，通常以 /v1 结尾">
                                        <input
                                            className="sag-input"
                                            value={form.baseUrl}
                                            onChange={event => setField('baseUrl', event.target.value)}
                                            placeholder="https://api.example.com/v1"
                                            data-testid="sag-provider-url"
                                        />
                                    </Field>
                                    {renderKeyControl()}
                                </div>
                            ) : null}

                            {isEditing && !customLayout ? renderKeyControl() : null}

                            {renderModelsSection()}

                            {renderAdvancedSection()}
                        </div>

                        <div className="sag-meditor-foot">
                            <span className="sag-mfoot-hint">配置保存于本机浏览器；密钥保存在本机 localStorage。</span>
                            <div className="sag-mfoot-btns">
                                <button type="button" className="sag-btn sag-btn--sm" onClick={cancelEditor} data-testid="sag-provider-cancel">
                                    取消
                                </button>
                                <button
                                    type="button"
                                    className="sag-btn sag-btn--primary sag-btn--sm"
                                    onClick={handleSave}
                                    disabled={busy !== ''}
                                    data-testid="sag-provider-save"
                                >
                                    {isEditing ? '保存' : '创建提供商'}
                                </button>
                            </div>
                        </div>
                    </section>
                </div>

                {discoverDialog ? (
                    embedded && typeof document !== 'undefined' && document.querySelector('.sag-root')
                        ? createPortal(renderDiscoverDialog(), document.querySelector('.sag-root'))
                        : renderDiscoverDialog()
                ) : null}
            </div>
        );
    }

    // ---------- 渲染：模型列表页 ----------
    const renderProviderStatus = provider => {
        if (provider.enabled === false) return { dot: 'off', text: '已停用' };
        if (isLocalProviderType(provider.type)) return { dot: 'ok', text: '本地服务' };
        if (provider.apiKeyRef && hasSecret(provider.apiKeyRef)) return { dot: 'ok', text: '已配置' };
        return { dot: 'warn', text: '未配置密钥' };
    };

    return (
        <div className={`sag-page sag-mpage${embedded ? ' is-embed' : ''}`} data-testid="sag-model-settings" data-embedded={embedded ? 'true' : 'false'}>
            <div className="sag-page-inner sag-mpage-inner">
                <div className="sag-mlist-head">
                    <div className="sag-page-head-text">
                        <h1 className="sag-page-title">模型</h1>
                        <p className="sag-page-sub">填入各提供商的 API 密钥即可使用其模型。</p>
                    </div>
                    {!embedded && onBack ? (
                        <div className="sag-page-actions">
                            <button type="button" className="sag-btn sag-btn--sm" onClick={onBack}>
                                <Icon name="chevronLeft" size={13} />返回
                            </button>
                        </div>
                    ) : null}
                </div>

                {status ? (
                    <div className={`sag-status is-${status.kind} sag-mstatus`} role="status" data-testid="sag-model-status">{status.text}</div>
                ) : null}

                <div className="sag-mprov-list">
                    {providers.length === 0 ? (
                        <div className="sag-mprov-empty">
                            <span className="sag-mprov-empty-title">尚未添加模型提供商</span>
                            <span className="sag-page-sub">点击下方按钮选择内置模板，或自定义模型 API。</span>
                        </div>
                    ) : providers.map(provider => {
                        const state = renderProviderStatus(provider);
                        const custom = !CATALOG_BY_ID[provider.id] || provider.type === 'custom-gateway';
                        return (
                            <div key={provider.id} className="sag-mprov" data-testid={`sag-provider-${provider.id}`}>
                                <span className={`sag-mprov-dot is-${state.dot}`} title={state.text} />
                                <div className="sag-mprov-main">
                                    <div className="sag-mprov-name">
                                        <span>{provider.label || provider.id}</span>
                                        {custom ? <span className="sag-badge">自定义</span> : null}
                                        {provider.enabled === false ? <span className="sag-badge">已停用</span> : null}
                                    </div>
                                    <div className="sag-mprov-meta">
                                        {provider.id} · {provider.models ? provider.models.length : 0} 个模型 · {state.text}
                                    </div>
                                </div>
                                <div className="sag-mprov-actions">
                                    <button
                                        type="button"
                                        className="sag-mlinkbtn"
                                        onClick={() => startEdit(provider)}
                                        data-testid={`sag-provider-edit-${provider.id}`}
                                    >
                                        编辑
                                    </button>
                                    <button
                                        type="button"
                                        className="sag-mlinkbtn sag-mlinkbtn--danger"
                                        onClick={() => handleDelete(provider)}
                                        data-testid={`sag-provider-delete-${provider.id}`}
                                    >
                                        {confirmDeleteId === provider.id ? '确认删除' : '删除'}
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>

                <button type="button" className="sag-madd" onClick={openCreate} data-testid="sag-provider-new">
                    <Icon name="plus" size={15} />
                    <span>添加模型提供商</span>
                </button>

                <div className="sag-mroute">
                    <div className="sag-mroute-label">
                        <span>默认模型</span>
                        <em>新对话默认使用</em>
                    </div>
                    <select
                        className="sag-select sag-mroute-select"
                        value={routing.default || ''}
                        onChange={event => handleRoutingChange('default', event.target.value)}
                        data-testid="sag-default-model"
                    >
                        <option value="">未设置</option>
                        {models.map(model => (
                            <option key={model.ref} value={model.ref}>
                                {model.ref} · {formatTokenLimit(model.contextWindow) || model.contextWindow} ctx
                            </option>
                        ))}
                    </select>
                </div>

                <details className="sag-mdetails">
                    <summary>
                        <span className="sag-mdetails-title">
                            <Icon name="layers" size={13} />
                            Fallback 与 Token 用量
                        </span>
                        <Icon name="chevronDown" size={13} className="sag-mdetails-chevron" />
                    </summary>
                    <div className="sag-mdetails-body">
                        <Field label="Fallback 列表" hint="多个模型用逗号分隔，例如 openai/gpt-4o-mini, ollama/qwen2.5">
                            <input
                                className="sag-input"
                                value={fallbackText}
                                onChange={event => setFallbackText(event.target.value)}
                                onBlur={event => handleFallbackChange(event.target.value)}
                                placeholder="可留空"
                            />
                        </Field>
                        <div className="sag-musage-head">
                            <span className="sag-card-title">Token 用量</span>
                            <button type="button" className="sag-btn sag-btn--ghost sag-btn--sm" onClick={() => refresh(stack)}>
                                <Icon name="refresh" size={13} />刷新
                            </button>
                        </div>
                        {usage ? (
                            <>
                                <div className="sag-usage-row">
                                    {[
                                        { key: 'task', label: '本任务' },
                                        { key: 'session', label: '本会话' },
                                        { key: 'day', label: '今日' }
                                    ].map(item => {
                                        const value = usage[item.key] || {};
                                        return (
                                            <div key={item.key} className="sag-usage-item">
                                                <span>{item.label}</span>
                                                <strong>{(value.totalTokens || 0).toLocaleString()} tokens</strong>
                                                <span className="sag-muted">
                                                    入 {(value.inputTokens || 0).toLocaleString()} · 出 {(value.outputTokens || 0).toLocaleString()}
                                                    {' · '}{value.requests || 0} 次
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>
                                {Object.keys(usage.byModel || {}).length > 0 ? (
                                    <div className="sag-musage-models">
                                        {Object.entries(usage.byModel).map(([model, value]) => (
                                            <div key={model} className="sag-musage-model-row">
                                                <span className="sag-musage-model-name">{model}</span>
                                                <span className="sag-muted sag-musage-model-meta">
                                                    {(value.totalTokens || 0).toLocaleString()} tokens · {value.requests || 0} 次
                                                    {value.pricedRequests > 0
                                                        ? ` · ${value.currency || 'USD'} ${Number(value.cost || 0).toFixed(4)}`
                                                        : ' · 未配置价格'}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                ) : null}
                            </>
                        ) : (
                            <div className="sag-empty">暂无请求记录。发起一次对话后这里会显示真实 usage。</div>
                        )}
                    </div>
                </details>

                <div className="sag-mfoot-note">
                    配置保存在本机浏览器
                    {providers.length ? ` · ${providers.length} 个提供商` : ''}
                    {savedAt ? ` · 更新于 ${formatTime(savedAt)}` : ''}
                </div>
            </div>
        </div>
    );

    function renderDiscoverDialog() {
        if (!discoverDialog) return null;
        const query = discoverDialog.query.trim().toLowerCase();
        const filtered = discoverDialog.items.filter(item => !query || item.id.toLowerCase().includes(query));
        const visibleChecked = filtered.length > 0 && filtered.every(item => item.checked);
        const selectedCount = discoverDialog.items.filter(item => item.checked).length;
        const toggleVisible = () => {
            const visibleIds = new Set(filtered.map(item => item.id));
            updateDiscoverDialog(current => ({
                items: current.items.map(item => (
                    visibleIds.has(item.id) ? { ...item, checked: !visibleChecked } : item
                ))
            }));
        };
        return (
            <div className="sag-modal" role="dialog" aria-modal="true" aria-label="选择模型" onMouseDown={event => {
                if (event.target === event.currentTarget) setDiscoverDialog(null);
            }}>
                <div className="sag-modal-card sag-mdiscover-card" onMouseDown={event => event.stopPropagation()}>
                    <div className="sag-mdiscover-head">
                        <span className="sag-mdiscover-title">选择模型</span>
                        <button type="button" className="sag-iconbtn" onClick={() => setDiscoverDialog(null)} aria-label="关闭">
                            <Icon name="close" size={15} />
                        </button>
                    </div>
                    <div className="sag-mdiscover-search">
                        <Icon name="search" size={14} />
                        <input
                            className="sag-mdiscover-input"
                            value={discoverDialog.query}
                            onChange={event => updateDiscoverDialog(() => ({ query: event.target.value }))}
                            placeholder="搜索模型 ID"
                            autoFocus
                            data-testid="sag-discover-search"
                        />
                    </div>
                    <div className="sag-mdiscover-bar">
                        <span>已选择 {selectedCount} / {discoverDialog.items.length}</span>
                        <button
                            type="button"
                            className="sag-mlinkbtn"
                            onClick={toggleVisible}
                            disabled={filtered.length === 0}
                            data-testid="sag-discover-toggle-all"
                        >
                            {visibleChecked ? '取消全选' : '全选'}
                        </button>
                    </div>
                    <div className="sag-mdiscover-list">
                        {filtered.length === 0 ? (
                            <div className="sag-mdiscover-empty">没有匹配的模型</div>
                        ) : filtered.map(item => (
                            <label key={item.id} className="sag-mdiscover-row">
                                <input
                                    type="checkbox"
                                    checked={!!item.checked}
                                    onChange={event => {
                                        const checked = event.target.checked;
                                        updateDiscoverDialog(current => ({
                                            items: current.items.map(row => (row.id === item.id ? { ...row, checked } : row))
                                        }));
                                    }}
                                />
                                <span className="sag-mdiscover-model">{item.id}</span>
                            </label>
                        ))}
                    </div>
                    <div className="sag-mdiscover-foot">
                        <span className="sag-mdiscover-hint">更新后将替换当前模型列表，同名模型的参数会保留。</span>
                        <div className="sag-mdiscover-actions">
                            <button type="button" className="sag-btn sag-btn--sm" onClick={() => setDiscoverDialog(null)}>
                                取消
                            </button>
                            <button
                                type="button"
                                className="sag-btn sag-btn--primary sag-btn--sm"
                                onClick={applyDiscoverSelection}
                                data-testid="sag-discover-apply"
                            >
                                更新列表
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        );
    }
}