/**
 * Selection Provider（L4）
 * 当前选中的角色 / 脚本 / 积木 / 面板。R1 先接收外部传入的快照，
 * R2 由编辑器事件驱动自动刷新。
 */
export const createSelectionProvider = () => ({
    id: 'selection',
    priority: 15,
    supports: turn => Boolean(turn.selection),
    collect: async turn => [{
        id: 'selection:current',
        layer: 'L4',
        source: 'editor-selection',
        revision: String(turn.selectionRevision || '0'),
        content: turn.selection,
        pinned: true,
        meta: {kind: 'summary'}
    }]
});
