/**
 * 会话后台运行注册表（模块级）
 *
 * 生成任务不绑定 React 生命周期：切换会话、切换 Agent 页面甚至关闭再打开 Agent 窗口，
 * 运行中的 runtime.chat 循环仍继续执行并更新本注册表中的 messages；
 * 当前挂载的 useV3Sessions 通过订阅把活跃会话的实时状态同步到 UI。
 */

const runs = new Map();
const listeners = new Set();

const emit = (type, sessionId, run) => {
    listeners.forEach(listener => {
        try {
            listener({type, sessionId, run});
        } catch (e) {
            // 单个订阅者异常不影响后台运行
        }
    });
};

export const subscribeSessionRuns = listener => {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

export const getSessionRun = sessionId => (sessionId ? runs.get(sessionId) || null : null);
export const hasSessionRun = sessionId => !!(sessionId && runs.has(sessionId));
export const listRunningSessionIds = () => Array.from(runs.keys());

export const startSessionRun = (sessionId, {messages = [], controller, activity, stats = null} = {}) => {
    if (!sessionId || runs.has(sessionId)) return null;
    const run = {
        sessionId,
        controller: controller || new AbortController(),
        messages: Array.isArray(messages) ? messages.slice() : [],
        busy: true,
        error: null,
        notice: '',
        usage: null,
        stats: stats || null,
        // R17：实时工作阶段（thinking / reasoning / generating / tool / after-tool），供线程与输入框展示持续旋转的“正在工作”状态
        activity: activity || null,
        startedAt: Date.now(),
        endedAt: 0,
        deleted: false,
        promise: null
    };
    runs.set(sessionId, run);
    emit('start', sessionId, run);
    return run;
};

export const updateSessionRun = (sessionId, updater) => {
    const run = runs.get(sessionId);
    if (!run) return null;
    try {
        if (typeof updater === 'function') updater(run);
        else if (updater && typeof updater === 'object') Object.assign(run, updater);
    } catch (e) {
        // ignore updater errors
    }
    emit('update', sessionId, run);
    return run;
};

export const finishSessionRun = (sessionId, patch = {}) => {
    const run = runs.get(sessionId);
    if (!run) return null;
    if (patch && typeof patch === 'object') {
        try { Object.assign(run, patch); } catch (e) { /* ignore */ }
    }
    run.busy = false;
    run.endedAt = Date.now();
    // 先移除再广播，保证 listRunningSessionIds() 在 end 回调中已不含该会话
    runs.delete(sessionId);
    emit('end', sessionId, run);
    return run;
};