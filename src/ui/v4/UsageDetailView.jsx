/**
 * SKY Agent v4 UI — 详细 Token 用量查询（参考 DeepSeekHarness「用量信息」页面）
 * ---------------------------------------------------------------------------
 * 数据来源：本机 TokenMeter 的每日历史（daily + daily.models），全部保存在 localStorage，
 * 刷新页面/重启编辑器后仍保留。所有日期按本地（GMT+8）日界线聚合。
 * 布局：
 *   - 标题「用量信息」+ 说明
 *   - 顶部累计卡片（本机累计 Token 用量；不伪造充值余额/充值金额）
 *   - 工具栏：时间维度（今日/近7天/近30天/全部）+ 模型筛选 + 刷新 + 导出
 *   - 三张统计卡：估算消费金额 / API 请求次数 / Tokens
 *   - Tokens 趋势柱状图（纯色、无渐变；无数据时显示「暂无数据」）
 *   - 按模型统计表
 *
 * 导出：优先使用浏览器 File System Access API 让用户自选保存路径（例如 E:\豆包下载\）；
 * 不支持时降级为复制 CSV 到剪贴板，避免无提示写入默认下载目录。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { t } from '../../i18n/index.js';
import { Icon } from './primitives.jsx';

const RANGE_OPTIONS = [
    { id: 'today', label: t('今日'), days: 1 },
    { id: '7d', label: t('近 7 天'), days: 7 },
    { id: '30d', label: t('近 30 天'), days: 30 },
    { id: 'all', label: t('全部'), days: null }
];

const CURRENCY_SYMBOLS = { USD: '$', CNY: '¥', EUR: '€', GBP: '£', JPY: '¥' };

const pad2 = value => String(value).padStart(2, '0');
const dayKeyOf = date => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
const parseDayKey = key => {
    const parts = String(key || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return null;
    return new Date(parts[0], parts[1] - 1, parts[2]);
};
const toNumber = value => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
};
const formatNumber = value => Math.round(toNumber(value)).toLocaleString('en-US');
const formatCostValue = value => toNumber(value).toFixed(2);
const currencySymbol = currency => CURRENCY_SYMBOLS[currency] || '';
const formatCostCompact = (cost, currency) => `${currencySymbol(currency)}${formatCostValue(cost)}`;

function pickNiceMax(value) {
    if (!Number.isFinite(value) || value <= 0) return 0;
    const exponent = Math.floor(Math.log10(value));
    const base = Math.pow(10, exponent);
    const ratio = value / base;
    const nice = ratio <= 1 ? 1 : (ratio <= 2 ? 2 : (ratio <= 5 ? 5 : 10));
    return nice * base;
}

function rangeDayKeys(rangeId, daily) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const option = RANGE_OPTIONS.filter(item => item.id === rangeId)[0] || RANGE_OPTIONS[2];
    let start = null;
    if (option.days) {
        start = new Date(today);
        start.setDate(today.getDate() - (option.days - 1));
    } else {
        const dates = daily.map(item => item.date).filter(date => parseDayKey(date)).sort();
        start = dates.length > 0 ? parseDayKey(dates[0]) : new Date(today);
        if (start > today) start = new Date(today);
    }
    const keys = [];
    const cursor = new Date(start);
    let guard = 0;
    while (cursor <= today && guard < 800) {
        keys.push(dayKeyOf(cursor));
        cursor.setDate(cursor.getDate() + 1);
        guard += 1;
    }
    if (keys.length === 0) keys.push(dayKeyOf(today));
    return keys;
}

function csvCell(value) {
    const text = value === undefined || value === null ? '' : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildUsageCsv(days, modelFilter) {
    const header = ['日期', '模型', '输入 Tokens', '输出 Tokens', '缓存 Tokens', '合计 Tokens', '请求次数', '估算费用', '币种'];
    const rows = (days || []).map(day => [
        day.date,
        modelFilter === 'all' ? '全部模型' : modelFilter,
        Math.round(toNumber(day.inputTokens)),
        Math.round(toNumber(day.outputTokens)),
        Math.round(toNumber(day.cachedTokens)),
        Math.round(toNumber(day.totalTokens)),
        Math.round(toNumber(day.requests)),
        formatCostValue(day.cost),
        day.currency || 'USD'
    ].map(csvCell).join(','));
    return '\uFEFF' + [header.join(','), ...rows].join('\r\n');
}

export default function UsageDetailView({ stack, onBack }) {
    const [rangeId, setRangeId] = useState('30d');
    const [modelFilter, setModelFilter] = useState('all');
    const [snapshot, setSnapshot] = useState({ daily: [], byModel: {}, day: {}, task: {}, session: {} });
    const [exportMsg, setExportMsg] = useState('');

    const readSnapshot = useCallback(() => {
        const liveStack = stack || (typeof window !== 'undefined' && window.__SKY_AGENT_V3__
            ? window.__SKY_AGENT_V3__.stack
            : null);
        const meter = liveStack && liveStack.meter ? liveStack.meter : null;
        if (!meter) {
            return { daily: [], byModel: {}, day: {}, task: {}, session: {} };
        }
        try {
            let daily = typeof meter.getDailyUsage === 'function' ? meter.getDailyUsage() : [];
            const day = typeof meter.getDayUsage === 'function' ? meter.getDayUsage() : {};
            const byModel = typeof meter.getByModel === 'function' ? meter.getByModel() : {};
            if ((!daily || daily.length === 0) && (toNumber(day.totalTokens) > 0 || toNumber(day.requests) > 0)) {
                daily = [{ ...day, date: dayKeyOf(new Date()), models: byModel }];
            }
            return {
                daily: Array.isArray(daily) ? daily : [],
                byModel,
                day,
                task: typeof meter.getTaskUsage === 'function' ? meter.getTaskUsage() : {},
                session: typeof meter.getSessionUsage === 'function' ? meter.getSessionUsage() : {}
            };
        } catch (e) {
            return { daily: [], byModel: {}, day: {}, task: {}, session: {} };
        }
    }, [stack]);

    const refresh = useCallback(() => {
        setSnapshot(readSnapshot());
    }, [readSnapshot]);

    useEffect(() => {
        refresh();
    }, [refresh]);

    const { daily, byModel, day } = snapshot;

    const modelOptions = useMemo(() => {
        const seen = new Set();
        daily.forEach(entry => {
            Object.keys(entry.models || {}).forEach(model => seen.add(model));
        });
        Object.keys(byModel || {}).forEach(model => seen.add(model));
        if (modelFilter !== 'all') seen.add(modelFilter);
        return ['all', ...Array.from(seen).sort((a, b) => a.localeCompare(b))];
    }, [daily, byModel, modelFilter]);

    useEffect(() => {
        if (modelFilter !== 'all' && modelOptions.indexOf(modelFilter) < 0) setModelFilter('all');
    }, [modelFilter, modelOptions]);

    const rangeData = useMemo(() => {
        const keys = rangeDayKeys(rangeId, daily);
        const byDate = new Map();
        daily.forEach(entry => { if (entry && entry.date) byDate.set(entry.date, entry); });
        const days = keys.map(date => {
            const bucket = byDate.get(date);
            const source = !bucket
                ? {}
                : (modelFilter === 'all' ? bucket : ((bucket.models && bucket.models[modelFilter]) || {}));
            const inputTokens = toNumber(source.inputTokens);
            const outputTokens = toNumber(source.outputTokens);
            const cachedTokens = toNumber(source.cachedTokens);
            const totalTokens = toNumber(source.totalTokens) || (inputTokens + outputTokens);
            return {
                date,
                inputTokens,
                outputTokens,
                cachedTokens,
                totalTokens,
                requests: toNumber(source.requests),
                cost: toNumber(source.cost),
                currency: source.currency || bucket && bucket.currency || 'USD'
            };
        });
        const totals = {
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            totalTokens: 0,
            requests: 0,
            cost: 0,
            currency: 'USD'
        };
        days.forEach(entry => {
            totals.inputTokens += entry.inputTokens;
            totals.outputTokens += entry.outputTokens;
            totals.cachedTokens += entry.cachedTokens;
            totals.totalTokens += entry.totalTokens;
            totals.requests += entry.requests;
            totals.cost += entry.cost;
            if (entry.currency) totals.currency = entry.currency;
        });

        const modelMap = new Map();
        keys.forEach(date => {
            const bucket = byDate.get(date);
            if (!bucket || !bucket.models) return;
            Object.keys(bucket.models).forEach(model => {
                if (modelFilter !== 'all' && model !== modelFilter) return;
                const source = bucket.models[model] || {};
                if (!modelMap.has(model)) {
                    modelMap.set(model, {
                        model, inputTokens: 0, outputTokens: 0, cachedTokens: 0,
                        totalTokens: 0, requests: 0, cost: 0, currency: source.currency || 'USD'
                    });
                }
                const target = modelMap.get(model);
                const inputTokens = toNumber(source.inputTokens);
                const outputTokens = toNumber(source.outputTokens);
                target.inputTokens += inputTokens;
                target.outputTokens += outputTokens;
                target.cachedTokens += toNumber(source.cachedTokens);
                target.totalTokens += toNumber(source.totalTokens) || (inputTokens + outputTokens);
                target.requests += toNumber(source.requests);
                target.cost += toNumber(source.cost);
                if (source.currency) target.currency = source.currency;
            });
        });
        const models = Array.from(modelMap.values()).sort((a, b) => b.totalTokens - a.totalTokens);
        return { keys, days, totals, models };
    }, [daily, rangeId, modelFilter]);

    const allTime = useMemo(() => {
        if (daily.length === 0) {
            return { totalTokens: toNumber(day.totalTokens), requests: toNumber(day.requests) };
        }
        return daily.reduce((acc, entry) => ({
            totalTokens: acc.totalTokens + toNumber(entry.totalTokens),
            requests: acc.requests + toNumber(entry.requests)
        }), { totalTokens: 0, requests: 0 });
    }, [daily, day]);

    const maxTokens = useMemo(() => Math.max(0, ...rangeData.days.map(entry => entry.totalTokens)), [rangeData]);
    const yMax = pickNiceMax(maxTokens);
    const isEmpty = maxTokens <= 0;
    const tickIndexes = useMemo(() => {
        const count = rangeData.days.length;
        if (count <= 1) return [0];
        if (count <= 4) return rangeData.days.map((_, index) => index);
        return Array.from(new Set([0, Math.round((count - 1) / 3), Math.round(((count - 1) * 2) / 3), count - 1]));
    }, [rangeData.days]);

    const exportCurrent = async () => {
        const csv = buildUsageCsv(rangeData.days, modelFilter);
        const suffix = `${rangeId}-${dayKeyOf(new Date())}.csv`;
        try {
            if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
                const handle = await window.showSaveFilePicker({
                    suggestedName: `sky-agent-usage-${suffix}`,
                    types: [{ description: 'CSV 文件', accept: { 'text/csv': ['.csv'] } }]
                });
                const writable = await handle.createWritable();
                await writable.write(csv);
                await writable.close();
                setExportMsg(t('已导出 CSV'));
                return;
            }
            if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(csv);
                setExportMsg(t('已复制 CSV 到剪贴板'));
                return;
            }
            setExportMsg(t('当前环境不支持导出或复制'));
        } catch (e) {
            if (e && e.name === 'AbortError') return;
            try {
                if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
                    await navigator.clipboard.writeText(csv);
                    setExportMsg(t('已复制 CSV 到剪贴板'));
                    return;
                }
            } catch (copyError) { /* ignore */ }
            setExportMsg(t('导出失败：{message}', { message: (e && e.message) || String(e) }));
        }
    };

    const totals = rangeData.totals;
    const currency = totals.currency || 'USD';
    const costSymbol = currencySymbol(currency);
    const costText = `${costSymbol}${formatCostValue(totals.cost)}`;

    return (
        <div className="sag-usage-detail" data-testid="sag-usage-detail">
            <div className="sag-usage-detail-head">
                <div className="sag-usage-detail-headtext">
                    <h2 className="sag-usage-detail-title">{t('用量信息')}</h2>
                    <p className="sag-usage-detail-sub">
                        {t('所有日期均按 GMT+8 时间显示，数据来自本机 Token 计量记录。')}
                    </p>
                </div>
                <button
                    type="button"
                    className="sag-btn sag-btn--sm"
                    onClick={() => { if (typeof onBack === 'function') onBack(); }}
                    data-testid="sag-usage-back"
                >
                    <Icon name="chevronLeft" size={13} />{t('返回账号与余额')}
                </button>
            </div>

            <div className="sag-usage-hero" data-testid="sag-usage-hero">
                <div className="sag-usage-hero-top">
                    <span className="sag-usage-hero-label">
                        {t('本机累计 Token 用量')}
                        <span className="sag-usage-info" title={t('来自本机 Token 计量记录；充值余额与账单请查看对应模型服务商控制台。')}>
                            <Icon name="info" size={13} />
                        </span>
                    </span>
                    <span className="sag-usage-hero-tag">{t('本地统计 · 刷新不重置')}</span>
                </div>
                <div className="sag-usage-hero-value" data-testid="sag-usage-hero-total">
                    {formatNumber(allTime.totalTokens)} <span>tokens</span>
                </div>
                <div className="sag-usage-hero-sub">
                    {t('累计 {count} 次请求', { count: formatNumber(allTime.requests) })} · {t('充值余额与计费账单由各模型服务商提供')}
                </div>
            </div>

            <div className="sag-usage-toolbar">
                <div className="sag-usage-filters">
                    <label className="sag-usage-pill">
                        <span className="sag-usage-pill-label">{t('时间维度')}</span>
                        <span className="sag-usage-pill-select">
                            <select
                                value={rangeId}
                                onChange={e => setRangeId(e.target.value)}
                                data-testid="sag-usage-range"
                                aria-label={t('时间维度')}
                            >
                                {RANGE_OPTIONS.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
                            </select>
                            <Icon name="chevronDown" size={13} />
                        </span>
                    </label>
                    <label className="sag-usage-pill">
                        <span className="sag-usage-pill-label">{t('模型')}</span>
                        <span className="sag-usage-pill-select">
                            <select
                                value={modelFilter}
                                onChange={e => setModelFilter(e.target.value)}
                                data-testid="sag-usage-model-filter"
                                aria-label={t('模型')}
                            >
                                <option value="all">{t('全部模型')}</option>
                                {modelOptions.filter(model => model !== 'all').map(model => (
                                    <option key={model} value={model}>{model}</option>
                                ))}
                            </select>
                            <Icon name="chevronDown" size={13} />
                        </span>
                    </label>
                </div>
                <div className="sag-usage-toolbar-actions">
                    {exportMsg ? <span className="sag-usage-export-msg" data-testid="sag-usage-export-msg">{exportMsg}</span> : null}
                    <button
                        type="button"
                        className="sag-btn sag-btn--ghost sag-btn--sm sag-usage-refresh-btn"
                        onClick={refresh}
                        title={t('刷新用量')}
                        aria-label={t('刷新用量')}
                        data-testid="sag-usage-refresh"
                    >
                        <Icon name="refresh" size={14} />
                    </button>
                    <button
                        type="button"
                        className="sag-btn sag-btn--sm sag-usage-export-btn"
                        onClick={exportCurrent}
                        data-testid="sag-usage-export"
                    >
                        {t('导出')}
                    </button>
                </div>
            </div>

            <div className="sag-usage-summary-grid">
                <div className="sag-usage-stat-card" data-testid="sag-usage-summary-cost">
                    <span className="sag-usage-stat-label">
                        {t('估算消费金额')}
                        <span className="sag-usage-info" title={t('按内置价格表估算；未配置价格的模型记为 0，实际以服务商账单为准。')}>
                            <Icon name="info" size={12} />
                        </span>
                    </span>
                    <div className="sag-usage-stat-value">
                        <strong>{costText}</strong>
                        <span>{currency}</span>
                    </div>
                </div>
                <div className="sag-usage-stat-card" data-testid="sag-usage-summary-requests">
                    <span className="sag-usage-stat-label">{t('API 请求次数')}</span>
                    <div className="sag-usage-stat-value">
                        <strong>{formatNumber(totals.requests)}</strong>
                        <span>{t('次')}</span>
                    </div>
                </div>
                <div className="sag-usage-stat-card" data-testid="sag-usage-summary-tokens">
                    <span className="sag-usage-stat-label">Tokens</span>
                    <div className="sag-usage-stat-value">
                        <strong>{formatNumber(totals.totalTokens)}</strong>
                    </div>
                    <span className="sag-usage-stat-sub">
                        {t('输入 {input} · 输出 {output}', {
                            input: formatNumber(totals.inputTokens),
                            output: formatNumber(totals.outputTokens)
                        })}
                    </span>
                </div>
            </div>

            <div className="sag-usage-card" data-testid="sag-usage-chart-card">
                <div className="sag-usage-card-head">
                    <span className="sag-usage-card-title">{t('Tokens 用量趋势')}</span>
                    <span className="sag-usage-card-unit">{t('单位：tokens')}</span>
                </div>
                <div className="sag-usage-chart" data-testid="sag-usage-chart">
                    <div className="sag-usage-chart-body">
                        <div className="sag-usage-ylabels">
                            <span>{formatNumber(yMax)}</span>
                            <span>{formatNumber(yMax / 2)}</span>
                            <span>0</span>
                        </div>
                        <div className="sag-usage-plot">
                            <div className="sag-usage-gridlines" aria-hidden="true"><i /><i /><i /></div>
                            <div className={`sag-usage-bars${rangeData.days.length === 1 ? ' is-single' : ''}`}>
                                {rangeData.days.map(entry => {
                                    const heightPct = yMax > 0 ? Math.min(100, (entry.totalTokens / yMax) * 100) : 0;
                                    return (
                                        <div
                                            key={entry.date}
                                            className="sag-usage-bar-slot"
                                            title={`${entry.date} · ${formatNumber(entry.totalTokens)} tokens · ${formatNumber(entry.requests)} ${t('次请求')}`}
                                        >
                                            {entry.totalTokens > 0 ? (
                                                <span
                                                    className="sag-usage-bar"
                                                    style={{ height: `${Math.max(1.5, heightPct)}%` }}
                                                    data-testid="sag-usage-bar"
                                                />
                                            ) : null}
                                        </div>
                                    );
                                })}
                            </div>
                            {isEmpty ? <div className="sag-usage-empty" data-testid="sag-usage-chart-empty">{t('暂无数据')}</div> : null}
                        </div>
                    </div>
                    <div className={`sag-usage-xlabels${tickIndexes.length === 1 ? ' is-single' : ''}`} aria-hidden="true">
                        {tickIndexes.map(index => {
                            const date = rangeData.days[index] ? rangeData.days[index].date : '';
                            const parts = date.split('-');
                            return <span key={index}>{parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : ''}</span>;
                        })}
                    </div>
                </div>
            </div>

            <div className="sag-usage-card sag-usage-table-card" data-testid="sag-usage-models-table">
                <div className="sag-usage-card-head">
                    <span className="sag-usage-card-title">{t('按模型统计')}</span>
                    <span className="sag-usage-card-unit">{t('当前时间范围')}</span>
                </div>
                <div className="sag-usage-table-wrap">
                    <table className="sag-usage-table">
                        <thead>
                            <tr>
                                <th>{t('模型')}</th>
                                <th>{t('请求次数')}</th>
                                <th>{t('输入 Tokens')}</th>
                                <th>{t('输出 Tokens')}</th>
                                <th>{t('合计 Tokens')}</th>
                                <th>{t('估算费用')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rangeData.models.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className="sag-usage-table-empty">{t('暂无数据')}</td>
                                </tr>
                            ) : rangeData.models.map(row => (
                                <tr key={row.model}>
                                    <td className="sag-usage-model-name">{row.model}</td>
                                    <td>{formatNumber(row.requests)}</td>
                                    <td>{formatNumber(row.inputTokens)}</td>
                                    <td>{formatNumber(row.outputTokens)}</td>
                                    <td className="sag-usage-total-cell">{formatNumber(row.totalTokens)}</td>
                                    <td>{formatCostCompact(row.cost, row.currency)} {row.currency}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}