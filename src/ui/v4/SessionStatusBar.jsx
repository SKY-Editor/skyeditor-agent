/**
 * R44：会话底部三段式状态栏（Composer 下方）
 * ---------------------------------------------------------------------------
 * 轮/步 · tok/s ｜ 总 tok · 缓存命中% ｜ 上下文%
 * - 三段默认弱化，悬停高亮，点击展开对应详情浮层（会话统计 / Token 用量 / 上下文已用）
 * - 同一时间只展开一个浮层；点击同一段或外部 / Esc 关闭；向上展开
 * - 数据全部来自会话真实统计（session.stats / usage / modelInfo），旧会话缺失时合理回退
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './primitives.jsx';
import {
    buildSessionStatus,
    formatCompactTokens,
    formatDuration,
    formatInt,
    formatLatency,
    formatTokenLimit,
    formatTps
} from './sessionStats.js';

const RingProgress = ({ percent }) => {
    const radius = 5;
    const circumference = 2 * Math.PI * radius;
    const value = percent === null || percent === undefined ? 0 : Math.min(100, Math.max(0, Number(percent) || 0));
    return (
        <svg className="sag-sstat-ring" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <circle cx="7" cy="7" r={radius} fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.5" />
            <circle
                className="sag-sstat-ring-arc"
                cx="7"
                cy="7"
                r={radius}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeDasharray={`${(circumference * value) / 100} ${circumference}`}
                transform="rotate(-90 7 7)"
            />
        </svg>
    );
};

const contextUsageText = context => {
    if (!context) return '—';
    const used = `~${formatCompactTokens(context.used)}`;
    const windowText = formatTokenLimit(context.window);
    return windowText ? `${used} / ${windowText}` : used;
};

const ContextBar = ({ context }) => {
    const percentWidth = context && context.percent !== null ? Math.max(0, Math.min(100, context.percent)) : 0;
    const segments = useMemo(() => {
        if (!context || !context.used) return [];
        const items = [
            { key: 'system', value: Number(context.system) || 0 },
            { key: 'tools', value: Number(context.tools) || 0 },
            { key: 'messages', value: Number(context.messages) || 0 }
        ];
        return items.filter(item => item.value > 0);
    }, [context]);
    return (
        <div className="sag-sstat-ctxbar" role="presentation" data-testid="sag-sstat-ctxbar">
            <div className="sag-sstat-ctxbar-fill" style={{ width: `${percentWidth}%` }}>
                {segments.map(segment => (
                    <span
                        key={segment.key}
                        className={`sag-sstat-ctxseg sag-sstat-ctxseg--${segment.key}`}
                        style={{ flexGrow: segment.value, flexBasis: 0 }}
                    />
                ))}
            </div>
        </div>
    );
};

const LegendRow = ({ dot, label, value }) => (
    <div className="sag-sstat-row sag-sstat-legend-row">
        <span className="sag-sstat-legend-label">
            <i className={`sag-sstat-dot sag-sstat-dot--${dot}`} aria-hidden="true" />
            {label}
        </span>
        <b className="sag-sstat-val">{value}</b>
    </div>
);

export default function SessionStatusBar({ messages, usage, modelInfo, stats, peerCount = 0 }) {
    const [openKey, setOpenKey] = useState(null);
    const rootRef = useRef(null);

    const status = useMemo(
        () => buildSessionStatus({ messages, usage, modelInfo, stats }),
        [messages, usage, modelInfo, stats]
    );

    useEffect(() => {
        if (!openKey) return undefined;
        const handlePointerDown = event => {
            if (rootRef.current && !rootRef.current.contains(event.target)) setOpenKey(null);
        };
        const handleKeyDown = event => {
            if (event.key === 'Escape') setOpenKey(null);
        };
        document.addEventListener('pointerdown', handlePointerDown, true);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown, true);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [openKey]);

    const toggle = key => event => {
        event.stopPropagation();
        setOpenKey(prev => (prev === key ? null : key));
    };

    const sessionLabel = `${status.rounds} 轮 ${status.steps} 步 · ${formatTps(status.tps)}`;
    const tokenLabel = `${formatCompactTokens(status.usage.total)} tok · 缓存命中 ${status.usage.cacheHitText}`;
    const contextLabel = status.context ? status.context.percentText : '—';
    const context = status.context;

    const chip = (key, testId, icon, text) => (
        <button
            type="button"
            className={`sag-sstat-btn${openKey === key ? ' is-open' : ''}`}
            aria-haspopup="dialog"
            aria-expanded={openKey === key}
            aria-controls={`sag-sstat-pop-${key}`}
            data-testid={testId}
            onClick={toggle(key)}
        >
            <span className="sag-sstat-ico" aria-hidden="true">{icon}</span>
            <span className="sag-sstat-text">{text}</span>
        </button>
    );

    const popClass = key => `sag-sstat-pop sag-sstat-pop--${key}${openKey === key ? ' is-open' : ''}`;

    return (
        <div className="sag-session-status" data-testid="sag-session-status" ref={rootRef}>
            <div className="sag-session-status-inner">
                {/* ① 轮/步 · 输出速度 → 会话统计 */}
                <div className="sag-sstat sag-sstat--session">
                    {chip('session', 'sag-session-chip-session', <Icon name="gauge" size={14} />, sessionLabel)}
                    <div
                        id="sag-sstat-pop-session"
                        className={popClass('session')}
                        role="dialog"
                        aria-label="会话统计"
                        aria-hidden={openKey !== 'session'}
                        data-testid="sag-session-pop-session"
                    >
                        <div className="sag-sstat-pop-head">
                            <span className="sag-sstat-pop-title"><Icon name="gauge" size={13} />会话统计</span>
                            <span className="sag-sstat-pop-headval">{status.rounds} 轮 {status.steps} 步</span>
                        </div>
                        <div className="sag-sstat-divider" />
                        <div className="sag-sstat-rows">
                            <div className="sag-sstat-row"><span className="sag-sstat-key">模型用时</span><b className="sag-sstat-val">{formatDuration(status.modelMs)}</b></div>
                            <div className="sag-sstat-row"><span className="sag-sstat-key">工具调用用时</span><b className="sag-sstat-val">{formatDuration(status.toolMs)}</b></div>
                            <div className="sag-sstat-row"><span className="sag-sstat-key">首 token 平均（TTFT）</span><b className="sag-sstat-val">{formatLatency(status.ttftMs)}</b></div>
                            <div className="sag-sstat-row"><span className="sag-sstat-key">输出速度（TPS）</span><b className="sag-sstat-val">{formatTps(status.tps)}</b></div>
                        </div>
                        {peerCount > 0 ? <div className="sag-sstat-pop-note">多窗口 {peerCount + 1}</div> : null}
                    </div>
                </div>

                {/* ② 总 tok · 缓存命中 → Token 用量 */}
                <div className="sag-sstat sag-sstat--token">
                    {chip('token', 'sag-session-chip-token', <Icon name="database" size={14} />, tokenLabel)}
                    <div
                        id="sag-sstat-pop-token"
                        className={popClass('token')}
                        role="dialog"
                        aria-label="Token 用量"
                        aria-hidden={openKey !== 'token'}
                        data-testid="sag-session-pop-token"
                    >
                        <div className="sag-sstat-pop-head">
                            <span className="sag-sstat-pop-title"><Icon name="database" size={13} />Token 用量</span>
                            <span className="sag-sstat-pop-headval">{formatInt(status.usage.total)} tok</span>
                        </div>
                        <div className="sag-sstat-divider" />
                        <div className="sag-sstat-rows">
                            <div className="sag-sstat-row"><span className="sag-sstat-key">缓存命中</span><b className="sag-sstat-val">{status.usage.cacheHitText}</b></div>
                            <div className="sag-sstat-row"><span className="sag-sstat-key">未缓存输入</span><b className="sag-sstat-val">{formatInt(status.usage.uncached)} tok</b></div>
                            <div className="sag-sstat-row"><span className="sag-sstat-key">缓存读取</span><b className="sag-sstat-val">{formatInt(status.usage.cached)} tok</b></div>
                            <div className="sag-sstat-row"><span className="sag-sstat-key">输出</span><b className="sag-sstat-val">{formatInt(status.usage.output)} tok</b></div>
                        </div>
                    </div>
                </div>

                {/* ③ 上下文占比 → 上下文已用构成 */}
                <div className="sag-sstat sag-sstat--context">
                    {chip('context', 'sag-session-chip-context', <RingProgress percent={context ? context.percent : null} />, contextLabel)}
                    <div
                        id="sag-sstat-pop-context"
                        className={popClass('context')}
                        role="dialog"
                        aria-label="上下文已用"
                        aria-hidden={openKey !== 'context'}
                        data-testid="sag-session-pop-context"
                    >
                        {context ? (
                            <>
                                <div className="sag-sstat-pop-head sag-sstat-pop-head--context">
                                    <span className="sag-sstat-pop-title sag-sstat-pop-title--soft">上下文已用 <b>{context.percentText}</b></span>
                                    <span className="sag-sstat-pop-headval">{contextUsageText(context)}</span>
                                </div>
                                <ContextBar context={context} />
                                <div className="sag-sstat-rows sag-sstat-legend">
                                    <LegendRow dot="system" label="系统提示词" value={context.system === null ? '—' : `~${formatCompactTokens(context.system)}`} />
                                    <LegendRow dot="tools" label="工具定义" value={context.tools === null ? '—' : `~${formatCompactTokens(context.tools)}`} />
                                    <LegendRow dot="messages" label="对话消息" value={`~${formatCompactTokens(context.messages)}`} />
                                </div>
                            </>
                        ) : (
                            <div className="sag-sstat-empty">暂无上下文数据</div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}