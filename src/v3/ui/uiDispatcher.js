/**
 * 生成式 UI 事件回传（R4）
 * ---------------------------------------------------------------------------
 * 用户在卡片上点击/提交表单 → 这里把 `{componentId, actionId, values}`
 * 转成一次**真实能力调用**（或一条继续对话的 prompt）。
 *
 * 规则：
 *   - 只能用组件声明里已经过白名单校验的 action；未知组件 / 未知动作返回错误码。
 *   - action.inputFrom === 'form' 时以表单 values 作为输入；
 *     否则 action.input 为底，values 覆盖其上。
 *   - 能力风险与确认由 CapabilityRegistry 兜底：destructive/external 会先要确认，
 *     调用方可以传 confirm: () => true（例如用户刚在确认卡里点了确定）。
 *   - 写能力的 baseRev 由调用方传入（UI 传当前 revision）；冲突时返回 E_CONFLICT。
 * ---------------------------------------------------------------------------
 */

import {ERROR_CODES} from '../shared/errors.js';
import {isPlainObject} from './uiContract.js';

const fail = (code, message, details) => ({
    ok: false,
    error: {code, message, ...(details ? {details} : {})}
});

export const resolveActionInput = (action, values) => {
    const safeValues = isPlainObject(values) ? values : {};
    if (action.inputFrom === 'form') {
        return {...safeValues};
    }
    if (isPlainObject(action.input)) {
        return {...action.input, ...safeValues};
    }
    return {...safeValues};
};

/**
 * 创建 UI 事件分发器
 * @param {{kernel: object}} options
 */
export const createUIDispatcher = ({kernel} = {}) => {
    if (!kernel) throw new Error('createUIDispatcher 需要 kernel');

    /**
     * @param {object} event
     * @param {object} [event.component] 组件声明（UI 持有的规范化对象）
     * @param {string} [event.componentId] 没有 component 时用于报错定位
     * @param {string} event.actionId
     * @param {object} [event.values] 表单/选择结果
     * @param {string} [event.sessionId]
     * @param {string} [event.turnId]
     * @param {number} [event.baseRev]
     * @param {Function} [event.confirm]
     * @param {AbortSignal} [event.signal]
     */
    const dispatch = async ({
        component,
        componentId,
        actionId,
        values,
        sessionId,
        turnId,
        baseRev,
        confirm,
        signal
    } = {}) => {
        if (!isPlainObject(component) || !Array.isArray(component.actions)) {
            return fail(
                ERROR_CODES.UI_COMPONENT_NOT_FOUND,
                `找不到 UI 组件：${componentId || '(未提供)'}`,
                {componentId: componentId || ''}
            );
        }
        const action = component.actions.find(item => item && item.id === actionId);
        if (!action) {
            return fail(
                ERROR_CODES.UI_ACTION_NOT_FOUND,
                `组件 ${component.id} 没有动作：${actionId}`,
                {componentId: component.id, actionId: actionId || ''}
            );
        }
        if (action.capability) {
            const input = resolveActionInput(action, values);
            return kernel.invoke(action.capability, input, {
                sessionId,
                turnId,
                ...(Number.isInteger(baseRev) ? {baseRev} : {}),
                ...(typeof confirm === 'function' ? {confirm} : {}),
                signal
            });
        }
        if (action.prompt) {
            return {
                ok: true,
                kind: 'prompt',
                prompt: action.prompt,
                componentId: component.id,
                actionId: action.id
            };
        }
        return fail(
            ERROR_CODES.UI_ACTION_NOT_FOUND,
            `动作 ${action.id} 没有绑定能力或 prompt`,
            {componentId: component.id, actionId: action.id}
        );
    };

    return {dispatch};
};