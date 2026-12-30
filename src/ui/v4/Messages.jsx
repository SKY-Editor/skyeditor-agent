/**
 * SKY Agent v4 UI — 消息流
 * 用户消息（右对齐气泡 + 附件 chip）/ AI 消息（思考流容器：阶段模块 → 工具/询问/思考块；正式回答：流式 Markdown + 操作行）。
 * 业务语义与旧版 components.jsx 的 MessageItem/ThinkingCard/StageModule/ToolBox/AskUserBox/BlocksCard/ShotCard 完全一致，
 * 仅重写视觉层（类名 sag-*）。
 */
import React, { useState, useMemo } from 'react';
import { t } from '../../i18n/index.js';
import { STAGE_KEYS, STAGE_LABELS, STAGE_INDEX, stageKeyFromLabel, stageKeyForTool } from '../stageRouter.js';
import { toText, safeBlocks } from '../textSafe.js';
import { Icon, StreamMarkdown, AnswerActions, Lightbox } from './primitives.jsx';

// 阶段图标路径（与旧 UI 同一套线框）
const STAGE_ICONS = {
    intent: ['M8 2.6a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8Z', 'M3.4 13.4c0-2.4 2.1-3.8 4.6-3.8s4.6 1.4 4.6 3.8'],
    understand: ['M7.2 2.8a4.4 4.4 0 1 1 0 8.8 4.4 4.4 0 0 1 0-8.8Z', 'M10.6 10.6 13.4 13.4'],
    decompose: ['M2.8 5h10.4', 'M2.8 11h10.4', 'M8 2.2v11.6'],
    research: ['M3 12.6V3.4h4.2v9.2Z', 'M8.8 12.6V3.4H13v9.2Z'],
    refine: ['M2.8 13.2l.9-3 7.1-7.1 2.1 2.1-7.1 7.1Z', 'M10.4 3.4 12.5 5.5'],
    execute: ['M9 2.2 4.2 9.1h3.4l-1 4.7 5-7.1H8.1Z'],
    verify: ['M3.2 8.4 6 11.2 12.8 4.4'],
    fix: ['M12.8 6.4a4.6 4.6 0 1 1-9.2 0 4.6 4.6 0 0 1 9.2 0Z', 'M7.4 4.2 9.6 6.4 7.4 8.6'],
    output: ['M4 2.4h5l3 3v8.2H4Z', 'M6.2 8.2h3.6', 'M6.2 11h3.6']
};

export function StageIcon({ stageKey, size = 14 }) {
    const paths = STAGE_ICONS[stageKey] || STAGE_ICONS.understand;
    return (
        <span className="sag-stage-ico" aria-hidden="true">
            <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                {paths.map((d, i) => <path key={i} d={d} />)}
            </svg>
        </span>
    );
}

export function truncateFilename(name, maxLen = 28) {
    const str = name == null ? '' : String(name);
    if (str.length <= maxLen) return str;
    const dot = str.lastIndexOf('.');
    const ext = dot > 0 ? str.slice(dot) : '';
    if (dot <= 0 || ext.length > 12) {
        return `${str.slice(0, Math.max(1, maxLen - 1))}…`;
    }
    const head = Math.max(1, maxLen - ext.length - 1);
    return `${str.slice(0, head)}…${ext}`;
}

// ---------- 工具语义化名称 ----------
const TOOL_LABELS = {
    captureProjectContent: t('查看项目'),
    getProjectOverview: t('查看项目概览'),
    getTargetScripts: t('查看积木脚本'),
    getVariables: t('查看变量'),
    getCostumes: t('查看造型'),
    getSounds: t('查看声音'),
    captureStage: t('舞台截图'),
    createSnapshot: t('保存快照'),
    restoreSnapshot: t('回滚快照'),
    getStageState: t('查看舞台状态'),
    setBlockField: t('修改积木字段'),
    setBlockMutation: t('修改积木定义'),
    addBlocks: t('添加积木'),
    addCustomBlock: t('添加自定义积木'),
    deleteBlocks: t('删除积木'),
    getCustomBlocks: t('查看自定义积木'),
    setVariableValue: t('设置变量值'),
    addCostumeFromSvg: t('添加SVG造型'),
    updateCostumeSvg: t('更新造型'),
    listExtensions: t('查看扩展'),
    loadExtension: t('加载扩展'),
    askUser: t('询问用户')
};
export { STAGE_KEYS, STAGE_LABELS, STAGE_INDEX, stageKeyFromLabel, stageKeyForTool };

function toolLabel(name) {
    return TOOL_LABELS[name] || name || t('调用工具');
}

function toolSummary(tc) {
    if (!tc) return '';
    if (tc.error) return t('失败');
    if (tc.addedCount != null) return t('添加 {n} 块积木', { n: tc.addedCount });
    if (tc.deleted && Array.isArray(tc.deleted)) {
        const ok = tc.deleted.filter(d => d.deleted).length;
        return t('删除 {n} 块积木', { n: ok });
    }
    if (Array.isArray(tc.artifacts) && tc.artifacts.some(a => a && a.type === 'image')) return t('舞台截图');
    if (tc.ok) return t('完成');
    return '';
}

// ---------- 积木操作结果卡片 ----------
function chainOf(head, blocks) {
    const byId = {};
    blocks.forEach(b => { byId[b.id] = b; });
    const chain = [head];
    let cur = head;
    let guard = 0;
    while (cur && cur.next != null && byId[cur.next] && guard < 200) {
        cur = byId[cur.next];
        chain.push(cur);
        guard += 1;
    }
    return chain;
}

export function BlocksCard({ tc }) {
    const [open, setOpen] = useState(false);
    const blocks = tc.blocks || [];
    const topLevel = blocks.filter(b => b.topLevel);
    const nested = blocks.filter(b => !b.topLevel);
    const groups = [
        ...topLevel.map((b, i) => ({
            title: t('脚本 {index}（入口：{name}）', { index: i + 1, name: b.zh || b.opcode }),
            list: chainOf(b, blocks)
        })),
        ...(nested.length > 0 ? [{ title: t('附属积木（嵌套/参数）'), list: nested }] : [])
    ];
    return (
        <div>
            <button
                type="button"
                className="sag-tool-toggle"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >
                <span className="sag-tool-chevron"><Icon name="chevronRight" size={12} /></span>
                <span className="sag-tool-blockstitle">
                    {t('积木操作完成：本次添加 {count} 块', { count: tc.addedCount != null ? tc.addedCount : blocks.length })}
                    {topLevel.length > 1 ? t('，共 {n} 个独立脚本', { n: topLevel.length }) : ''}
                </span>
            </button>
            {open && (
                <div className="sag-tool-body">
                    {groups.map((g, gi) => (
                        <div key={gi}>
                            <div className="sag-tool-group-title">{g.title}</div>
                            <div>
                                {g.list.map((b, bi) => (
                                    <div key={bi} className="sag-tool-blockitem">
                                        <code className="sag-tool-opcode">{b.opcode}</code>
                                        <span className="sag-tool-zh">{b.zh || b.opcode}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

// ---------- 工具调用行（错误态 / 无 blocks 详情） ----------
export function ToolCallRow({ tc }) {
    const status = tc.status || 'done';
    const label = toolLabel(tc.name);
    const nameZh = tc.name && tc.name !== label ? label : '';
    if (status === 'error') {
        return (
            <div className="sag-tool-line sag-tool is-error">
                <span className="sag-tool-state"><Icon name="error" size={13} /></span>
                <span title={tc.name}>{truncateFilename(tc.name, 28)}</span>
                {nameZh && <span className="sag-tool-zh">{nameZh}</span>}
                <code className="sag-tool-code" title={tc.args}>{truncateFilename(tc.args, 120)}</code>
                {tc.error && <div className="sag-tool-err">{t('错误：{msg}', { msg: tc.error })}</div>}
            </div>
        );
    }
    return (
        <div className="sag-tool-line">
            <span className="sag-tool-state"><Icon name="check" size={13} /></span>
            <span title={tc.name}>{truncateFilename(tc.name, 28)}</span>
            {nameZh && <span className="sag-tool-zh">{nameZh}</span>}
            {tc.args ? <code className="sag-tool-code" title={tc.args}>{truncateFilename(tc.args, 120)}</code> : null}
        </div>
    );
}

// ---------- 截图缩略图 + 灯箱 ----------
export function ShotCard({ artifact }) {
    const [open, setOpen] = useState(false);
    const src = artifact && (artifact.dataUrl || artifact.url);
    if (!src) return null;
    return (
        <div className="sag-shot">
            <button type="button" className="sag-shot-btn" onClick={() => setOpen(true)} title={t('点击放大')}>
                <img src={src} alt={t('舞台截图')} />
            </button>
            <span className="sag-shot-cap">{t('舞台截图 · 点击放大')}</span>
            <LightboxLazy open={open} src={src} caption={t('舞台截图（放大）')} onClose={() => setOpen(false)} />
        </div>
    );
}

// 延迟挂载 portal 灯箱（避免每张缩略图都挂 Esc 监听）
function LightboxLazy({ open, src, caption, onClose }) {
    if (!open) return null;
    return <Lightbox src={src} caption={caption} onClose={onClose} />;
}

function ShotList({ artifacts }) {
    if (!Array.isArray(artifacts)) return null;
    const images = artifacts.filter(a => a && a.type === 'image' && (a.dataUrl || a.url));
    if (!images.length) return null;
    return (
        <div className="sag-shots">
            {images.map((a, i) => <ShotCard key={i} artifact={a} />)}
        </div>
    );
}

// ---------- 工具记录小框 ----------
export function ToolBox({ block, done }) {
    const tc = block.tc;
    const [userOpen, setUserOpen] = useState(null); // null=跟随自动（思考中展开，思考完成折叠）
    const open = userOpen != null ? userOpen : !done;
    const status = tc ? tc.status : block.status;
    const title = toolLabel(tc ? tc.name : block.title);
    const summary = block.summary || toolSummary(tc);
    const isError = status === 'error' || (tc && tc.error);
    return (
        <div className={`sag-tool${isError ? ' is-error' : ''}`}>
            <button
                type="button"
                className="sag-tool-toggle"
                aria-expanded={open}
                onClick={() => setUserOpen(!open)}
            >
                <span className="sag-tool-state">
                    {status === 'running'
                        ? <span className="sag-spin" />
                        : <Icon name={isError ? 'error' : 'check'} size={13} />}
                </span>
                <span className="sag-tool-label">{title}</span>
                {summary && <span className="sag-tool-summary">{summary}</span>}
                <span className="sag-tool-chevron"><Icon name="chevronRight" size={12} /></span>
            </button>
            {open && (
                <div className="sag-tool-body">
                    {tc && <ShotList artifacts={tc.artifacts} />}
                    {tc && Array.isArray(tc.blocks) && tc.blocks.length > 0
                        ? <BlocksCard tc={tc} />
                        : (tc ? <ToolCallRow tc={tc} /> : null)}
                </div>
            )}
        </div>
    );
}

// ---------- 询问框（askUser） ----------
export function AskUserBox({ block, onAskSubmit }) {
    const [custom, setCustom] = useState('');
    const [busy] = useState(false);
    const [open, setOpen] = useState(false);
    const lastCompositionEndRef = React.useRef(0);
    const submitted = block.status === 'submitted';

    const submit = value => {
        if (busy || submitted) return;
        if (onAskSubmit) onAskSubmit(block.id, value);
    };
    const handleAskKey = e => {
        if (e.key === 'Enter' && !e.shiftKey) {
            const composing = e.nativeEvent && e.nativeEvent.isComposing;
            if (composing || e.keyCode === 229 || Date.now() - lastCompositionEndRef.current < 500) {
                e.preventDefault();
                return;
            }
            e.preventDefault();
            if (custom.trim()) submit(custom.trim());
        }
    };

    if (submitted) {
        return (
            <div className="sag-ask sag-ask-submitted">
                <button type="button" className="sag-ask-submitted-head" aria-expanded={open} onClick={() => setOpen(!open)}>
                    <Icon name="check" size={13} />
                    <span>{t('选择（已提交）')}</span>
                    {block.summary && (
                        <span className="sag-ask-submitted-sum">{t('你的回答：{text}', { text: toText(block.summary) })}</span>
                    )}
                    <span className="sag-tool-chevron"><Icon name="chevronRight" size={12} /></span>
                </button>
                {open && (
                    <div className="sag-ask-submitted-body">
                        <div>{toText(block.question)}</div>
                        <div>{t('已提交：{text}', { text: toText(block.summary) })}</div>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="sag-ask">
            <div className="sag-ask-head">
                <Icon name="user" size={13} />
                <span>{t('需要你确认')}</span>
            </div>
            <div className="sag-ask-q">{toText(block.question)}</div>
            {Array.isArray(block.options) && block.options.length > 0 && (
                <div className="sag-ask-opts">
                    {block.options.map((opt, i) => (
                        <button key={i} type="button" className="sag-ask-opt" onClick={() => submit(toText(opt))}>
                            {toText(opt)}
                        </button>
                    ))}
                </div>
            )}
            <div className="sag-ask-custom">
                <input
                    type="text"
                    className="sag-input"
                    value={custom}
                    onChange={e => setCustom(e.target.value)}
                    placeholder={t('或者输入自定义内容…')}
                    onKeyDown={handleAskKey}
                    onCompositionEnd={() => { lastCompositionEndRef.current = Date.now(); }}
                />
                <button
                    type="button"
                    className="sag-btn sag-btn--primary sag-btn--sm"
                    disabled={busy || !custom.trim()}
                    onClick={() => submit(custom.trim())}
                >
                    {t('提交')}
                </button>
            </div>
            <div className="sag-ask-hint">{t('选择一项或输入内容后提交，AI 将根据你的回答继续工作。')}</div>
        </div>
    );
}

// ---------- 阶段模块 ----------
export function StageModule({ stageKey, label, blocks, active, thinkingDone, onAskSubmit }) {
    const [userOpen, setUserOpen] = useState(null);
    const open = userOpen != null ? userOpen : !!active;
    return (
        <div className={`sag-stage${active ? ' is-active' : ''}`} data-stage={stageKey}>
            <button
                type="button"
                className="sag-stage-head"
                aria-expanded={open}
                onClick={() => setUserOpen(!open)}
            >
                <StageIcon stageKey={stageKey} />
                <span className="sag-stage-title">{label}</span>
                {active ? (
                    <span className="sag-stage-state">{t('进行中')}</span>
                ) : (thinkingDone && <span className="sag-stage-state">{t('已完成')}</span>)}
                <span className="sag-stage-chevron"><Icon name="chevronRight" size={12} /></span>
            </button>
            {open && (
                <div className="sag-stage-body">
                    {blocks.map(b => {
                        if (b.type === 'reasoning') {
                            return <div key={b.id} className="sag-stage-text">{toText(b.text)}</div>;
                        }
                        if (b.type === 'tool') return <ToolBox key={b.id} block={b} done={thinkingDone} />;
                        if (b.type === 'askuser') return <AskUserBox key={b.id} block={b} onAskSubmit={onAskSubmit} />;
                        return null;
                    })}
                </div>
            )}
        </div>
    );
}

// ---------- 思考流容器 ----------
export function ThinkingCard({ blocks, thinkingDone, thinkSeconds, activeStage, onAskSubmit }) {
    const [userOpen, setUserOpen] = useState(null);
    const open = userOpen != null ? userOpen : !thinkingDone;

    // 按流式出现顺序归组：相邻同阶段合并，阶段再次出现（如验证→修复→复验）各自独立成块
    const groups = useMemo(() => {
        const out = [];
        (blocks || []).forEach(b => {
            let key = b.stage;
            if (!key) {
                if (b.type === 'tool') key = stageKeyForTool(b.tc && b.tc.name);
                else if (b.type === 'reasoning') key = stageKeyFromLabel(b.title) || 'understand';
                else key = 'understand';
            }
            if (!Object.prototype.hasOwnProperty.call(STAGE_INDEX, key)) key = 'understand';
            const last = out[out.length - 1];
            if (last && last.key === key) last.blocks.push(b);
            else out.push({ key, label: STAGE_LABELS[key], blocks: [b], seq: out.length });
        });
        return out;
    }, [blocks]);

    const activeSeq = groups.reduce((acc, g) => (g.key === activeStage ? g.seq : acc), -1);
    const titleText = thinkingDone
        ? t('深度思考（用时{sec}秒）', { sec: thinkSeconds != null ? thinkSeconds : 1 })
        : t('深度思考中…');

    return (
        <div className={`sag-think${thinkingDone ? ' is-done' : ' is-running'}`}>
            <button
                type="button"
                className="sag-think-head"
                aria-expanded={open}
                onClick={() => setUserOpen(!open)}
            >
                <span className="sag-think-ico" aria-hidden="true">
                    {thinkingDone ? <Icon name="spark" size={14} /> : <span className="sag-spin" />}
                </span>
                <span className="sag-think-title">{titleText}</span>
                <span className="sag-think-chevron"><Icon name="chevronDown" size={13} /></span>
            </button>
            {open && (
                <div className="sag-think-body">
                    {groups.map(g => (
                        <StageModule
                            key={`${g.key}-${g.seq}`}
                            stageKey={g.key}
                            label={g.label}
                            blocks={g.blocks}
                            active={!thinkingDone && activeStage === g.key && activeSeq === g.seq}
                            thinkingDone={thinkingDone}
                            onAskSubmit={onAskSubmit}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

// ---------- 消息项 ----------
export default function MessageItem({ msg, onAskSubmit, onOpenAttachment }) {
    const blocks = useMemo(() => {
        const own = safeBlocks(msg.blocks);
        if (own.length > 0) return own;
        const legacy = [];
        if (msg.reasoning) legacy.push({ id: 'r1', type: 'reasoning', title: t('深度思考'), text: toText(msg.reasoning) });
        if (Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
            msg.toolCalls.forEach((tc, i) => legacy.push({ id: `t${i}`, type: 'tool', tc, status: (tc && tc.status) || 'done' }));
        }
        return legacy;
    }, [msg.blocks, msg.reasoning, msg.toolCalls]);

    const content = toText(msg.content);

    if (msg.role === 'user') {
        const atts = Array.isArray(msg.attachments) ? msg.attachments.filter(a => a && a.name) : [];
        return (
            <div className="sag-msg sag-msg--user" data-testid="sag-msg-user">
                {atts.length > 0 && (
                    <div className="sag-user-atts" data-count={atts.length}>
                        {atts.map((a, i) => (
                            <div
                                key={a.id || `${a.name}-${i}`}
                                className="sag-user-att"
                                title={t('{name}（在右侧附件面板中查看）', { name: a.name })}
                                role="button"
                                tabIndex={0}
                                onClick={() => { if (onOpenAttachment) onOpenAttachment(a); }}
                                onKeyDown={ev => {
                                    if (!onOpenAttachment) return;
                                    if (ev.key === 'Enter' || ev.key === ' ') {
                                        ev.preventDefault();
                                        onOpenAttachment(a);
                                    }
                                }}
                            >
                                {a.preview
                                    ? <img src={a.preview} alt={a.name} />
                                    : <span className="sag-att-chip-ico"><Icon name="file" size={14} /></span>}
                                <span className="sag-user-att-name">{a.name}</span>
                                <span className="sag-user-att-size">{a.sizeText || ''}</span>
                            </div>
                        ))}
                    </div>
                )}
                {content ? <div className="sag-user-bubble">{content}</div> : null}
            </div>
        );
    }

    const toolOnly = !!msg.noThink;
    const toolBlocks = toolOnly ? blocks.filter(b => b.type === 'tool' || b.type === 'askuser') : [];
    const showThinkCard = !toolOnly && blocks.length > 0;

    return (
        <div className="sag-msg sag-msg--ai" data-testid="sag-msg-ai">
            {showThinkCard && (
                <ThinkingCard
                    blocks={blocks}
                    thinkingDone={!!msg.thinkingDone}
                    thinkSeconds={msg.thinkSeconds}
                    activeStage={msg.activeStage || null}
                    onAskSubmit={onAskSubmit}
                />
            )}
            {toolOnly && toolBlocks.length > 0 && (
                <div className="sag-ai-blocks" data-think="off">
                    {toolBlocks.map(b => (b.type === 'askuser'
                        ? <AskUserBox key={b.id} block={b} onAskSubmit={onAskSubmit} />
                        : <ToolBox key={b.id} block={b} done={!!msg.thinkingDone} />))}
                </div>
            )}
            {content ? (
                <div className="sag-answer">
                    <StreamMarkdown text={content} done={!msg.streaming} />
                    <AnswerActions text={content} />
                </div>
            ) : null}
        </div>
    );
}