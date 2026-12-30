/**
 * Summary Provider（L2）
 * 会话压缩后的结构化摘要，pin 住，永不裁剪。
 */
export const createSummaryProvider = () => ({
    id: 'summary',
    priority: 5,
    supports: turn => typeof turn.summary === 'string' && turn.summary.trim().length > 0,
    collect: async turn => [{
        id: 'session:summary',
        layer: 'L2',
        source: 'compaction',
        revision: String(turn.summaryRevision || '1'),
        content: turn.summary,
        pinned: true
    }]
});
