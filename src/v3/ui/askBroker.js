/**
 * SKY Agent v3 — 询问等待桥（R18）
 * ---------------------------------------------------------------------------
 * ui.ask 工具在进入 handler 后挂起等待前端询问卡片提交 / 取消；
 * 前端通过 runtime.resolveAsk -> resolvePendingAsk 唤醒对应等待。
 * 每个挂起项用 `${sessionId}::${toolCallId}` 作为 key，避免不同会话相互干扰。
 */

const pending = new Map();

const makeKey = (sessionId, toolCallId) => `${sessionId || ''}::${toolCallId || ''}`;

/**
 * @param {{sessionId?: string, toolCallId?: string, signal?: AbortSignal}} options
 * @returns {Promise<{cancelled: boolean, aborted: boolean, answers: Array}>}
 */
export const waitForAsk = ({sessionId = '', toolCallId = '', signal} = {}) => new Promise(resolve => {
    const key = makeKey(sessionId, toolCallId);
    const entry = {
        key,
        sessionId: sessionId || '',
        toolCallId: toolCallId || '',
        startedAt: Date.now(),
        resolve: null,
        cleanup: null
    };
    const finish = outcome => {
        if (pending.get(key) === entry) pending.delete(key);
        if (entry.cleanup) {
            const cleanup = entry.cleanup;
            entry.cleanup = null;
            cleanup();
        }
        resolve({
            cancelled: !!outcome.cancelled,
            aborted: !!outcome.aborted,
            answers: Array.isArray(outcome.answers) ? outcome.answers : []
        });
    };
    entry.resolve = finish;
    if (signal) {
        if (signal.aborted) {
            finish({cancelled: true, aborted: true});
            return;
        }
        const onAbort = () => finish({cancelled: true, aborted: true});
        signal.addEventListener('abort', onAbort, {once: true});
        entry.cleanup = () => signal.removeEventListener('abort', onAbort);
    }
    pending.set(key, entry);
});

/**
 * 唤醒等待中的询问。
 * @param {{sessionId?: string, toolCallId?: string, cancelled?: boolean, answers?: Array}} options
 * @returns {{ok: boolean, error?: {code: string, message: string}}}
 */
export const resolvePendingAsk = ({sessionId = '', toolCallId = '', cancelled = false, answers = []} = {}) => {
    const exactKey = makeKey(sessionId, toolCallId);
    let entry = pending.get(exactKey) || null;
    if (!entry) {
        // toolCallId 缺失时兜底到同会话唯一挂起项
        const candidates = Array.from(pending.values()).filter(item => item.sessionId === (sessionId || ''));
        if (candidates.length === 1) {
            entry = candidates[0];
        } else if (!toolCallId && candidates.length > 0) {
            entry = candidates[candidates.length - 1];
        }
    }
    if (!entry) {
        return {
            ok: false,
            error: {code: 'E_ASK_NOT_FOUND', message: '当前没有等待回答的询问（可能已停止或已回答）'}
        };
    }
    entry.resolve({cancelled: !!cancelled, aborted: false, answers});
    return {ok: true};
};

export const hasPendingAsk = (sessionId = '', toolCallId = '') => pending.has(makeKey(sessionId, toolCallId));

export const pendingAskCount = () => pending.size;