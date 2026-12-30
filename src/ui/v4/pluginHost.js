/**
 * SKY Agent v4 — 第三方插件宿主桥与工具同步（R46）
 * ---------------------------------------------------------------------------
 * - Electron 桌面版：通过 window.skyAgentHost.invoke 调用主进程 plugin-manager
 *   （plugin:list / plugin:install / plugin:set-enabled / plugin:remove / plugin:invoke）
 * - 普通浏览器：没有本地文件系统与 Node 运行时，安装 / 启停返回明确的
 *   E_PLUGIN_HOST_UNAVAILABLE 错误，不伪造成功
 * - 工具同步：把宿主返回的已启用插件工具注册成 plugin.* 能力，供 Agent 工具循环调用；
 *   停用 / 卸载插件时对应能力会被移除
 */
import {
    loadInstalledPlugins,
    saveInstalledPlugins
} from './pluginSettings.js';

const HOST_UNAVAILABLE = Object.freeze({
    code: 'E_PLUGIN_HOST_UNAVAILABLE',
    message: '第三方插件安装与运行需要 SKYEditor 桌面版（Electron）。当前浏览器环境无法访问本地文件系统与 Node 运行时，无法下载、加载或执行第三方插件。'
});

const getInvoke = () => {
    if (typeof window === 'undefined') return null;
    const host = window.skyAgentHost;
    if (!host || typeof host.invoke !== 'function') return null;
    return (channel, payload) => host.invoke(channel, payload);
};

export function isPluginHostAvailable() {
    return !!getInvoke();
}

const callHost = async (channel, payload) => {
    const invoke = getInvoke();
    if (!invoke) return {ok: false, error: {...HOST_UNAVAILABLE}};
    try {
        const response = await invoke(channel, payload || {});
        if (!response || typeof response !== 'object') {
            return {
                ok: false,
                error: {code: 'E_PLUGIN_HOST_BAD_RESPONSE', message: '插件宿主返回了无法识别的数据'}
            };
        }
        return response;
    } catch (error) {
        return {
            ok: false,
            error: {
                code: 'E_PLUGIN_HOST_ERROR',
                message: `插件宿主调用失败：${error && error.message ? error.message : String(error)}`
            }
        };
    }
};

/**
 * 从宿主读取已安装插件并同步到本地展示缓存。
 * 浏览器（无宿主）时保持本地缓存原样，供界面展示（R45 兼容）。
 */
export async function listHostPlugins() {
    if (!isPluginHostAvailable()) {
        return {ok: true, plugins: loadInstalledPlugins(), hostAvailable: false};
    }
    const response = await callHost('plugin:list', {});
    if (!response.ok) return {...response, hostAvailable: true};
    const plugins = saveInstalledPlugins(Array.isArray(response.plugins) ? response.plugins : []);
    return {ok: true, plugins, hostAvailable: true};
}

/**
 * 安装插件（真实下载 / 复制 / 校验 / 加载由主进程完成）
 * @param {{input: string, registry?: string}} params
 */
export async function installHostPlugin({input, registry} = {}) {
    if (!isPluginHostAvailable()) return {ok: false, error: {...HOST_UNAVAILABLE}};
    const response = await callHost('plugin:install', {input, registry});
    if (!response.ok) return response;
    const plugins = saveInstalledPlugins(Array.isArray(response.plugins) ? response.plugins : []);
    const sync = await syncPluginCapabilities();
    return {...response, plugins, toolSync: sync};
}

export async function setHostPluginEnabled(name, enabled) {
    if (!isPluginHostAvailable()) return {ok: false, error: {...HOST_UNAVAILABLE}};
    const response = await callHost('plugin:set-enabled', {name, enabled: !!enabled});
    if (!response.ok) return response;
    const plugins = saveInstalledPlugins(Array.isArray(response.plugins) ? response.plugins : []);
    const sync = await syncPluginCapabilities();
    return {...response, plugins, toolSync: sync};
}

export async function removeHostPlugin(name) {
    if (!isPluginHostAvailable()) return {ok: false, error: {...HOST_UNAVAILABLE}};
    const response = await callHost('plugin:remove', {name});
    if (!response.ok) return response;
    const plugins = saveInstalledPlugins(Array.isArray(response.plugins) ? response.plugins : []);
    const sync = await syncPluginCapabilities();
    return {...response, plugins, toolSync: sync};
}

/* ── 将宿主插件工具同步为 Kernel 能力（plugin.*） ───────────── */

/** @type {Map<string, string>} capabilityId -> pluginName */
const registeredPluginCapabilities = new Map();
let syncChain = Promise.resolve();

const getKernel = kernel => kernel || (typeof window !== 'undefined' ? window.__SKY_AGENT_V3__ : null);

const clearPluginCapabilities = registry => {
    for (const id of Array.from(registeredPluginCapabilities.keys())) {
        try { registry.unregister(id); } catch (error) { /* 忽略单条移除失败 */ }
    }
    registeredPluginCapabilities.clear();
};

const registerPluginTools = (registry, plugins) => {
    const registered = [];
    const failures = [];
    for (const plugin of plugins) {
        if (!plugin || plugin.enabled === false || plugin.error) continue;
        const tools = Array.isArray(plugin.tools) ? plugin.tools : [];
        for (const tool of tools) {
            if (!tool || !tool.name || !tool.slug) continue;
            const id = `plugin.${tool.slug}`;
            if (registeredPluginCapabilities.has(id)) continue;
            const pluginTitle = plugin.title || plugin.name;
            const descriptor = {
                id,
                domain: 'plugin',
                title: `${pluginTitle} · ${tool.name}`.slice(0, 100),
                description: `DSH 插件「${pluginTitle}」提供的工具 ${tool.name}：${tool.description || '（无描述）'}`,
                inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object'
                    ? tool.inputSchema
                    : {type: 'object', properties: {}},
                outputSchema: {},
                risk: 'read',
                requiresConfirm: false,
                handler: async (input, ctx = {}) => {
                    const response = await callHost('plugin:invoke', {
                        name: plugin.name,
                        tool: tool.name,
                        args: input || {},
                        sessionId: ctx.sessionId || '',
                        toolCallId: ctx.toolCallId || ''
                    });
                    if (!response || !response.ok) {
                        return {
                            ok: false,
                            error: (response && response.error) || {
                                code: 'E_PLUGIN_TOOL_FAILED',
                                message: `插件工具 ${tool.name} 执行失败`
                            }
                        };
                    }
                    return {
                        ok: true,
                        data: {
                            value: response.value === undefined ? null : response.value,
                            ...(response.text ? {text: response.text} : {})
                        }
                    };
                }
            };
            try {
                registry.register(descriptor);
                registeredPluginCapabilities.set(id, plugin.name);
                registered.push(id);
            } catch (error) {
                failures.push({
                    plugin: plugin.name,
                    tool: tool.name,
                    message: error && error.message ? error.message : String(error)
                });
            }
        }
    }
    return {registered, failures};
};

async function doSyncPluginCapabilities(kernelOverride) {
    const kernel = getKernel(kernelOverride);
    if (!kernel || !kernel.registry || typeof kernel.registry.register !== 'function') {
        return {ok: false, error: {code: 'E_PLUGIN_KERNEL_UNAVAILABLE', message: 'Agent 内核尚未初始化，无法同步插件工具'}};
    }
    const registry = kernel.registry;
    if (!isPluginHostAvailable()) {
        // 浏览器环境：没有宿主可执行插件工具；清掉可能残留的注册（刷新后本为空）
        if (registeredPluginCapabilities.size) clearPluginCapabilities(registry);
        return {ok: true, tools: 0, registered: [], failures: [], hostAvailable: false};
    }
    // 先获取清单；成功后一次性替换，清单请求失败时保留旧工具
    const response = await callHost('plugin:list', {});
    if (!response.ok) {
        return {ok: false, error: response.error || {code: 'E_PLUGIN_LIST_FAILED', message: '读取插件列表失败'}};
    }
    const plugins = saveInstalledPlugins(Array.isArray(response.plugins) ? response.plugins : []);
    clearPluginCapabilities(registry);
    const {registered, failures} = registerPluginTools(registry, plugins);
    return {
        ok: true,
        tools: registered.length,
        registered,
        failures,
        hostAvailable: true
    };
}

/**
 * 同步插件工具到 Agent Kernel；多次调用串行执行，避免并发注册冲突。
 */
export function syncPluginCapabilities(kernelOverride) {
    const run = syncChain.then(() => doSyncPluginCapabilities(kernelOverride));
    syncChain = run.catch(() => {});
    return run;
}

/** 仅测试用：读取当前已注册的插件能力 id 列表 */
export function getRegisteredPluginCapabilities() {
    return Array.from(registeredPluginCapabilities.keys());
}