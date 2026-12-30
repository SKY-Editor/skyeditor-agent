/**
 * Source 树渲染与校验（R3）
 * ---------------------------------------------------------------------------
 * 职责：
 *   - 把 vm 的 blocks 映射（_blocks）渲染成可读脚本树文本，给模型理解用。
 *   - 校验写回的 blocks 映射：引用完整、无环、顶层块无 parent。
 *
 * 说明：R3 的写接口接受 **vm 原格式 blocks 映射**，不做文本 DSL 反向解析。
 * 文本视图只读，避免因为缺少 shadow opcode 元信息而写坏项目。
 * ---------------------------------------------------------------------------
 */

const INDENT = '  ';

const isPlainObject = value => (
    value !== null && typeof value === 'object' && !Array.isArray(value)
);

const numericLike = /^-?\d+(\.\d+)?$/;

const formatValue = value => {
    if (typeof value === 'number') return String(value);
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (value === null || value === undefined) return 'null';
    const text = String(value);
    // Scratch 的数字输入通常存成字符串，纯数字直接裸写，避免文本视图全是引号
    if (numericLike.test(text)) return text;
    return JSON.stringify(text);
};

const literalOfInput = (input, blocks) => {
    const shadowId = input && input.shadow;
    if (!shadowId) return null;
    const shadow = blocks[shadowId];
    if (!shadow) return null;
    const fields = shadow.fields || {};
    if (fields.NUM && fields.NUM.value !== undefined) return fields.NUM.value;
    if (fields.TEXT && fields.TEXT.value !== undefined) return fields.TEXT.value;
    if (fields.VALUE && fields.VALUE.value !== undefined) return fields.VALUE.value;
    if (fields.COLOUR && fields.COLOUR.value !== undefined) return fields.COLOUR.value;
    if (fields.BROADCAST_OPTION && fields.BROADCAST_OPTION.value !== undefined) {
        return fields.BROADCAST_OPTION.value;
    }
    if (fields.VARIABLE && fields.VARIABLE.value !== undefined) return fields.VARIABLE.value;
    if (fields.LIST && fields.LIST.value !== undefined) return fields.LIST.value;
    return null;
};

const renderBlock = (blockId, blocks, depth, lines, seen) => {
    if (!blockId || seen.has(blockId)) return;
    const block = blocks[blockId];
    if (!block) return;
    seen.add(blockId);

    const parts = [block.opcode || 'unknown'];
    const fields = block.fields || {};
    Object.keys(fields).forEach(name => {
        const field = fields[name];
        const value = field && typeof field === 'object' ? field.value : field;
        if (value === undefined) return;
        // 变量 / 列表 / 广播：值才是人读得懂的名字，id 不展示
        parts.push(`${name}=${formatValue(value)}`);
    });

    const inputs = block.inputs || {};
    const nested = [];
    Object.keys(inputs).forEach(name => {
        const input = inputs[name] || {};
        if (input.block) {
            const child = blocks[input.block];
            // 只有非 shadow 的真实块才作为可编辑子树
            if (child && !child.shadow) {
                nested.push({name, blockId: input.block});
                return;
            }
        }
        const literal = literalOfInput(input, blocks);
        if (literal !== null && literal !== undefined) {
            parts.push(`${name}=${formatValue(literal)}`);
        }
    });

    lines.push(`${INDENT.repeat(depth)}${parts.join(' ')}`);

    nested.forEach(item => {
        lines.push(`${INDENT.repeat(depth + 1)}@${item.name}`);
        renderBlock(item.blockId, blocks, depth + 2, lines, seen);
    });

    if (block.next) renderBlock(block.next, blocks, depth, lines, seen);
};

/**
 * 渲染整个目标的可读脚本
 * @param {object} blocksMap vm 格式 blocks 映射
 * @param {string[]} [scriptIds] 顶层脚本 id
 * @returns {string}
 */
export const renderBlocksText = (blocksMap, scriptIds) => {
    const blocks = isPlainObject(blocksMap) ? blocksMap : {};
    const tops = Array.isArray(scriptIds) && scriptIds.length > 0
        ? scriptIds.filter(id => blocks[id])
        : Object.keys(blocks).filter(id => blocks[id] && blocks[id].topLevel);
    const lines = [];
    const seen = new Set();
    tops.forEach((id, index) => {
        if (index > 0) lines.push('');
        const block = blocks[id];
        const x = typeof block.x === 'number' ? block.x : 0;
        const y = typeof block.y === 'number' ? block.y : 0;
        lines.push(`# script ${index + 1} (x=${x}, y=${y})`);
        renderBlock(id, blocks, 0, lines, seen);
    });
    return lines.join('\n');
};

/**
 * 校验 vm 格式 blocks 映射
 * @param {object} blocksMap
 * @param {{variableIds?: string[], listIds?: string[], broadcastIds?: string[]}} [options]
 * @returns {{valid: boolean, errors: string[]}}
 */
export const validateBlocksMap = (blocksMap, options = {}) => {
    const errors = [];
    if (!isPlainObject(blocksMap)) {
        return {valid: false, errors: ['blocks 必须是对象']};
    }
    const ids = Object.keys(blocksMap);
    const idSet = new Set(ids);
    const variableIds = new Set(options.variableIds || []);
    const listIds = new Set(options.listIds || []);
    const broadcastIds = new Set(options.broadcastIds || []);

    ids.forEach(id => {
        const block = blocksMap[id];
        if (!isPlainObject(block)) {
            errors.push(`${id}: 块必须是对象`);
            return;
        }
        if (block.id !== id) {
            errors.push(`${id}: block.id 与键不一致（${block.id}）`);
        }
        if (!block.opcode || typeof block.opcode !== 'string') {
            errors.push(`${id}: 缺少 opcode`);
        }
        if (block.parent && !idSet.has(block.parent)) {
            errors.push(`${id}: parent 指向不存在的块 ${block.parent}`);
        }
        if (block.next && !idSet.has(block.next)) {
            errors.push(`${id}: next 指向不存在的块 ${block.next}`);
        }
        if (block.topLevel && block.parent) {
            errors.push(`${id}: 顶层块不应有 parent`);
        }
        const inputs = block.inputs || {};
        Object.keys(inputs).forEach(name => {
            const input = inputs[name] || {};
            if (input.block && !idSet.has(input.block)) {
                errors.push(`${id}.${name}: 输入块不存在 ${input.block}`);
            }
            if (input.shadow && !idSet.has(input.shadow)) {
                errors.push(`${id}.${name}: shadow 不存在 ${input.shadow}`);
            }
        });
        const fields = block.fields || {};
        ['VARIABLE', 'LIST'].forEach(fieldName => {
            const field = fields[fieldName];
            if (!field || typeof field !== 'object') return;
            if (field.id && variableIds.size > 0 && !variableIds.has(field.id) && !listIds.has(field.id)) {
                errors.push(`${id}.${fieldName}: 变量/列表 id 不存在 ${field.id}`);
            }
        });
        const broadcast = fields.BROADCAST_OPTION;
        if (broadcast && typeof broadcast === 'object' && broadcast.id &&
            broadcastIds.size > 0 && !broadcastIds.has(broadcast.id)) {
            errors.push(`${id}.BROADCAST_OPTION: 广播 id 不存在 ${broadcast.id}`);
        }
    });

    // 环检测：沿 next / inputs 走（parent 是反向指针，不参与遍历）
    // 用 [节点, 是否退出] 的显式栈做 DFS：退出时标记完成，避免把“兄弟链”
    // 误判成环（递归/朴素栈都容易在这里出错）
    if (errors.length === 0) {
        const state = new Map(); // 1 = 正在遍历，2 = 已完成
        const findCycle = startId => {
            const stack = [[startId, false]];
            while (stack.length > 0) {
                const [id, exiting] = stack.pop();
                if (exiting) {
                    state.set(id, 2);
                    continue;
                }
                const current = state.get(id) || 0;
                if (current === 1) return `${id}: 块引用成环`;
                if (current === 2) continue;
                const block = blocksMap[id];
                if (!block) continue;
                state.set(id, 1);
                stack.push([id, true]);
                const children = [];
                if (block.next) children.push(block.next);
                Object.keys(block.inputs || {}).forEach(name => {
                    const input = block.inputs[name] || {};
                    if (input.block) children.push(input.block);
                });
                children.forEach(child => stack.push([child, false]));
            }
            return null;
        };
        ids.some(id => {
            const cycle = findCycle(id);
            if (cycle) {
                errors.push(cycle);
                return true;
            }
            return false;
        });
    }

    return {valid: errors.length === 0, errors};
};

/**
 * 从 blocks 映射里取出顶层脚本 id
 * @param {object} blocksMap
 * @returns {string[]}
 */
export const collectScriptIds = blocksMap => {
    if (!isPlainObject(blocksMap)) return [];
    return Object.keys(blocksMap).filter(id => {
        const block = blocksMap[id];
        return block && block.topLevel && !block.parent;
    });
};

export const countBlocksMap = blocksMap => (
    isPlainObject(blocksMap) ? Object.keys(blocksMap).length : 0
);

export {isPlainObject};
