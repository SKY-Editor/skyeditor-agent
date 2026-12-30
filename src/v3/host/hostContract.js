/**
 * Host Adapter 契约
 * ---------------------------------------------------------------------------
 * Editor API（能力层）不直接 import scratch-vm / Blockly / Redux，
 * 所有编辑器数据都通过 Host 注入。这样同一套能力可以跑在：
 *   - Electron 编辑器（真实 vm + 文件管理器 + Git）
 *   - 浏览器本地服务器（window.vm）
 *   - 单元测试（stub host）
 *
 * R0 只要求三个只读入口：project / runtime / workspace。
 * 后续域按同一形状扩展，不在能力实现里写 `window.vm`。
 * ---------------------------------------------------------------------------
 */

/**
 * @typedef {object} HostAdapter
 * @property {{getOverview: () => Promise<object>|object, getRevision?: () => number}} project
 * @property {{getFps: () => Promise<number>|number}} runtime
 * @property {{getTree: () => Promise<object>|object}} workspace
 */

/**
 * 校验 Host 是否具备 R0 所需的最小能力
 * @param {HostAdapter} host
 * @returns {HostAdapter}
 */
export const assertHost = host => {
    if (!host || typeof host !== 'object') {
        const error = new Error('HostAdapter 未注入');
        error.code = 'E_HOST_UNAVAILABLE';
        throw error;
    }
    const required = [
        ['project', 'getOverview'],
        ['runtime', 'getFps'],
        ['workspace', 'getTree']
    ];
    required.forEach(([namespace, method]) => {
        if (!host[namespace] || typeof host[namespace][method] !== 'function') {
            const error = new Error(`HostAdapter 缺少 ${namespace}.${method}`);
            error.code = 'E_HOST_UNAVAILABLE';
            error.details = {namespace, method};
            throw error;
        }
    });
    return host;
};

/**
 * 测试 / 未接入宿主时使用的空实现。
 * 注意：这是“明确不可用”，不是伪造数据；能力会返回 hostAvailable: false。
 * @returns {HostAdapter}
 */
export const createStubHost = () => ({
    project: {
        getOverview: () => ({
            available: false,
            name: '',
            targetCount: 0,
            stageCount: 1,
            blockCount: 0,
            spriteCount: 0
        }),
        listTargets: () => ({available: false, targets: []}),
        getTarget: () => null,
        getVariables: () => ({available: false, variables: [], lists: []}),
        getStage: () => ({available: false}),
        getExtensions: () => ({available: false, extensions: []}),
        getRevision: () => 0
    },
    editor: {
        listActions: () => ({actions: [], total: 0}),
        getAction: () => null,
        invoke: async id => ({ok: false, error: `当前宿主未接入编辑器 API，无法执行动作：${id}`}),
        openSettings: () => ({ok: false, error: '当前宿主未接入设置定位能力'})
    },
    runtime: {
        getFps: () => 0
    },
    workspace: {
        getTree: () => ({id: 'sky-workspace', name: '工作区', children: []})
    }
});
