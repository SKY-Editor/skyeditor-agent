/**
 * SKY Agent v4 UI — 设置弹窗（R14：参考 DeepSeekHarness 设置弹窗重构）
 * ---------------------------------------------------------------------------
 * 左侧竖排导航：账号与余额 / 通用设置 / 模型 / Agent 预设；
 * 右侧内容区：
 *   - 账号与余额：创客次元账号授权状态 + 本机真实 Token 用量（不伪造充值余额）
 *   - 通用设置：默认启动页 + 阅读排版（字号、行距）
 *   - 模型：内嵌完整模型配置页 ModelSettingsPage（原独立页面全部功能保留）
 *   - Agent 预设：命名语言
 * 右上角「打开配置文件」：在弹窗内查看当前本地配置快照（不含 API Key），可复制 JSON。
 * focusKey='startPage' 时自动切到「通用设置」并高亮默认启动页分组（首页恢复提示「此处」直达）。
 */
import React, { useState, useEffect, useCallback } from 'react';
import { t } from '../../i18n/index.js';
import { START_PAGES, DEFAULT_TYPO, TYPO_LIMITS, normalizeTypo } from '../storage.js';
import { loadModelConfig } from '../../v3/model/modelStore.js';
import { Icon } from './primitives.jsx';
import ModelSettingsPage from './ModelSettingsPage.jsx';
import UsageDetailView from './UsageDetailView.jsx';

const NAMING_LANGUAGE_OPTIONS = [
    { value: 'auto', label: t('视情况（推荐）'), desc: t('默认中文，涉及英文专有名词/算法名时使用英文，需要兼顾时中英混合') },
    { value: 'zh', label: t('中文'), desc: t('变量、广播、自定义积木等一律使用中文名称') },
    { value: 'en', label: t('英文'), desc: t('一律使用英文名称，保持 Scratch 社区惯例（小写/下划线）') },
    { value: 'mixed', label: t('中英混合'), desc: t('主体概念用中文，技术/缩写概念用英文') }
];

const START_PAGE_OPTIONS = [
    { value: 'newchat', label: t('新建会话'), desc: t('每次都先进入新会话页面，直接开始新的对话（默认）') },
    { value: 'home', label: t('打开首页'), desc: t('每次都从首页信息流开始，查看最近的会话与项目动态') },
    { value: 'last', label: t('上次会话'), desc: t('自动继续上一次关闭时的会话') },
    { value: 'picker', label: t('选择会话'), desc: t('先列出历史会话，由你挑选这次要进入哪一个') }
];

const SETTINGS_TABS = [
    { id: 'account', label: t('账号与余额'), icon: 'user' },
    { id: 'general', label: t('通用设置'), icon: 'settings' },
    { id: 'model', label: t('模型'), icon: 'model' },
    { id: 'agent', label: t('Agent 预设'), icon: 'spark' }
];

const SETTINGS_TAB_IDS = SETTINGS_TABS.map(item => item.id);

const formatNumber = value => Number(value || 0).toLocaleString('en-US');

function buildConfigSnapshot(agent, typo) {
    const modelConfig = loadModelConfig() || { version: 1, providers: [], routing: {} };
    return JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        agent: {
            provider: agent.provider || '',
            baseUrl: agent.baseUrl || '',
            modelName: agent.modelName || '',
            deepThinkSupported: !!agent.deepThinkSupported,
            namingLanguage: agent.namingLanguage || 'auto',
            startPage: agent.startPage || 'newchat'
        },
        typography: normalizeTypo(typo),
        models: modelConfig,
        secrets: 'API Key 等密钥保存在本机 localStorage（sky-agent-secret:*），不写入此配置文件。'
    }, null, 2);
}

export default function SettingsDialog({
    agent,
    onChange,
    onClose,
    typo,
    onTypoChange,
    onResetTypo,
    focusKey,
    focusNonce,
    initialTab = 'general',
    account,
    onRequestAccountAuth,
    onRevokeAccount,
    stack,
    onModelConfigChanged
}) {
    const [tab, setTab] = useState(() => (SETTINGS_TAB_IDS.indexOf(initialTab) >= 0 ? initialTab : 'general'));
    const [focusGroup, setFocusGroup] = useState(focusKey || null);
    const [configOpen, setConfigOpen] = useState(false);
    const [usageDetailOpen, setUsageDetailOpen] = useState(false);
    const [configText, setConfigText] = useState('');
    const [configCopied, setConfigCopied] = useState(false);
    const [usageSnapshot, setUsageSnapshot] = useState(null);

    const set = patch => onChange(prev => ({ ...(prev || {}), ...patch }));
    const naming = agent.namingLanguage || 'auto';
    const startPage = START_PAGES.indexOf(agent.startPage) >= 0 ? agent.startPage : 'newchat';
    const typoValue = normalizeTypo(typo);
    const setTypo = patch => {
        if (onTypoChange) onTypoChange(normalizeTypo({ ...typoValue, ...patch }));
    };
    const resetTypo = () => {
        if (onResetTypo) onResetTypo();
        else if (onTypoChange) onTypoChange({ ...DEFAULT_TYPO });
    };

    const acc = account || {};
    const loggedIn = !!acc.loggedIn;
    const granted = !!acc.granted;
    // 未授权 / 取消授权后不展示创客次元头像与 ID，改用默认头像与默认用户名称
    const showIdentity = loggedIn && granted;
    const accountAvatar = showIdentity ? (acc.avatar || '') : '';
    const accountInitial = showIdentity ? (acc.initial || '') : '';
    const accountNameText = showIdentity
        ? (acc.displayName || t('创客次元用户'))
        : (loggedIn ? t('默认用户') : t('未登录创客次元账号'));

    const refreshUsage = useCallback(() => {
        const liveStack = stack || (typeof window !== 'undefined' && window.__SKY_AGENT_V3__
            ? window.__SKY_AGENT_V3__.stack
            : null);
        const meter = liveStack && liveStack.meter ? liveStack.meter : null;
        if (!meter) {
            setUsageSnapshot(null);
            return;
        }
        try {
            setUsageSnapshot({
                task: meter.getTaskUsage(),
                session: meter.getSessionUsage(),
                day: meter.getDayUsage()
            });
        } catch (e) {
            setUsageSnapshot(null);
        }
    }, [stack]);

    const dayUsage = (usageSnapshot && usageSnapshot.day) || {};
    const sessionUsage = (usageSnapshot && usageSnapshot.session) || {};
    const taskUsage = (usageSnapshot && usageSnapshot.task) || {};

    useEffect(() => {
        if (SETTINGS_TAB_IDS.indexOf(initialTab) >= 0) setTab(initialTab);
        setConfigOpen(false);
        setUsageDetailOpen(false);
    }, [initialTab]);

    // 恢复提示「此处」直达：切到「通用设置」并短时高亮「默认启动页」分组
    useEffect(() => {
        if (!focusKey) return undefined;
        setConfigOpen(false);
        setUsageDetailOpen(false);
        setTab('general');
        setFocusGroup(focusKey);
        const timer = window.setTimeout(() => setFocusGroup(null), 2400);
        return () => window.clearTimeout(timer);
    }, [focusKey, focusNonce]);

    // 账号与模型页签打开时刷新真实 Token 用量
    useEffect(() => {
        if (!configOpen && (tab === 'account' || tab === 'model')) refreshUsage();
    }, [tab, configOpen, usageDetailOpen, refreshUsage]);

    const openConfig = () => {
        if (configOpen) {
            setConfigOpen(false);
            return;
        }
        setConfigText(buildConfigSnapshot(agent, typoValue));
        setConfigCopied(false);
        setConfigOpen(true);
    };

    const copyConfig = async () => {
        const text = configText;
        try {
            if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
            } else if (typeof document !== 'undefined') {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
            }
            setConfigCopied(true);
            window.setTimeout(() => setConfigCopied(false), 1800);
        } catch (e) {
            setConfigCopied(false);
        }
    };

    // Esc 关闭弹窗（配置文件视图先返回；选择模型弹窗打开时不关闭设置）
    useEffect(() => {
        const onKey = e => {
            if (e.key !== 'Escape') return;
            if (typeof document !== 'undefined' && document.querySelector('.sag-mdiscover-card')) return;
            e.stopPropagation();
            if (configOpen) {
                setConfigOpen(false);
                return;
            }
            if (typeof onClose === 'function') onClose();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [onClose, configOpen]);

    const selectTab = id => {
        setConfigOpen(false);
        setUsageDetailOpen(false);
        setTab(id);
    };

    return (
        <div
            className="sag-modal"
            role="presentation"
            onMouseDown={e => { if (e.target === e.currentTarget && typeof onClose === 'function') onClose(); }}
        >
            <div
                className="sag-modal-card sag-settings-card"
                role="dialog"
                aria-modal="true"
                aria-label={t('设置')}
                data-testid="sag-settings"
            >
                <div className="sag-modal-head sag-settings-head">
                    <span className="sag-modal-title sag-settings-title">{t('设置')}</span>
                    <button
                        type="button"
                        className={`sag-settings-configbtn${configOpen ? ' is-active' : ''}`}
                        onClick={openConfig}
                        title={configOpen ? t('返回设置') : t('打开配置文件')}
                        data-testid="sag-settings-open-config"
                    >
                        {configOpen ? t('返回设置') : t('打开配置文件')}
                    </button>
                    <button
                        type="button"
                        className="sag-iconbtn"
                        onClick={() => { if (typeof onClose === 'function') onClose(); }}
                        title={t('关闭')}
                        aria-label={t('关闭')}
                        data-testid="sag-settings-close"
                    >
                        <Icon name="close" size={16} />
                    </button>
                </div>

                <div className="sag-modal-body sag-settings-body">
                    <div className="sag-settings-nav" role="tablist" aria-label={t('设置分组')}>
                        {SETTINGS_TABS.map(item => (
                            <button
                                key={item.id}
                                type="button"
                                role="tab"
                                aria-selected={!configOpen && tab === item.id}
                                className={`sag-settings-nav-item${!configOpen && tab === item.id ? ' is-active' : ''}`}
                                onClick={() => selectTab(item.id)}
                                data-testid={`sag-set-tab-${item.id}`}
                            >
                                <Icon name={item.icon} size={16} />
                                <span>{item.label}</span>
                            </button>
                        ))}
                    </div>

                    {configOpen ? (
                        <div className="sag-settings-pane" data-testid="sag-settings-config-pane">
                            <div className="sag-settings-section-head">
                                <h3 className="sag-set-title">{t('配置文件')}</h3>
                                <p className="sag-set-desc">{t('当前保存在本机的 Agent 配置快照，不包含 API Key 等密钥。')}</p>
                            </div>
                            <pre className="sag-config-pre" data-testid="sag-settings-config-pre">{configText}</pre>
                            <div className="sag-config-actions">
                                <span className="sag-field-hint">
                                    {t('模型配置保存在 sky-agent-model-config-v1，密钥单独保存在本机。')}
                                </span>
                                <button type="button" className="sag-btn sag-btn--sm" onClick={copyConfig} data-testid="sag-settings-config-copy">
                                    {configCopied ? t('已复制') : t('复制 JSON')}
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div
                            className={`sag-settings-pane${tab === 'model' ? ' sag-settings-pane--model' : ''}`}
                            data-testid={`sag-set-pane-${tab}`}
                        >
                            {tab === 'account' && (
                                usageDetailOpen ? (
                                    <UsageDetailView
                                        stack={stack}
                                        onBack={() => { setUsageDetailOpen(false); refreshUsage(); }}
                                    />
                                ) : (
                                <>
                                    <div className="sag-set-card sag-account-card" data-testid="sag-account-card">
                                        <div className="sag-account-row">
                                            <span className="sag-account-avatar" aria-hidden="true">
                                                {accountAvatar
                                                    ? <img src={accountAvatar} alt="" />
                                                    : (accountInitial ? accountInitial : <Icon name="user" size={18} />)}
                                            </span>
                                            <div className="sag-account-main">
                                                <span className="sag-account-name" data-testid="sag-account-name">
                                                    {accountNameText}
                                                </span>
                                                <span className="sag-account-sub">
                                                    {loggedIn
                                                        ? (granted ? t('已授权 Agent 使用账号资料') : t('尚未授权 Agent 使用账号资料'))
                                                        : t('登录后可授权 Agent 使用账号资料')}
                                                </span>
                                            </div>
                                            {loggedIn ? (
                                                granted ? (
                                                    <button
                                                        type="button"
                                                        className="sag-btn sag-btn--ghost sag-btn--sm"
                                                        onClick={() => { if (typeof onRevokeAccount === 'function') onRevokeAccount(); }}
                                                        data-testid="sag-account-revoke"
                                                    >
                                                        {t('取消授权')}
                                                    </button>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        className="sag-btn sag-btn--sm"
                                                        onClick={() => { if (typeof onRequestAccountAuth === 'function') onRequestAccountAuth(); }}
                                                        data-testid="sag-account-authorize"
                                                    >
                                                        {t('授权使用账号')}
                                                    </button>
                                                )
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="sag-btn sag-btn--sm"
                                                    disabled={!!acc.busy}
                                                    onClick={() => { if (typeof onRequestAccountAuth === 'function') onRequestAccountAuth(); }}
                                                    data-testid="sag-account-login"
                                                >
                                                    {acc.busy ? t('登录中…') : t('登录账号')}
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    <div className="sag-set-card sag-usage-card" data-testid="sag-account-usage">
                                        <div className="sag-usage-head">
                                            <span className="sag-usage-title">{t('本地 Token 用量')}</span>
                                            <strong className="sag-usage-total" data-testid="sag-account-usage-total">
                                                {formatNumber(dayUsage.totalTokens)} <em>tokens</em>
                                            </strong>
                                        </div>
                                        <div className="sag-usage-sub">
                                            {t('今日')} · {t('入')} {formatNumber(dayUsage.inputTokens)} · {t('出')} {formatNumber(dayUsage.outputTokens)}
                                            {' · '}{Number(dayUsage.requests || 0)} {t('次请求')}
                                        </div>
                                        <div className="sag-usage-grid">
                                            <div>
                                                <span>{t('本任务')}</span>
                                                <strong>{formatNumber(taskUsage.totalTokens)}</strong>
                                            </div>
                                            <div>
                                                <span>{t('本会话')}</span>
                                                <strong>{formatNumber(sessionUsage.totalTokens)}</strong>
                                            </div>
                                            <div>
                                                <span>{t('今日')}</span>
                                                <strong>{formatNumber(dayUsage.totalTokens)}</strong>
                                            </div>
                                        </div>
                                        <div className="sag-usage-actions">
                                            <button
                                                type="button"
                                                className="sag-btn sag-btn--ghost sag-btn--sm"
                                                onClick={refreshUsage}
                                                data-testid="sag-account-usage-refresh"
                                            >
                                                <Icon name="refresh" size={13} />{t('刷新')}
                                            </button>
                                            <button
                                                type="button"
                                                className="sag-btn sag-btn--sm"
                                                onClick={() => setUsageDetailOpen(true)}
                                                data-testid="sag-account-usage-detail"
                                            >
                                                {t('查询用量')}
                                            </button>
                                        </div>
                                    </div>
                                    <p className="sag-set-footnote">
                                        {t('用量统计保存在本机浏览器；余额、充值与计费账单由各模型服务商提供。')}
                                    </p>
                                </>
                                )
                            )}

                            {tab === 'general' && (
                                <>
                                    <section className="sag-settings-section">
                                        <div className="sag-settings-section-head">
                                            <h3 className="sag-set-title">{t('默认启动页')}</h3>
                                            <p className="sag-set-desc">
                                                {t('决定每次打开 Agent 时先看到什么。「新建会话」会直接打开一个空白新会话；选择「上次会话」且没有历史会话时，将显示首页信息流。')}
                                            </p>
                                        </div>
                                        <div className="sag-card" data-testid="sag-startpage-group">
                                            {START_PAGE_OPTIONS.map(opt => (
                                                <button
                                                    key={opt.value}
                                                    type="button"
                                                    className={`sag-choice${startPage === opt.value ? ' is-active' : ''}${focusGroup === 'startPage' && opt.value === startPage ? ' is-focus' : ''}`}
                                                    aria-pressed={startPage === opt.value}
                                                    onClick={() => set({ startPage: opt.value })}
                                                    data-testid={`sag-startpage-${opt.value}`}
                                                >
                                                    <span className="sag-choice-radio" aria-hidden="true" />
                                                    <span className="sag-choice-text">
                                                        <span className="sag-choice-label">
                                                            {opt.label}
                                                            {opt.value === 'newchat' ? <span className="sag-tag">{t('默认')}</span> : null}
                                                        </span>
                                                        <span className="sag-choice-desc">{opt.desc}</span>
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                        <p className="sag-field-hint">
                                            {t('当前选择：{choice}。设置即时生效，下次打开 Agent 时按此执行。', {
                                                choice: (START_PAGE_OPTIONS.filter(o => o.value === startPage)[0] || START_PAGE_OPTIONS[0]).label
                                            })}
                                        </p>
                                    </section>

                                    <section className="sag-settings-section" data-testid="sag-typography-section">
                                        <div className="sag-settings-section-head">
                                            <h3 className="sag-set-title">{t('阅读排版')}</h3>
                                            <p className="sag-set-desc">
                                                {t('调整对话正文字号与行间距，拖动即实时预览；设置保存在本地浏览器，刷新后保持。')}
                                            </p>
                                        </div>
                                        <div className="sag-card">
                                            <div className="sag-range-row">
                                                <div className="sag-range-head">
                                                    <span>{t('正文字号')}</span>
                                                    <span>{typoValue.fontSize} px</span>
                                                </div>
                                                <input
                                                    type="range"
                                                    className="sag-range"
                                                    min={TYPO_LIMITS.fontSize.min}
                                                    max={TYPO_LIMITS.fontSize.max}
                                                    step={TYPO_LIMITS.fontSize.step}
                                                    value={typoValue.fontSize}
                                                    onChange={e => setTypo({ fontSize: Number(e.target.value) })}
                                                />
                                                <div className="sag-range-scale"><span>13</span><span>15</span><span>18</span></div>
                                            </div>
                                            <div className="sag-range-row">
                                                <div className="sag-range-head">
                                                    <span>{t('行间距')}</span>
                                                    <span>{typoValue.lineHeight.toFixed(2)}</span>
                                                </div>
                                                <input
                                                    type="range"
                                                    className="sag-range"
                                                    min={TYPO_LIMITS.lineHeight.min}
                                                    max={TYPO_LIMITS.lineHeight.max}
                                                    step={TYPO_LIMITS.lineHeight.step}
                                                    value={typoValue.lineHeight}
                                                    onChange={e => setTypo({ lineHeight: Number(e.target.value) })}
                                                />
                                                <div className="sag-range-scale"><span>1.35</span><span>1.55</span><span>1.90</span></div>
                                            </div>
                                            <div
                                                className="sag-typo-preview"
                                                style={{ fontSize: `${typoValue.fontSize}px`, lineHeight: typoValue.lineHeight }}
                                            >
                                                {t('预览：这是 AI 回答正文的显示效果，字号与行距会同步应用到对话内容区，可拖动滑杆实时对比。')}
                                            </div>
                                            <div className="sag-btn-row">
                                                <button type="button" className="sag-btn sag-btn--sm" onClick={resetTypo}>
                                                    {t('恢复默认（{size}px / {line}）', { size: DEFAULT_TYPO.fontSize, line: DEFAULT_TYPO.lineHeight })}
                                                </button>
                                            </div>
                                        </div>
                                    </section>
                                </>
                            )}

                            {tab === 'model' && (
                                <ModelSettingsPage
                                    embedded
                                    onConfigChanged={onModelConfigChanged}
                                />
                            )}

                            {tab === 'agent' && (
                                <section className="sag-settings-section">
                                    <div className="sag-settings-section-head">
                                        <h3 className="sag-set-title">{t('命名语言')}</h3>
                                        <p className="sag-set-desc">
                                            {t('控制 Agent 创建的自定义积木、变量、列表、广播等名称使用的语言。')}
                                        </p>
                                    </div>
                                    <div className="sag-naming-group">
                                        {NAMING_LANGUAGE_OPTIONS.map(opt => (
                                            <label key={opt.value} className={`sag-naming-option${naming === opt.value ? ' is-active' : ''}`}>
                                                <input
                                                    type="radio"
                                                    name="sag-namingLanguage"
                                                    checked={naming === opt.value}
                                                    onChange={() => set({ namingLanguage: opt.value })}
                                                />
                                                <span className="sag-naming-label">{opt.label}</span>
                                                <span className="sag-naming-desc">{opt.desc}</span>
                                            </label>
                                        ))}
                                    </div>
                                    <p className="sag-field-hint">
                                        {t('此设置会写入系统提示词并立即生效；如在当前对话里直接指定了命名方式，以最新指令为准。')}
                                    </p>
                                </section>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}