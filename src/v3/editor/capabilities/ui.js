/**
 * ui.* —— 生成式 UI 能力（R4）
 * ---------------------------------------------------------------------------
 *   - ui.render：让模型在回复里插入一张**白名单内**的可操作卡片。
 *
 * 设计：
 *   - 只是“渲染声明”，不改项目数据，所以 risk = 'read'、不需要 baseRev。
 *   - 校验（类型 / 字段白名单 / 动作绑定能力）在 uiContract 里统一完成；
 *     不合法的声明抛 E_UI_INVALID 并列出错误，模型可据此修正后重试。
 *   - 规范化后的组件同时放在 result.data 与 result.ui 上：
 *       工具结果（给模型）看到 data；
 *       对话流（给用户）用 ui 字段渲染卡片。
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';
import {normalizeUIComponent} from '../../ui/uiContract.js';
import {buildAskResult, normalizeAskInput} from '../../ui/askContract.js';
import {waitForAsk} from '../../ui/askBroker.js';

/**
 * @param {{registry?: {get: (id: string) => object|null}}} options
 * @returns {Array<object>} CapabilityDescriptor[]
 */
export const createUICapabilities = ({registry} = {}) => {
    const getCapability = id => {
        if (!registry || typeof registry.get !== 'function') return null;
        return registry.get(id) || null;
    };

    const uiRender = {
        id: 'ui.render',
        domain: 'ui',
        title: '生成交互卡片',
        description: '在对话里渲染可操作卡片（按钮/表单/设置/选择/文件选择/资源预览/表格/图表/进度/确认/Git/协作/功能卡片）。需要用户点击、选择或填写时优先用它，而不是只写文字步骤。展示已有编辑器功能（如改主题色、打开设置）统一用 type:"feature-card"，props 只填 {cardId:"feature-card", features:[真实功能ID...]}，控件样式与交互由编辑器前端决定；新建项目用 type:"project-card"。',
        inputSchema: {
            type: 'object',
            required: ['type'],
            properties: {
                type: {type: 'string'},
                id: {type: 'string'},
                title: {type: 'string'},
                props: {type: 'object'},
                actions: {type: 'array'}
            },
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['id', 'type', 'props', 'actions'],
            properties: {
                id: {type: 'string'},
                type: {type: 'string'},
                title: {type: 'string'},
                props: {type: 'object'},
                actions: {type: 'array'}
            }
        },
        risk: 'read',
        requiresConfirm: false,
        events: ['ui.rendered'],
        handler: async input => {
            const checked = normalizeUIComponent(input, {getCapability});
            if (!checked.valid) {
                throw new AgentError(
                    ERROR_CODES.UI_INVALID,
                    `UI 组件不合法：${checked.errors.slice(0, 5).join('；')}`,
                    {capability: 'ui.render', errorCount: checked.errors.length, errors: checked.errors.slice(0, 20)}
                );
            }
            return {
                ok: true,
                data: checked.component,
                ui: checked.component,
                events: ['ui.rendered']
            };
        }
    };

    const uiAsk = {
        id: 'ui.ask',
        domain: 'ui',
        title: '向用户发起询问卡片',
        description: '向用户展示可交互询问卡片并等待回答（可一次包含多个问题、每题单选/多选、选项按钮不限数量，每题底部固定附带「其他」自定义输入）。只在确实缺少关键信息且不同回答会改变后续方案时使用；能查到、能合理默认的不要问。调用会挂起直到用户提交或取消，然后返回 {answered, cancelled, answers:[{questionId, question, selected, other, display}]}；用户取消时 answered=false、cancelled=true，此时应尊重「用户未回答」，不要编造回答。',
        inputSchema: {
            type: 'object',
            required: ['questions'],
            properties: {
                questions: {
                    type: 'array',
                    items: {
                        type: ['string', 'object'],
                        properties: {
                            id: {type: 'string'},
                            title: {type: 'string'},
                            question: {type: 'string'},
                            multiple: {type: 'boolean'},
                            options: {
                                type: 'array',
                                items: {
                                    type: ['string', 'object'],
                                    properties: {
                                        label: {type: 'string'}
                                    }
                                }
                            }
                        },
                        additionalProperties: false
                    }
                }
            },
            additionalProperties: false
        },
        outputSchema: {
            type: 'object',
            required: ['answered', 'cancelled', 'answers'],
            properties: {
                answered: {type: 'boolean'},
                cancelled: {type: 'boolean'},
                answers: {type: 'array'}
            }
        },
        risk: 'read',
        requiresConfirm: false,
        events: ['ui.ask'],
        handler: async (input, ctx = {}) => {
            const checked = normalizeAskInput(input);
            if (!checked.valid) {
                throw new AgentError(
                    ERROR_CODES.UI_INVALID,
                    `询问卡片不合法：${checked.errors.slice(0, 5).join('；')}`,
                    {capability: 'ui.ask', errorCount: checked.errors.length, errors: checked.errors.slice(0, 20)}
                );
            }
            const response = await waitForAsk({
                sessionId: ctx.sessionId || '',
                toolCallId: ctx.toolCallId || ctx.callId || '',
                signal: ctx.signal
            });
            return {
                ok: true,
                data: buildAskResult(checked.ask.questions, response)
            };
        }
    };

    return [uiRender, uiAsk];
};