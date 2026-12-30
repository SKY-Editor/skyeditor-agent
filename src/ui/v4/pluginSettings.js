/**
 * SKY Agent v4 UI — 插件页本地设置与安装输入校验（R45 / R46）
 *
 * 负责配置持久化、输入校验与已安装插件清单的规范化；
 * R46 接入宿主侧第三方插件管理（Electron 主进程 plugin-manager）后，
 * 已安装清单可包含工具摘要、加载错误与警告，由 pluginHost.js 与宿主同步。
 */

export const PLUGIN_SETTINGS_KEY = 'sky-agent-plugin-settings-v1';
export const INSTALLED_PLUGINS_KEY = 'sky-agent-installed-plugins-v1';

export const PLUGIN_LIMITS = Object.freeze({
    loopMaxSteps: Object.freeze({ min: 1, max: 256 }),
    toolRepeatLimit: Object.freeze({ min: 1, max: 10 })
});

export const DEFAULT_PLUGIN_SETTINGS = Object.freeze({
    loopMaxSteps: 64,
    toolRepeatLimit: 2,
    autoNameSessions: true
});

function resolveStorage(storage) {
    if (storage) return storage;
    try {
        if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (e) { /* 隐私模式忽略 */ }
    return null;
}

function clampInt(value, fallback, min, max) {
    if (value === null || value === undefined || value === '') return fallback;
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
}

export function normalizeLoopMaxSteps(value) {
    const {min, max} = PLUGIN_LIMITS.loopMaxSteps;
    return clampInt(value, DEFAULT_PLUGIN_SETTINGS.loopMaxSteps, min, max);
}

export function normalizeToolRepeatLimit(value) {
    const {min, max} = PLUGIN_LIMITS.toolRepeatLimit;
    return clampInt(value, DEFAULT_PLUGIN_SETTINGS.toolRepeatLimit, min, max);
}

export function normalizePluginSettings(input) {
    const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    return {
        loopMaxSteps: normalizeLoopMaxSteps(src.loopMaxSteps),
        toolRepeatLimit: normalizeToolRepeatLimit(src.toolRepeatLimit),
        autoNameSessions: src.autoNameSessions !== false
    };
}

export function loadPluginSettings(storage) {
    const store = resolveStorage(storage);
    if (!store) return {...DEFAULT_PLUGIN_SETTINGS};
    try {
        const raw = store.getItem(PLUGIN_SETTINGS_KEY);
        if (!raw) return {...DEFAULT_PLUGIN_SETTINGS};
        return normalizePluginSettings(JSON.parse(raw));
    } catch (e) {
        return {...DEFAULT_PLUGIN_SETTINGS};
    }
}

export function savePluginSettings(patch, storage) {
    const store = resolveStorage(storage);
    const current = loadPluginSettings(store);
    const next = normalizePluginSettings({
        ...current,
        ...(patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {})
    });
    if (store) {
        try { store.setItem(PLUGIN_SETTINGS_KEY, JSON.stringify(next)); } catch (e) { /* 忽略写入失败 */ }
    }
    return next;
}

/* ── 已安装第三方插件清单（宿主 plugin:list 快照；浏览器无宿主时仅作本地展示） ── */

function normalizePluginTools(input) {
    if (!Array.isArray(input)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of input) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const name = String(raw.name || '').trim().slice(0, 120);
        const slug = String(raw.slug || '').trim().slice(0, 80);
        if (!name || !slug || seen.has(name)) continue;
        seen.add(name);
        out.push({
            name,
            slug,
            description: String(raw.description || '').trim().slice(0, 600),
            inputSchema: raw.inputSchema && typeof raw.inputSchema === 'object' && !Array.isArray(raw.inputSchema)
                ? raw.inputSchema
                : {type: 'object', properties: {}}
        });
    }
    return out;
}

function normalizePluginSkills(input) {
    if (!Array.isArray(input)) return [];
    return input
        .filter(item => item && typeof item === 'object' && !Array.isArray(item) && String(item.name || '').trim())
        .slice(0, 40)
        .map(item => ({
            name: String(item.name).trim().slice(0, 80),
            description: String(item.description || '').trim().slice(0, 400)
        }));
}

export function normalizeInstalledPlugins(input) {
    if (!Array.isArray(input)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of input) {
        const item = typeof raw === 'string' ? {name: raw} : raw;
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const name = String(item.name || item.id || '').trim().slice(0, 120);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const tools = normalizePluginTools(item.tools);
        out.push({
            name,
            title: String(item.title || name).trim().slice(0, 80) || name,
            description: String(item.description || '').trim().slice(0, 240),
            version: String(item.version || '').trim().slice(0, 32),
            source: String(item.source || '').trim().slice(0, 260),
            sourceKind: String(item.sourceKind || '').trim().slice(0, 16),
            enabled: item.enabled !== false,
            installedAt: Number.isFinite(Number(item.installedAt)) ? Number(item.installedAt) : 0,
            tools,
            skills: normalizePluginSkills(item.skills),
            error: String(item.error || '').trim().slice(0, 400),
            warnings: Array.isArray(item.warnings)
                ? item.warnings.map(w => String(w || '').trim()).filter(Boolean).slice(0, 12).map(w => w.slice(0, 300))
                : []
        });
    }
    return out;
}

export function loadInstalledPlugins(storage) {
    const store = resolveStorage(storage);
    if (!store) return [];
    try {
        const raw = store.getItem(INSTALLED_PLUGINS_KEY);
        if (!raw) return [];
        return normalizeInstalledPlugins(JSON.parse(raw));
    } catch (e) {
        return [];
    }
}

export function saveInstalledPlugins(list, storage) {
    const store = resolveStorage(storage);
    const next = normalizeInstalledPlugins(list);
    if (store) {
        try { store.setItem(INSTALLED_PLUGINS_KEY, JSON.stringify(next)); } catch (e) { /* ignore */ }
    }
    return next;
}

export function setInstalledPluginEnabled(name, enabled, storage) {
    const target = String(name || '').trim();
    if (!target) return loadInstalledPlugins(storage);
    const list = loadInstalledPlugins(storage).map(item => (
        item.name === target ? {...item, enabled: !!enabled} : item
    ));
    return saveInstalledPlugins(list, storage);
}

/* ── 安装输入识别 ───────────────────────────────────────── */

const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const NPM_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GITHUB_URL_RE = /^https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?(?:\.git)?(?:[?#].*)?$/i;
const GIT_SSH_RE = /^git@github\.com:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/i;
const GITHUB_SHORT_RE = /^(?:github:)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:#[^\s]*)?$/i;
const LOCAL_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\.{1,2}[\\/]|\/|~[\\/])/;

function isNpmSpec(raw) {
    let name = raw;
    let version = '';
    if (raw.startsWith('@')) {
        const slash = raw.indexOf('/');
        if (slash < 0) return false;
        const at = raw.indexOf('@', slash);
        if (at > 0) {
            name = raw.slice(0, at);
            version = raw.slice(at + 1);
            if (!version) return false;
        }
    } else {
        const at = raw.indexOf('@');
        if (at > 0) {
            name = raw.slice(0, at);
            version = raw.slice(at + 1);
            if (!version) return false;
        }
    }
    if (!NPM_NAME_RE.test(name)) return false;
    if (version && !NPM_VERSION_RE.test(version)) return false;
    return true;
}

/**
 * 识别安装输入类型：npm 包名 / GitHub 仓库 / 本地目录
 * @param {string} value
 * @returns {{ok: boolean, kind?: 'npm'|'github'|'local', value?: string, reason?: string, message?: string}}
 */
export function validatePluginInstallInput(value) {
    const raw = String(value === null || value === undefined ? '' : value).trim();
    if (!raw) {
        return {ok: false, reason: 'empty', message: '请输入 npm 包名、GitHub 仓库地址或本地目录路径'};
    }
    if (raw.length > 500) {
        return {ok: false, reason: 'invalid', message: '插件来源过长，请控制在 500 个字符以内'};
    }
    if (LOCAL_PATH_RE.test(raw)) {
        return {ok: true, kind: 'local', value: raw};
    }
    if (GITHUB_URL_RE.test(raw) || GIT_SSH_RE.test(raw)) {
        return {ok: true, kind: 'github', value: raw};
    }
    if (/^github:/i.test(raw) && GITHUB_SHORT_RE.test(raw)) {
        return {ok: true, kind: 'github', value: raw};
    }
    if (isNpmSpec(raw)) {
        return {ok: true, kind: 'npm', value: raw};
    }
    if (!raw.startsWith('@') && GITHUB_SHORT_RE.test(raw)) {
        return {ok: true, kind: 'github', value: raw};
    }
    return {ok: false, reason: 'invalid', message: '请输入有效的 npm 包名、GitHub 仓库地址或本地目录路径'};
}