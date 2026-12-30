/**
 * runtime.getFps —— 当前帧率（只读）
 *
 * 宿主可能返回数字，也可能返回 {fps, running}；这里统一成对象，
 * 避免模型在不同宿主下看到两种形状。
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';

export const runtimeGetFps = {
    id: 'runtime.getFps',
    domain: 'runtime',
    title: '当前帧率',
    description: '读取舞台最近一秒的渲染帧率（FPS），并说明当前是否有脚本线程在运行。只读。',
    inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
    },
    outputSchema: {
        type: 'object',
        required: ['fps'],
        properties: {
            fps: {type: 'number', minimum: 0},
            running: {type: 'boolean'},
            available: {type: 'boolean'}
        }
    },
    risk: 'read',
    requiresConfirm: false,
    events: [],
    /**
     * @param {object} input
     * @param {import('../../shared/types.js').CapabilityContext} ctx
     */
    handler: async (input, ctx) => {
        const host = ctx && ctx.host;
        if (!host || !host.runtime || typeof host.runtime.getFps !== 'function') {
            throw new AgentError(
                ERROR_CODES.HOST_UNAVAILABLE,
                '当前宿主没有接入运行时数据，无法读取 FPS',
                {capability: 'runtime.getFps'}
            );
        }
        const value = await host.runtime.getFps();
        if (typeof value === 'number') {
            return {ok: true, data: {fps: value, available: true}};
        }
        const fps = value && typeof value.fps === 'number' ? value.fps : 0;
        return {
            ok: true,
            data: {
                fps,
                running: Boolean(value && value.running),
                available: Boolean(value && value.available !== false)
            }
        };
    }
};
