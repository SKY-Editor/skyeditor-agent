/**
 * System Provider（L0）
 * 稳定前缀：身份、规则、工具清单、输出要求。
 */
import {buildSystemPrompt} from '../systemPrompt.js';

export const createSystemProvider = ({kernel} = {}) => ({
    id: 'system',
    priority: 0,
    supports: () => true,
    collect: async turn => [{
        id: 'system:prompt',
        layer: 'L0',
        source: 'system-prompt',
        revision: 'system-v1',
        content: buildSystemPrompt({
            tools: kernel && typeof kernel.listTools === 'function' ? kernel.listTools() : [],
            projectName: turn.projectName,
            preferences: turn.preferences,
            chatMode: turn.chatMode
        })
    }]
});
