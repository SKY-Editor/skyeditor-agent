/**
 * SKY Agent v4 UI — 插件页（R45 / R46）
 * ---------------------------------------------------------------------------
 * 对齐 DeepSeek Harness 插件页形态：
 *  - 页头：标题 / 副标题 / 信息提示；右上角「刷新」与「+ 添加插件」分裂按钮
 *  - 内置插件配置：工作区文件 / 新建终端 / Agent 循环 / 重复调用保护 / 会话自动命名
 *  - 添加插件菜单：安装第三方插件（打开安装弹窗）/ 让 Agent 创建插件（创造模式新会话）
 *  - 安装弹窗：npm 包名 / GitHub 仓库 / 本地目录输入、安装引导与示例、安装源下拉、风险提示
 *  - 第三方插件：桌面版通过宿主 plugin-manager 真实安装、加载、启停、移除并接入 Agent 工具；
 *    浏览器环境缺少宿主时给出明确错误，不伪造安装成功
 */
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './primitives.jsx';
import {
    PLUGIN_LIMITS,
    loadInstalledPlugins,
    loadPluginSettings,
    saveInstalledPlugins,
    savePluginSettings,
    setInstalledPluginEnabled,
    validatePluginInstallInput
} from './pluginSettings.js';
import {
    installHostPlugin,
    isPluginHostAvailable,
    listHostPlugins,
    removeHostPlugin,
    setHostPluginEnabled
} from './pluginHost.js';

const CONFIG_META = {
    loop: {
        key: 'loop',
        title: 'Agent 循环',
        desc: '限制单轮任务最多执行的模型步数。达到上限后会保留最后一步的工具结果，可发送「继续」接着处理。',
        hint: '默认 64 步；数值越大，单轮可自动处理的任务越长。',
        min: PLUGIN_LIMITS.loopMaxSteps.min,
        max: PLUGIN_LIMITS.loopMaxSteps.max,
        unit: '步',
        presets: [16, 32, 64, 128]
    },
    repeat: {
        key: 'repeat',
        title: '重复调用保护',
        desc: '同一工具与参数连续执行达到上限时阻止继续重复，并提示模型改用其它方式或检查上次结果。',
        hint: '默认 2 次；只统计连续相同的调用，中途执行其它工具会重新计数。',
        min: PLUGIN_LIMITS.toolRepeatLimit.min,
        max: PLUGIN_LIMITS.toolRepeatLimit.max,
        unit: '次',
        presets: [1, 2, 3, 5]
    }
};

const SOURCE_LABEL = {
    mirror: '中国大陆镜像源',
    custom: '自定义地址'
};

function AddPluginDialog({ onClose, onInstalled }) {
    const [value, setValue] = useState('');
    const [guideOpen, setGuideOpen] = useState(false);
    const [source, setSource] = useState('mirror');
    const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
    const [customSource, setCustomSource] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [installing, setInstalling] = useState(false);
    const inputRef = useRef(null);
    const customRef = useRef(null);
    const sourceWrapRef = useRef(null);

    useEffect(() => {
        if (inputRef.current) {
            try { inputRef.current.focus(); } catch (e) { /* ignore */ }
        }
    }, []);

    useEffect(() => {
        const onKey = e => {
            if (e.key !== 'Escape') return;
            if (sourceMenuOpen) {
                setSourceMenuOpen(false);
                return;
            }
            if (installing) return;
            if (typeof onClose === 'function') onClose();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [sourceMenuOpen, onClose, installing]);

    useEffect(() => {
        if (!sourceMenuOpen) return undefined;
        const onDown = e => {
            if (sourceWrapRef.current && !sourceWrapRef.current.contains(e.target)) {
                setSourceMenuOpen(false);
            }
        };
        document.addEventListener('pointerdown', onDown, true);
        return () => document.removeEventListener('pointerdown', onDown, true);
    }, [sourceMenuOpen]);

    const chooseMirror = () => {
        setSource('mirror');
        setSourceMenuOpen(false);
        setError('');
    };

    const chooseCustom = () => {
        setSource('custom');
        setSourceMenuOpen(true);
        setError('');
        window.requestAnimationFrame(() => {
            if (customRef.current) {
                try { customRef.current.focus(); } catch (e) { /* ignore */ }
            }
        });
    };

    const submit = async e => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (installing) return;
        const check = validatePluginInstallInput(value);
        if (!check.ok) {
            setError(check.message);
            setNotice('');
            if (inputRef.current) {
                try { inputRef.current.focus(); } catch (err) { /* ignore */ }
            }
            return;
        }
        let registry;
        if (source === 'custom') {
            const url = String(customSource || '').trim();
            if (!/^https?:\/\/\S+$/i.test(url)) {
                setError('请输入以 http:// 或 https:// 开头的自定义安装源地址');
                setNotice('');
                setSourceMenuOpen(true);
                window.requestAnimationFrame(() => {
                    if (customRef.current) {
                        try { customRef.current.focus(); } catch (err) { /* ignore */ }
                    }
                });
                return;
            }
            registry = url;
        }
        setError('');
        setNotice('正在安装并加载插件，请稍候…');
        setInstalling(true);
        let result;
        try {
            result = await installHostPlugin({input: check.value, registry});
        } catch (err) {
            result = {ok: false, error: {message: err && err.message ? err.message : String(err)}};
        }
        setInstalling(false);
        if (!result || !result.ok) {
            setNotice('');
            setError((result && result.error && result.error.message) || '插件安装失败，请检查来源或网络后重试');
            return;
        }
        setNotice('');
        if (typeof onInstalled === 'function') onInstalled(result);
        if (typeof onClose === 'function') onClose();
    };

    const kind = validatePluginInstallInput(value).kind;
    const kindHint = !value.trim() || !kind
        ? ''
        : kind === 'npm' ? '识别为 npm 包名' : kind === 'github' ? '识别为 GitHub 仓库' : '识别为本地目录';

    return (
        <div
            className="sag-modal sag-plugin-modal"
            role="presentation"
            data-testid="sag-addplug-modal"
            onClick={() => { if (!installing && typeof onClose === 'function') onClose(); }}
        >
            <form
                className="sag-addplug-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="添加插件"
                noValidate
                onClick={e => e.stopPropagation()}
                onSubmit={submit}
            >
                <div className="sag-addplug-head">
                    <h3 className="sag-addplug-title">添加插件</h3>
                    <button
                        type="button"
                        className="sag-iconbtn sag-addplug-close"
                        onClick={onClose}
                        disabled={installing}
                        aria-label="关闭"
                        title="关闭"
                        data-testid="sag-addplug-close"
                    >
                        <Icon name="close" size={16} />
                    </button>
                </div>
                <p className="sag-addplug-lead">输入插件的包名、GitHub 仓库地址或本地目录路径。</p>
                <div className="sag-addplug-input-wrap">
                    <input
                        ref={inputRef}
                        type="text"
                        className={`sag-addplug-input${error ? ' is-error' : ''}`}
                        value={value}
                        onChange={e => {
                            setValue(e.target.value);
                            setError('');
                            setNotice('');
                        }}
                        placeholder="例如 dsh-plugin-whale-pet"
                        spellCheck={false}
                        autoComplete="off"
                        aria-label="插件包名、GitHub 仓库地址或本地目录路径"
                        aria-invalid={error ? 'true' : undefined}
                        data-testid="sag-addplug-input"
                    />
                    {kindHint && !error ? (
                        <span className="sag-addplug-kind" data-testid="sag-addplug-kind">{kindHint}</span>
                    ) : null}
                </div>
                {error ? (
                    <div className="sag-addplug-error" role="alert" data-testid="sag-addplug-error">
                        <Icon name="error" size={14} />
                        <span>{error}</span>
                    </div>
                ) : null}

                <div className="sag-addplug-row">
                    <button
                        type="button"
                        className={`sag-addplug-guide-toggle${guideOpen ? ' is-open' : ''}`}
                        onClick={() => setGuideOpen(v => !v)}
                        aria-expanded={guideOpen}
                        data-testid="sag-addplug-guide-toggle"
                    >
                        <Icon name="chevronDown" size={14} />
                        <span>{guideOpen ? '收起引导' : '插件安装引导和示例'}</span>
                    </button>
                    <div className="sag-addplug-source-wrap" ref={sourceWrapRef}>
                        <button
                            type="button"
                            className={`sag-addplug-source-toggle${sourceMenuOpen ? ' is-open' : ''}`}
                            onClick={() => setSourceMenuOpen(v => !v)}
                            aria-haspopup="listbox"
                            aria-expanded={sourceMenuOpen}
                            aria-label={`安装源：${SOURCE_LABEL[source]}`}
                            data-testid="sag-addplug-source-toggle"
                        >
                            <span className="sag-addplug-source-caption">安装源</span>
                            <span className="sag-addplug-source-name">{SOURCE_LABEL[source]}</span>
                            <Icon name="chevronDown" size={14} />
                        </button>
                        {sourceMenuOpen ? (
                            <div
                                className="sag-addplug-source-menu"
                                role="listbox"
                                aria-label="插件安装源"
                                data-testid="sag-addplug-source-menu"
                            >
                                <button
                                    type="button"
                                    role="option"
                                    aria-selected={source === 'mirror'}
                                    className={`sag-addplug-source-option${source === 'mirror' ? ' is-selected' : ''}`}
                                    onClick={chooseMirror}
                                    data-testid="sag-addplug-source-mirror"
                                >
                                    <span className={`sag-addplug-radio${source === 'mirror' ? ' is-on' : ''}`} aria-hidden="true"><i /></span>
                                    <span className="sag-addplug-option-text">
                                        <strong>中国大陆镜像源</strong>
                                        <em>registry.npmmirror.com</em>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    role="option"
                                    aria-selected={source === 'custom'}
                                    className={`sag-addplug-source-option${source === 'custom' ? ' is-selected' : ''}`}
                                    onClick={chooseCustom}
                                    data-testid="sag-addplug-source-custom"
                                >
                                    <span className={`sag-addplug-radio${source === 'custom' ? ' is-on' : ''}`} aria-hidden="true"><i /></span>
                                    <span className="sag-addplug-option-text">
                                        <strong>自定义地址</strong>
                                    </span>
                                </button>
                                {source === 'custom' ? (
                                    <div className="sag-addplug-custom">
                                        <input
                                            ref={customRef}
                                            type="url"
                                            className="sag-addplug-custom-input"
                                            value={customSource}
                                            onChange={e => { setCustomSource(e.target.value); setError(''); }}
                                            placeholder="https://npm.example.com/"
                                            spellCheck={false}
                                            autoComplete="off"
                                            aria-label="自定义安装源地址"
                                            data-testid="sag-addplug-source-input"
                                        />
                                        <p>填写内网或私有 npm 源地址，以 http:// 或 https:// 开头。若为需要登录的源，请把凭据放在本机的 ~/.npmrc 里。</p>
                                    </div>
                                ) : null}
                            </div>
                        ) : null}
                    </div>
                </div>

                {guideOpen ? (
                    <div className="sag-addplug-guide" data-testid="sag-addplug-guide">
                        <div className="sag-addplug-guide-text">
                            <strong>填入插件 npm 包名</strong>
                            <p>插件包名即 npm 包名（如 dsh-xxx 或 @作者/插件名），社区插件的 README 安装命令中 dsh plugin add 或 npm add 之后的部分。</p>
                            <span>示例：dsh-plugin-whale-pet</span>
                        </div>
                        <button
                            type="button"
                            className="sag-addplug-sample"
                            onClick={() => {
                                setValue('dsh-plugin-whale-pet');
                                setError('');
                                setNotice('');
                                if (inputRef.current) {
                                    try { inputRef.current.focus(); } catch (e) { /* ignore */ }
                                }
                            }}
                            data-testid="sag-addplug-sample"
                        >
                            填入示例
                        </button>
                    </div>
                ) : null}

                <div className="sag-addplug-warning" data-testid="sag-addplug-warning">
                    <span className="sag-addplug-warning-ico" aria-hidden="true"><Icon name="info" size={16} /></span>
                    <div>
                        <p><strong>请确认插件来源可信。</strong>插件将在本机以你的权限运行，来源不明的插件可能损坏 SKYEditor，或读取和泄露你的数据。</p>
                        <p><strong>安装后会立即加载并运行。</strong>兼容层会加载插件入口并允许 Agent 调用插件注册的工具；停用或移除插件后，对应工具立即失效。</p>
                    </div>
                </div>

                {notice ? (
                    <div className="sag-addplug-notice" role="status" data-testid="sag-addplug-notice">
                        <Icon name="info" size={15} />
                        <span>{notice}</span>
                    </div>
                ) : null}

                <button
                    type="submit"
                    className="sag-addplug-submit"
                    disabled={!value.trim() || installing}
                    data-testid="sag-addplug-submit"
                >
                    {installing ? '正在安装…' : '安装'}
                </button>
            </form>
        </div>
    );
}

function PluginConfigDialog({ kind, settings, onSave, onClose }) {
    const meta = CONFIG_META[kind] || CONFIG_META.loop;
    const current = kind === 'repeat' ? settings.toolRepeatLimit : settings.loopMaxSteps;
    const [value, setValue] = useState(String(current));
    const [error, setError] = useState('');
    const inputRef = useRef(null);

    useEffect(() => {
        if (inputRef.current) {
            try {
                inputRef.current.focus();
                inputRef.current.select();
            } catch (e) { /* ignore */ }
        }
    }, []);

    useEffect(() => {
        const onKey = e => {
            if (e.key === 'Escape' && typeof onClose === 'function') onClose();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);

    const submit = e => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        const text = String(value || '').trim();
        if (!/^\d+$/.test(text)) {
            setError(`请输入 ${meta.min}–${meta.max} 之间的整数`);
            return;
        }
        const n = Number(text);
        if (!Number.isFinite(n) || n < meta.min || n > meta.max) {
            setError(`请输入 ${meta.min}–${meta.max} 之间的整数`);
            return;
        }
        if (typeof onSave === 'function') onSave(kind, Math.floor(n));
    };

    return (
        <div
            className="sag-modal sag-plugin-modal"
            role="presentation"
            data-testid="sag-plugin-cfg-modal"
            onClick={() => { if (typeof onClose === 'function') onClose(); }}
        >
            <form
                className="sag-plugin-cfg"
                role="dialog"
                aria-modal="true"
                aria-label={meta.title}
                onClick={e => e.stopPropagation()}
                onSubmit={submit}
            >
                <div className="sag-plugin-cfg-head">
                    <h3>{meta.title}</h3>
                    <button
                        type="button"
                        className="sag-iconbtn"
                        onClick={onClose}
                        aria-label="关闭"
                        title="关闭"
                        data-testid="sag-plugin-cfg-close"
                    >
                        <Icon name="close" size={15} />
                    </button>
                </div>
                <p className="sag-plugin-cfg-desc">{meta.desc}</p>
                <label className="sag-plugin-cfg-field">
                    <span>上限（{meta.min}–{meta.max} {meta.unit}）</span>
                    <div className="sag-plugin-cfg-inputrow">
                        <input
                            ref={inputRef}
                            type="text"
                            inputMode="numeric"
                            className={`sag-plugin-cfg-input${error ? ' is-error' : ''}`}
                            value={value}
                            onChange={e => {
                                setValue(e.target.value.replace(/[^\d]/g, '').slice(0, 4));
                                setError('');
                            }}
                            aria-label={`${meta.title}上限`}
                            data-testid="sag-plugin-cfg-input"
                        />
                        <span className="sag-plugin-cfg-unit">{meta.unit}</span>
                    </div>
                </label>
                <div className="sag-plugin-cfg-presets" role="group" aria-label="常用值">
                    {meta.presets.map(p => (
                        <button
                            key={p}
                            type="button"
                            className={`sag-plugin-cfg-preset${Number(value) === p ? ' is-active' : ''}`}
                            onClick={() => { setValue(String(p)); setError(''); }}
                            data-testid={`sag-plugin-cfg-preset-${p}`}
                        >
                            {p} {meta.unit}
                        </button>
                    ))}
                </div>
                {error ? (
                    <div className="sag-addplug-error" role="alert" data-testid="sag-plugin-cfg-error">
                        <Icon name="error" size={14} />
                        <span>{error}</span>
                    </div>
                ) : null}
                <p className="sag-plugin-cfg-hint">{meta.hint}</p>
                <div className="sag-plugin-cfg-actions">
                    <button type="button" className="sag-btn" onClick={onClose} data-testid="sag-plugin-cfg-cancel">取消</button>
                    <button type="submit" className="sag-plugin-cfg-save" data-testid="sag-plugin-cfg-save">保存</button>
                </div>
            </form>
        </div>
    );
}

export default function PluginsPage({ onOpenPanel, onCreatePlugin, showToast }) {
    const [settings, setSettings] = useState(() => loadPluginSettings());
    const [installed, setInstalled] = useState(() => loadInstalledPlugins());
    const [pendingPlugins, setPendingPlugins] = useState([]);
    const [hostAvailable, setHostAvailable] = useState(() => isPluginHostAvailable());
    const [addMenuOpen, setAddMenuOpen] = useState(false);
    const [installOpen, setInstallOpen] = useState(false);
    const [configKind, setConfigKind] = useState(null);
    const [refreshing, setRefreshing] = useState(false);
    const addWrapRef = useRef(null);
    const refreshTimerRef = useRef(null);

    useEffect(() => () => {
        if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
    }, []);

    // R46：桌面宿主存在时以主进程清单为准（含工具摘要 / 加载错误）；浏览器保持本地展示缓存
    useEffect(() => {
        let cancelled = false;
        setHostAvailable(isPluginHostAvailable());
        listHostPlugins().then(result => {
            if (cancelled || !result) return;
            if (result.ok && result.hostAvailable) setInstalled(result.plugins || []);
        }).catch(() => {});
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        if (!addMenuOpen) return undefined;
        const onDown = e => {
            if (addWrapRef.current && !addWrapRef.current.contains(e.target)) {
                setAddMenuOpen(false);
            }
        };
        const onKey = e => {
            if (e.key === 'Escape') setAddMenuOpen(false);
        };
        document.addEventListener('pointerdown', onDown, true);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('pointerdown', onDown, true);
            document.removeEventListener('keydown', onKey);
        };
    }, [addMenuOpen]);

    const handleRefresh = () => {
        if (refreshing) return;
        const startedAt = Date.now();
        setRefreshing(true);
        setSettings(loadPluginSettings());
        setHostAvailable(isPluginHostAvailable());
        const localSnapshot = loadInstalledPlugins();
        setInstalled(localSnapshot);
        let failedMessage = '';
        listHostPlugins().then(result => {
            if (result && result.ok && result.hostAvailable) {
                setInstalled(result.plugins || []);
            } else if (result && !result.ok) {
                failedMessage = (result.error && result.error.message) || '刷新插件列表失败';
                if (result.hostAvailable) setInstalled(localSnapshot);
            }
        }).catch(error => {
            failedMessage = error && error.message ? error.message : '刷新插件列表失败';
        }).finally(() => {
            const wait = Math.max(0, 420 - (Date.now() - startedAt));
            if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
            refreshTimerRef.current = window.setTimeout(() => {
                setRefreshing(false);
                refreshTimerRef.current = null;
                if (typeof showToast === 'function') {
                    if (failedMessage) showToast({kind: 'error', message: failedMessage, duration: 2600});
                    else showToast({kind: 'success', message: '插件列表已刷新', duration: 1800});
                }
            }, wait);
        });
    };

    const openInstall = () => {
        setAddMenuOpen(false);
        setInstallOpen(true);
    };

    const handleCreatePlugin = () => {
        setAddMenuOpen(false);
        if (typeof onCreatePlugin === 'function') {
            onCreatePlugin();
        } else if (typeof showToast === 'function') {
            showToast({ kind: 'info', message: '请切换到创造模式后新建会话', duration: 2200 });
        }
    };

    const toggleAutoName = () => {
        const next = savePluginSettings({ autoNameSessions: !settings.autoNameSessions });
        setSettings(next);
    };

    const saveConfig = (kind, value) => {
        const patch = kind === 'repeat' ? { toolRepeatLimit: value } : { loopMaxSteps: value };
        const next = savePluginSettings(patch);
        setSettings(next);
        setConfigKind(null);
        if (typeof showToast === 'function') {
            const meta = CONFIG_META[kind] || CONFIG_META.loop;
            const saved = kind === 'repeat' ? next.toolRepeatLimit : next.loopMaxSteps;
            showToast({ kind: 'success', message: `${meta.title}已保存：${saved} ${meta.unit}`, duration: 2000 });
        }
    };

    const markPending = (name, pending) => {
        setPendingPlugins(prev => (
            pending ? [...prev.filter(item => item !== name), name] : prev.filter(item => item !== name)
        ));
    };

    const handleInstalled = result => {
        if (result && Array.isArray(result.plugins)) setInstalled(result.plugins);
        else setInstalled(loadInstalledPlugins());
        if (typeof showToast !== 'function') return;
        const plugin = result && result.plugin;
        const toolCount = plugin && Array.isArray(plugin.tools) ? plugin.tools.length : 0;
        const syncResult = result && result.toolSync;
        const warning = plugin && plugin.error
            ? plugin.error
            : (syncResult && Array.isArray(syncResult.failures) && syncResult.failures.length
                ? syncResult.failures[0].message
                : (syncResult && syncResult.ok === false
                    ? ((syncResult.error && syncResult.error.message) || '插件工具未能接入 Agent')
                    : ''));
        if (warning) {
            showToast({kind: 'error', message: `插件已安装，但加载/接入出现问题：${warning}`, duration: 3200});
        } else if (toolCount > 0) {
            showToast({kind: 'success', message: `已安装 ${plugin.title || plugin.name}：${toolCount} 个工具已接入 Agent`, duration: 2600});
        } else {
            showToast({kind: 'success', message: `已安装 ${plugin ? (plugin.title || plugin.name) : '插件'}`, duration: 2200});
        }
    };

    const toggleInstalled = async name => {
        const target = installed.find(item => item.name === name);
        if (!target || pendingPlugins.includes(name)) return;
        // 浏览器（无宿主）：沿用 R45 本地清单启停，不伪造已加载工具
        if (!isPluginHostAvailable()) {
            const next = setInstalledPluginEnabled(name, !target.enabled);
            setInstalled(next);
            return;
        }
        markPending(name, true);
        try {
            const result = await setHostPluginEnabled(name, !target.enabled);
            if (result && result.ok) {
                if (Array.isArray(result.plugins)) setInstalled(result.plugins);
                else setInstalled(loadInstalledPlugins());
                if (typeof showToast === 'function') {
                    const plugin = result.plugin || {};
                    if (plugin.error) {
                        showToast({kind: 'error', message: `插件启用失败：${plugin.error}`, duration: 3000});
                    } else {
                        showToast({
                            kind: 'success',
                            message: `${plugin.title || target.title || name} 已${plugin.enabled === false ? '停用' : '启用'}`,
                            duration: 1800
                        });
                    }
                }
            } else {
                setInstalled(loadInstalledPlugins());
                if (typeof showToast === 'function') {
                    showToast({
                        kind: 'error',
                        message: (result && result.error && result.error.message) || '切换插件状态失败',
                        duration: 2800
                    });
                }
            }
        } finally {
            markPending(name, false);
        }
    };

    const removeInstalled = async item => {
        if (!item || pendingPlugins.includes(item.name)) return;
        if (!isPluginHostAvailable()) {
            const next = saveInstalledPlugins(loadInstalledPlugins().filter(entry => entry.name !== item.name));
            setInstalled(next);
            return;
        }
        markPending(item.name, true);
        try {
            const result = await removeHostPlugin(item.name);
            if (result && result.ok) {
                if (Array.isArray(result.plugins)) setInstalled(result.plugins);
                else setInstalled(loadInstalledPlugins());
                if (typeof showToast === 'function') {
                    showToast({kind: 'success', message: `已移除 ${item.title || item.name}`, duration: 2000});
                }
            } else if (typeof showToast === 'function') {
                showToast({
                    kind: 'error',
                    message: (result && result.error && result.error.message) || `移除 ${item.title || item.name} 失败`,
                    duration: 2800
                });
            }
        } finally {
            markPending(item.name, false);
        }
    };

    const rows = [
        {
            key: 'files',
            icon: 'folder',
            title: '工作区文件',
            desc: '浏览当前项目资源文件，支持只读树与文件预览',
            action: 'panel',
            panel: 'files',
            hint: '打开工作区文件（Ctrl P）'
        },
        {
            key: 'terminal',
            icon: 'terminal',
            title: '新建终端',
            desc: '在项目工作区打开宿主终端运行命令',
            action: 'panel',
            panel: 'terminal',
            hint: '打开终端（Ctrl `）'
        },
        {
            key: 'loop',
            icon: 'gauge',
            title: 'Agent 循环',
            desc: '控制 Agent 单轮任务最多执行的模型步数',
            action: 'config',
            value: `${settings.loopMaxSteps} 步`
        },
        {
            key: 'repeat',
            icon: 'shieldCheck',
            title: '重复调用保护',
            desc: '连续相同工具调用达到上限时自动阻止，提示模型改用其它方式',
            action: 'config',
            value: `${settings.toolRepeatLimit} 次`
        },
        {
            key: 'autoname',
            icon: 'spark',
            title: '会话自动命名',
            desc: '首条消息后由模型生成简短会话标题',
            action: 'toggle',
            value: settings.autoNameSessions
        }
    ];

    const onRowClick = row => {
        if (row.action === 'panel') {
            if (typeof onOpenPanel === 'function') onOpenPanel(row.panel);
        } else if (row.action === 'config') {
            setConfigKind(row.key);
        } else if (row.action === 'toggle') {
            toggleAutoName();
        }
    };

    const modalRoot = typeof document !== 'undefined'
        ? (document.querySelector('.sag-root') || document.body)
        : null;

    return (
        <>
            <div className="sag-page sag-plugins-page" data-testid="sag-plugins-page">
                <div className="sag-page-inner sag-plugins-inner">
                    <div className="sag-plugins-head">
                        <div className="sag-plugins-head-text">
                            <h2 className="sag-plugins-title">插件</h2>
                            <p className="sag-plugins-sub">
                                <span>安装、启用和配置插件</span>
                                <span
                                    className="sag-plugins-info"
                                    title={hostAvailable
                                        ? '内置插件随 SKYEditor 提供；第三方插件由宿主 DSH 兼容层加载，停用或移除后对应工具立即失效。'
                                        : '当前为浏览器环境：只能查看本地清单，第三方插件安装与运行需要 SKYEditor 桌面版（Electron）。'}
                                    aria-label={hostAvailable
                                        ? '内置插件随 SKYEditor 提供；第三方插件由宿主 DSH 兼容层加载，停用或移除后对应工具立即失效。'
                                        : '当前为浏览器环境：只能查看本地清单，第三方插件安装与运行需要 SKYEditor 桌面版（Electron）。'}
                                    data-testid="sag-plugins-info"
                                >
                                    <Icon name="info" size={14} />
                                </span>
                            </p>
                        </div>
                        <div className="sag-plugins-actions">
                            <button
                                type="button"
                                className="sag-plugins-refresh"
                                onClick={handleRefresh}
                                disabled={refreshing}
                                data-testid="sag-plugins-refresh"
                            >
                                <span className={`sag-plugins-refresh-ico${refreshing ? ' is-spinning' : ''}`}>
                                    <Icon name="refresh" size={14} />
                                </span>
                                <span>刷新</span>
                            </button>
                            <div className="sag-plugins-add" ref={addWrapRef}>
                                <button
                                    type="button"
                                    className="sag-plugins-add-main"
                                    onClick={openInstall}
                                    data-testid="sag-plugins-add-main"
                                >
                                    <Icon name="plus" size={15} />
                                    <span>添加插件</span>
                                </button>
                                <span className="sag-plugins-add-divider" aria-hidden="true" />
                                <button
                                    type="button"
                                    className="sag-plugins-add-toggle"
                                    onClick={() => setAddMenuOpen(v => !v)}
                                    aria-haspopup="menu"
                                    aria-expanded={addMenuOpen}
                                    aria-label="更多添加方式"
                                    title="更多添加方式"
                                    data-testid="sag-plugins-add-toggle"
                                >
                                    <Icon name="chevronDown" size={14} />
                                </button>
                                {addMenuOpen ? (
                                    <div className="sag-plugins-add-menu" role="menu" data-testid="sag-plugin-add-menu">
                                        <button
                                            type="button"
                                            role="menuitem"
                                            className="sag-plugins-add-item"
                                            onClick={openInstall}
                                            data-testid="sag-plugin-menu-install"
                                        >
                                            <span className="sag-plugins-add-item-ico"><Icon name="download" size={16} /></span>
                                            <span className="sag-plugins-add-item-text">
                                                <strong>安装第三方插件</strong>
                                                <span>支持 npm 包、GitHub 仓库和本地目录</span>
                                            </span>
                                        </button>
                                        <button
                                            type="button"
                                            role="menuitem"
                                            className="sag-plugins-add-item"
                                            onClick={handleCreatePlugin}
                                            data-testid="sag-plugin-menu-create"
                                        >
                                            <span className="sag-plugins-add-item-ico"><Icon name="wand" size={16} /></span>
                                            <span className="sag-plugins-add-item-text">
                                                <strong>让 Agent 创建插件</strong>
                                                <span>进入创造模式，制作属于你的 SKYEditor 插件</span>
                                            </span>
                                        </button>
                                    </div>
                                ) : null}
                            </div>
                        </div>
                    </div>

                    <div className="sag-plugins-section-title">内置插件配置</div>
                    <div className="sag-plugins-list" role="list">
                        {rows.map(row => (
                            <button
                                key={row.key}
                                type="button"
                                role={row.action === 'toggle' ? 'switch' : undefined}
                                aria-checked={row.action === 'toggle' ? !!row.value : undefined}
                                className={`sag-plugins-row${row.action === 'toggle' ? ' sag-plugins-row--switch' : ''}${row.action === 'toggle' && row.value ? ' is-on' : ''}`}
                                onClick={() => onRowClick(row)}
                                title={row.hint || row.title}
                                data-testid={`sag-plugin-item-${row.key}`}
                            >
                                <span className="sag-plugins-row-ico"><Icon name={row.icon} size={21} /></span>
                                <span className="sag-plugins-row-text">
                                    <strong>{row.title}</strong>
                                    <span>{row.desc}</span>
                                </span>
                                {row.action === 'toggle' ? (
                                    <span className={`sag-plugins-switch${row.value ? ' is-on' : ''}`} aria-hidden="true"><i /></span>
                                ) : (
                                    <>
                                        {row.action === 'config' ? (
                                            <span className="sag-plugins-row-value" data-testid={`sag-plugin-value-${row.key}`}>{row.value}</span>
                                        ) : null}
                                        <span className="sag-plugins-row-arrow" aria-hidden="true">
                                            <Icon name="chevronRight" size={15} />
                                        </span>
                                    </>
                                )}
                            </button>
                        ))}
                    </div>

                    <div className="sag-plugins-section-title sag-plugins-section-title--installed">
                        <span>已安装插件</span>
                        <span className="sag-plugins-count" data-testid="sag-plugins-installed-count">{installed.length}</span>
                    </div>
                    {installed.length === 0 ? (
                        <div className="sag-plugins-empty" data-testid="sag-plugins-empty">
                            <span className="sag-plugins-empty-ico"><Icon name="plugins" size={20} /></span>
                            <strong>暂未安装第三方插件</strong>
                            <span>{hostAvailable
                                ? '通过右上角「添加插件」添加 npm 包、GitHub 仓库或本地目录；安装后插件注册的工具会自动接入 Agent。'
                                : '通过右上角「添加插件」添加 npm 包、GitHub 仓库或本地目录；当前浏览器环境无法运行第三方插件，请使用 SKYEditor 桌面版。'}</span>
                        </div>
                    ) : (
                        <div className="sag-plugins-list" role="list">
                            {installed.map(item => {
                                const pending = pendingPlugins.includes(item.name);
                                const toolCount = Array.isArray(item.tools) ? item.tools.length : 0;
                                const warningText = !item.error && Array.isArray(item.warnings) && item.warnings.length
                                    ? item.warnings[0]
                                    : '';
                                return (
                                    <div
                                        key={item.name}
                                        className={`sag-plugins-installed${pending ? ' is-pending' : ''}`}
                                        role="listitem"
                                        data-testid={`sag-plugin-installed-row-${item.name}`}
                                    >
                                        <button
                                            type="button"
                                            role="switch"
                                            aria-checked={!!item.enabled}
                                            disabled={pending}
                                            className={`sag-plugins-row sag-plugins-row--switch${item.enabled ? ' is-on' : ''}${item.error ? ' has-error' : ''}`}
                                            onClick={() => toggleInstalled(item.name)}
                                            title={item.error || `切换 ${item.title || item.name} 的启用状态`}
                                            data-testid={`sag-plugin-installed-${item.name}`}
                                        >
                                            <span className="sag-plugins-row-ico"><Icon name="plugins" size={21} /></span>
                                            <span className="sag-plugins-row-text">
                                                <strong>
                                                    {item.title}
                                                    {item.version ? <em className="sag-plugins-version">v{item.version}</em> : null}
                                                    {toolCount > 0 ? (
                                                        <em className="sag-plugins-tools" data-testid={`sag-plugin-installed-tools-${item.name}`}>
                                                            {toolCount} 个工具
                                                        </em>
                                                    ) : null}
                                                </strong>
                                                <span>{item.description || (item.source ? `来源：${item.source}` : item.name)}</span>
                                                {item.error ? (
                                                    <span
                                                        className="sag-plugin-installed-error"
                                                        title={item.error}
                                                        data-testid={`sag-plugin-installed-error-${item.name}`}
                                                    >
                                                        加载失败：{item.error}
                                                    </span>
                                                ) : null}
                                                {warningText ? (
                                                    <span
                                                        className="sag-plugin-installed-warn"
                                                        title={warningText}
                                                        data-testid={`sag-plugin-installed-warn-${item.name}`}
                                                    >
                                                        兼容提示：{warningText}
                                                    </span>
                                                ) : null}
                                            </span>
                                            <span className={`sag-plugins-switch${item.enabled ? ' is-on' : ''}`} aria-hidden="true"><i /></span>
                                        </button>
                                        <button
                                            type="button"
                                            className="sag-plugins-remove"
                                            onClick={() => removeInstalled(item)}
                                            disabled={pending}
                                            aria-label={`移除插件 ${item.title || item.name}`}
                                            title="移除插件"
                                            data-testid={`sag-plugin-installed-remove-${item.name}`}
                                        >
                                            <Icon name="trash" size={15} />
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
            {installOpen && modalRoot ? createPortal(
                <AddPluginDialog
                    onInstalled={handleInstalled}
                    onClose={() => setInstallOpen(false)}
                />,
                modalRoot
            ) : null}
            {configKind && modalRoot ? createPortal(
                <PluginConfigDialog
                    kind={configKind}
                    settings={settings}
                    onSave={saveConfig}
                    onClose={() => setConfigKind(null)}
                />,
                modalRoot
            ) : null}
        </>
    );
}