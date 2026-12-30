/**
 * source.* —— 积木源码读写（R3）
 * ---------------------------------------------------------------------------
 *   - source.listTargets：列出舞台 / 角色的脚本概况
 *   - source.readTarget：读取一个目标的完整 blocks 映射 + 可读文本 + 当前 revision
 *   - source.writeTarget：整体写回 blocks 映射（必须带 baseRev），写前做引用校验
 *   - source.undo：回滚该目标最近一次 writeTarget
 *
 * 设计取舍：写接口接受 vm 原格式 blocks 映射，不做文本 DSL 反向解析。
 * 文本视图只读，避免因缺少 shadow opcode 元信息把项目写坏。
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';
import {
    renderBlocksText,
    validateBlocksMap,
    collectScriptIds,
    countBlocksMap
} from '../../source/sourceTree.js';

const MAX_BLOCKS = 4000;

const requireSourceHost = ctx => {
    const host = ctx && ctx.host;
    if (!host || !host.source || typeof host.source.readTarget !== 'function') {
        throw new AgentError(
            ERROR_CODES.HOST_UNAVAILABLE,
            '当前宿主没有接入积木源码读写',
            {capability: 'source'}
        );
    }
    return host.source;
};

export const sourceListTargets = {
    id: 'source.listTargets',
    domain: 'source',
    title: '脚本目标列表',
    description: '列出舞台与所有角色的脚本概况（目标 id、名称、是否舞台、积木数、脚本数）。只读。',
    inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['targets'],
        properties: {
            targets: {type: 'array'},
            revision: {type: 'integer', minimum: 0}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const source = requireSourceHost(ctx);
        const targets = await source.listTargets();
        return {ok: true, data: {targets: Array.isArray(targets) ? targets : []}};
    }
};

export const sourceReadTarget = {
    id: 'source.readTarget',
    domain: 'source',
    title: '读取角色脚本',
    description: '读取一个目标（舞台或角色）的完整积木结构：vm 原格式 blocks 映射、可读脚本文本、变量/列表/广播符号表。写回前必须先调用本能力拿到 revision。',
    inputSchema: {
        type: 'object',
        required: ['targetId'],
        properties: {
            targetId: {type: 'string', minLength: 1},
            includeText: {type: 'boolean'}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['targetId', 'blocks'],
        properties: {
            targetId: {type: 'string'},
            name: {type: 'string'},
            isStage: {type: 'boolean'},
            blockCount: {type: 'integer', minimum: 0},
            scriptCount: {type: 'integer', minimum: 0},
            blocks: {type: 'object'},
            symbols: {type: 'object'},
            text: {type: 'string'},
            truncated: {type: 'boolean'},
            revision: {type: 'integer', minimum: 0}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    handler: async (input, ctx) => {
        const source = requireSourceHost(ctx);
        const detail = await source.readTarget({targetId: input.targetId});
        if (!detail) {
            throw new AgentError(
                ERROR_CODES.TARGET_NOT_FOUND,
                `找不到目标：${input.targetId}`,
                {capability: 'source.readTarget', targetId: input.targetId}
            );
        }
        const blocks = detail.blocks || {};
        const blockCount = countBlocksMap(blocks);
        if (blockCount > MAX_BLOCKS) {
            throw new AgentError(
                ERROR_CODES.SOURCE_TOO_LARGE,
                `目标积木数量 ${blockCount} 超过单次读取上限 ${MAX_BLOCKS}，请先拆分角色`,
                {capability: 'source.readTarget', targetId: input.targetId, blockCount, limit: MAX_BLOCKS}
            );
        }
        const scriptIds = collectScriptIds(blocks);
        const includeText = input.includeText !== false;
        const symbols = typeof source.getSymbols === 'function'
            ? await source.getSymbols({targetId: input.targetId})
            : {};
        return {
            ok: true,
            data: {
                targetId: detail.targetId,
                name: detail.name || '',
                isStage: Boolean(detail.isStage),
                blockCount,
                scriptCount: scriptIds.length,
                blocks,
                symbols: symbols || {},
                text: includeText ? renderBlocksText(blocks, scriptIds) : '',
                truncated: false
            }
        };
    }
};

export const sourceWriteTarget = {
    id: 'source.writeTarget',
    domain: 'source',
    title: '写回角色脚本',
    description: '用一个完整的 blocks 映射替换目标脚本。必须带 baseRev；写前校验引用完整性与环，校验失败不写入。',
    inputSchema: {
        type: 'object',
        required: ['targetId', 'blocks'],
        properties: {
            targetId: {type: 'string', minLength: 1},
            blocks: {type: 'object'},
            note: {type: 'string'}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['targetId', 'blockCount', 'scriptCount'],
        properties: {
            targetId: {type: 'string'},
            blockCount: {type: 'integer', minimum: 0},
            scriptCount: {type: 'integer', minimum: 0},
            revision: {type: 'integer', minimum: 0}
        }
    },
    risk: 'write',
    requiresConfirm: false,
    events: ['source.changed'],
    handler: async (input, ctx) => {
        const source = requireSourceHost(ctx);
        const symbols = typeof source.getSymbols === 'function'
            ? await source.getSymbols({targetId: input.targetId})
            : {};
        const check = validateBlocksMap(input.blocks, symbols || {});
        if (!check.valid) {
            throw new AgentError(
                ERROR_CODES.SOURCE_INVALID,
                `脚本结构校验失败：${check.errors.slice(0, 5).join('；')}`,
                {
                    capability: 'source.writeTarget',
                    targetId: input.targetId,
                    errorCount: check.errors.length,
                    errors: check.errors.slice(0, 20)
                }
            );
        }
        const written = await source.writeTarget({
            targetId: input.targetId,
            blocks: input.blocks
        });
        if (!written) {
            throw new AgentError(
                ERROR_CODES.TARGET_NOT_FOUND,
                `找不到目标：${input.targetId}`,
                {capability: 'source.writeTarget', targetId: input.targetId}
            );
        }
        return {
            ok: true,
            data: {
                targetId: written.targetId,
                blockCount: countBlocksMap(written.blocks || input.blocks),
                scriptCount: collectScriptIds(written.blocks || input.blocks).length
            },
            events: ['source.changed']
        };
    }
};

export const sourceUndo = {
    id: 'source.undo',
    domain: 'source',
    title: '撤销上次脚本写入',
    description: '撤销当前目标最近一次 source.writeTarget，恢复到写入前的 blocks。必须带 baseRev。',
    inputSchema: {
        type: 'object',
        properties: {
            targetId: {type: 'string'}
        },
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['targetId', 'blockCount'],
        properties: {
            targetId: {type: 'string'},
            blockCount: {type: 'integer', minimum: 0},
            revision: {type: 'integer', minimum: 0}
        }
    },
    risk: 'write',
    requiresConfirm: false,
    events: ['source.changed'],
    handler: async (input, ctx) => {
        const source = requireSourceHost(ctx);
        if (typeof source.undoLast !== 'function') {
            throw new AgentError(
                ERROR_CODES.NOT_SUPPORTED,
                '当前宿主没有接入撤销栈',
                {capability: 'source.undo'}
            );
        }
        const undone = await source.undoLast({targetId: input.targetId || ''});
        if (!undone) {
            throw new AgentError(
                ERROR_CODES.NO_UNDO_SNAPSHOT,
                '没有可撤销的脚本写入记录',
                {capability: 'source.undo'}
            );
        }
        return {
            ok: true,
            data: {
                targetId: undone.targetId,
                blockCount: countBlocksMap(undone.blocks || {})
            },
            events: ['source.changed']
        };
    }
};

export const SOURCE_CAPABILITIES = Object.freeze([
    sourceListTargets,
    sourceReadTarget,
    sourceWriteTarget,
    sourceUndo
]);
