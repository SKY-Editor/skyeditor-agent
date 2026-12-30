/**
 * History Provider（L3）
 * 只保留最近 N 条消息；当前用户消息 pin 住，避免被预算裁掉。
 */
export const createHistoryProvider = ({maxMessages = 24} = {}) => ({
    id: 'history',
    priority: 20,
    supports: turn => Array.isArray(turn.messages) && turn.messages.length > 0,
    collect: async turn => {
        const messages = turn.messages.slice(-maxMessages);
        return messages.map((message, index) => {
            const isLast = index === messages.length - 1;
            const toolSummary = Array.isArray(message.toolCalls) && message.toolCalls.length > 0
                ? `[工具调用] ${message.toolCalls.map(call => call.name).join('、')}`
                : '';
            return {
                id: `history:${message.id || index}`,
                layer: 'L3',
                source: 'conversation',
                revision: String(turn.historyRevision || '0'),
                content: message.content || toolSummary,
                pinned: isLast && message.role === 'user',
                meta: {message}
            };
        });
    }
});
