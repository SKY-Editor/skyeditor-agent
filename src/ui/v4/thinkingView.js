/**
 * R40：对话思考区域纯函数（无 React 依赖，供 ChatThread 与单测共用）
 * ---------------------------------------------------------------------------
 * 规则：
 *   - 每轮用户请求（两条 user 消息之间）只在顶部保留唯一「深度思考」计时区；
 *   - 同一轮里后续步骤的思考片段统一显示为「思考」，不显示时间；
 *   - 没有实际内容的 reasoning 不占用任何 UI（避免出现空思考框）。
 */
import {formatElapsed} from './agentActivity.js';

/**
 * 消息是否有非空思考文本
 * @param {object} message
 * @returns {boolean}
 */
export const hasReasoningText = message => !!(
    message &&
    typeof message.reasoning === 'string' &&
    message.reasoning.trim() !== ''
);

/**
 * R41：本轮已开始、但思考文本尚未到达的等待态。
 * 用户发送后顶部「深度思考」应立即出现，不能等第一段 reasoning 才渲染。
 * 注意：等待态只用于「本轮第一条 assistant 气泡」的顶部区域；
 * 已有实际思考文本后仍以 hasReasoningText 为准（空文本不会留下完成空框）。
 * @param {object} message
 * @returns {boolean}
 */
export const isPendingThinking = message => !!(
    message &&
    message.role === 'assistant' &&
    message.pending === true &&
    message.thinkingActive === true &&
    message.reasoningDone === false &&
    !hasReasoningText(message)
);

/**
 * 为一轮里的 assistant 消息分配思考展示模式：
 *   deep   → 顶部唯一带计时的「深度思考」
 *   inline → 正文中的「思考」片段（不显示时间）
 *   none   → 无思考内容
 * R41：本轮首条 assistant 处于 pending 思考等待态（reasoning 尚未到达）时也分配 deep，
 * 让顶部思考在用户发送后立即显示；等待中不渲染空正文，完成后无实际思考文本则回归 none。
 * @param {Array<object>} messages
 * @returns {Map<string, 'deep'|'inline'|'none'>}
 */
export const assignThinkModes = messages => {
    const modes = new Map();
    let topAssigned = false;
    const list = Array.isArray(messages) ? messages : [];
    list.forEach(message => {
        if (!message || typeof message !== 'object') return;
        if (message.role === 'user') {
            topAssigned = false;
            return;
        }
        if (message.role !== 'assistant') return;
        if (hasReasoningText(message)) {
            modes.set(message.id, topAssigned ? 'inline' : 'deep');
            topAssigned = true;
        } else if (isPendingThinking(message) && !topAssigned) {
            modes.set(message.id, 'deep');
            topAssigned = true;
        } else {
            modes.set(message.id, 'none');
        }
    });
    return modes;
};

/**
 * 顶部「深度思考」标题：
 *   - 进行中：「深度思考 已思考 X时X分X秒」
 *   - 已完成：「已完成 用时 X时X分X秒」（无耗时时退回「已完成」）
 * @param {{done: boolean, thinkMs?: number, startedAt?: number, now?: number}} params
 * @returns {string}
 */
export const formatDeepThinkTitle = ({done, thinkMs, startedAt, now} = {}) => {
    if (done) {
        const ms = Number(thinkMs);
        return Number.isFinite(ms) && ms > 0
            ? `已完成 用时 ${formatElapsed(ms * 1000)}`
            : '已完成';
    }
    const started = Number(startedAt);
    const current = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
    const elapsedMs = Number.isFinite(started) && started > 0 ? Math.max(0, current - started) : 0;
    return `深度思考 已思考 ${formatElapsed(elapsedMs)}`;
};