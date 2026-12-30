/**
 * editor.* —— 编辑器功能 / 设置动作目录与执行（由编辑器侧注册表提供）
 *
 * 用途：
 *   - editor.listActions：Agent 查询编辑器真实可用的设置项与功能入口（含当前值、可选项、
 *     设置窗口定位 tab/anchor），用于回答“如何切换主题色”这类问题并生成功能卡片；
 *   - editor.invoke：执行某个已注册的编辑器动作（设置类动作会真正修改设置并持久化）；
 *   - editor.openSettings：打开设置窗口并定位到指定 tab / anchor（“在设置中打开”按钮）。
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';

const getEditorApi = (ctx, method) => {
    const host = ctx && ctx.host;
    if (!host || !host.editor || typeof host.editor[method] !== 'function') {
        throw new AgentError(
            ERROR_CODES.HOST_UNAVAILABLE,
            `当前宿主没有接入编辑器 API，无法调用 editor.${method}`,
            {capability: `editor.${method}`}
        );
    }
    return host.editor[method];
};

export const editorListActions = {
    id: 'editor.listActions',
    domain: 'editor',
    title: '查询编辑器功能与设置',
    description: '查询编辑器 API 功能目录（返回可执行的功能/设置项 id、名称、说明、控件类型、可选项、当前值，以及设置窗口定位 settings.tab / settings.anchor）。回答“如何切换主题色/怎么改设置/某功能在哪”或输出功能卡片前先调用本工具。query 请用 1–3 个核心名词关键词（如“语言”“主题色”“默认启动页”“快捷键”），不要传整句口语；结果按相关度从高到低排序，优先取最匹配的一条，除非用户明确要求多个功能，否则不要输出多张卡片或多个按钮。拿到精确匹配或完成本次修改后，直接输出单张 skycard 并立即结束：卡片前最多 1 句简短说明，卡片后禁止再输出任何文字、思考、客套话、追问或继续调用工具。',
    inputSchema: {
        type: 'object',
        properties: {
            query: {type: 'string', description: '可选：用 1–3 个核心名词关键词过滤（支持空格分隔多个词，如“语言”“主题色 深色”“默认启动页”），支持常见口语化说法与同义词'},
            category: {type: 'string', description: '可选：按分类过滤，如“外观 / 主题”“外观 / 布局”“通用”“高级功能”“功能入口”“运行控制”（支持部分匹配，如“外观”）'}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['actions', 'total'],
        properties: {
            actions: {type: 'array'},
            total: {type: 'integer', minimum: 0}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const listActions = getEditorApi(ctx, 'listActions');
        const data = await listActions({
            query: (input && input.query) || '',
            category: (input && input.category) || ''
        });
        const actions = Array.isArray(data && data.actions) ? data.actions : [];
        return {
            ok: true,
            data: {
                actions,
                total: typeof (data && data.total) === 'number' ? data.total : actions.length
            }
        };
    }
};

export const editorInvoke = {
    id: 'editor.invoke',
    domain: 'editor',
    title: '执行编辑器功能/修改设置',
    description: '执行 editor.listActions 中已注册的编辑器动作：设置类动作（settings.*）会真正修改并保存设置，功能类动作（editor.* / project.*）会打开对应窗口或执行对应操作。params 常用 {value: 目标值}；设置类动作也可由功能卡片按钮代替模型直接调用。',
    inputSchema: {
        type: 'object',
        properties: {
            actionId: {type: 'string', description: 'editor.listActions 返回的动作 id'},
            params: {type: 'object', description: '传给动作的参数，设置类通常为 {value: 目标值}'}
        },
        required: ['actionId'],
        additionalProperties: false
    },
    outputSchema: {type: 'object'},
    risk: 'write',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const invoke = getEditorApi(ctx, 'invoke');
        const actionId = input && input.actionId;
        if (!actionId) {
            throw new AgentError(ERROR_CODES.INPUT_INVALID, '缺少 actionId', {capability: 'editor.invoke'});
        }
        const result = await invoke(actionId, (input && input.params) || {});
        if (!result || result.ok === false) {
            const message = (result && result.error) || `编辑器动作执行失败：${actionId}`;
            const code = /未注册/.test(message)
                ? ERROR_CODES.EDITOR_ACTION_NOT_FOUND
                : ERROR_CODES.EDITOR_ACTION_FAILED;
            throw new AgentError(code, message, {actionId});
        }
        return {ok: true, data: result};
    }
};

export const editorOpenSettings = {
    id: 'editor.openSettings',
    domain: 'editor',
    title: '打开设置并定位',
    description: '打开 SKYEditor 设置窗口并切换到指定 tab，可选 anchor 会在页面内滚动并高亮对应设置项。可用 tab：account（账号）、about（关于）、advanced（General / 通用）、desktop（桌面设置）、language（语言）、keyboard（快捷键）、theme（主题）、layout（布局）、wallpaper（壁纸）、font（字体）、loading（加载动画）、sky-appearance（SKYEditor 外观）、advanced-features（高级功能）、cloud-server（云变量服务器）。',
    inputSchema: {
        type: 'object',
        properties: {
            tab: {type: 'string', description: '设置页 tab id，如 theme / layout / language / keyboard / wallpaper / advanced-features'},
            anchor: {type: 'string', description: '可选：设置项锚点，如 theme-accent / layout-startup-page / layout-window-buttons'}
        },
        additionalProperties: false
    },
    outputSchema: {type: 'object'},
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const openSettings = getEditorApi(ctx, 'openSettings');
        const result = await openSettings({
            tab: (input && input.tab) || 'settings',
            anchor: (input && input.anchor) || ''
        });
        if (!result || result.ok === false) {
            throw new AgentError(
                ERROR_CODES.EDITOR_ACTION_FAILED,
                (result && result.error) || '打开设置窗口失败',
                {capability: 'editor.openSettings'}
            );
        }
        return {ok: true, data: result};
    }
};

export const EDITOR_CAPABILITIES = Object.freeze([
    editorListActions,
    editorInvoke,
    editorOpenSettings
]);