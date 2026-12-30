/**
 * SKY Agent v4 UI — 询问卡片（R18）
 * ---------------------------------------------------------------------------
 * 由 ui.ask 工具发起，展示多个问题（单选 / 多选），每题底部固定附带「其他」自定义输入。
 * 用户提交 -> 显示「用户回答：」+ 每题真实选择/输入；
 * 用户取消 -> 显示「用户未回答」，而不是编造回答；
 * 回答回传 runtime.resolveAsk，挂起中的工具继续，AI 再根据答案继续工作。
 */

import React, {useMemo, useState} from 'react';
import {normalizeAskInput} from '../../v3/ui/askContract.js';

const parseArgs = raw => {
    if (!raw) return null;
    if (typeof raw === 'string') {
        try { return JSON.parse(raw); } catch (error) { return null; }
    }
    return typeof raw === 'object' ? raw : null;
};

const readResultData = message => {
    const raw = message && (message.rawResult || message.result);
    if (!raw || typeof raw !== 'object') return null;
    if (raw.data && typeof raw.data === 'object' && raw.data.answered !== undefined) return raw.data;
    if (raw.answered !== undefined) return raw;
    return null;
};

export default function AskCard({message, onAnswer}) {
    const normalized = useMemo(() => {
        const args = parseArgs(message && (message.args || message.toolArgs || message.arguments));
        const checked = normalizeAskInput(args);
        return checked.valid ? checked.ask : null;
    }, [message]);
    const questions = normalized ? normalized.questions : [];
    const [selected, setSelected] = useState(() => questions.map(() => []));
    const [others, setOthers] = useState(() => questions.map(() => ''));
    const [submitting, setSubmitting] = useState('');
    const [localError, setLocalError] = useState('');

    const data = readResultData(message);
    const answeredState = data && (data.cancelled || data.answered === false)
        ? 'cancelled'
        : (data ? 'answered' : 'pending');

    if (!normalized && !data) {
        return (
            <div className="sag-ask sag-ask--error" data-testid="sag-ask" data-state="error">
                <div className="sag-ask-head">
                    <span className="sag-ask-kicker">询问卡片</span>
                </div>
                <div className="sag-ask-error-text">
                    {message && message.error && message.error.message
                        ? message.error.message
                        : '询问参数不合法，无法显示问题'}
                </div>
            </div>
        );
    }

    if (answeredState === 'cancelled') {
        return (
            <div className="sag-ask sag-ask--done" data-testid="sag-ask" data-state="cancelled">
                <div className="sag-ask-head">
                    <span className="sag-ask-kicker">询问卡片</span>
                    <span className="sag-ask-status">已取消</span>
                </div>
                <div className="sag-ask-cancelled" data-testid="sag-ask-cancelled">用户未回答</div>
            </div>
        );
    }

    if (answeredState === 'answered') {
        const answers = Array.isArray(data.answers) ? data.answers : [];
        const visible = answers.filter(item => Array.isArray(item.display) && item.display.length > 0);
        return (
            <div className="sag-ask sag-ask--done" data-testid="sag-ask" data-state="answered">
                <div className="sag-ask-head">
                    <span className="sag-ask-kicker">询问卡片</span>
                    <span className="sag-ask-status">已回答</span>
                </div>
                <div className="sag-ask-summary" data-testid="sag-ask-result">
                    <div className="sag-ask-summary-title">用户回答：</div>
                    {visible.length === 0 ? (
                        <div className="sag-ask-summary-empty">未提供有效回答</div>
                    ) : visible.map((item, index) => (
                        <div className="sag-ask-summary-item" key={item.questionId || `a-${index}`}>
                            <div className="sag-ask-summary-q">{item.question}</div>
                            {(item.display || []).map((text, lineIndex) => (
                                <div className="sag-ask-summary-a" key={`${index}-${lineIndex}`}>
                                    <span className="sag-ask-dash">-</span>{text}
                                </div>
                            ))}
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    const hasAnswer = index => (
        (selected[index] && selected[index].length > 0) ||
        String(others[index] || '').trim().length > 0
    );
    const complete = questions.length > 0 && questions.every((question, index) => hasAnswer(index));

    const toggleOption = (questionIndex, optionIndex) => {
        if (submitting) return;
        setLocalError('');
        const question = questions[questionIndex];
        setSelected(current => current.map((list, index) => {
            if (index !== questionIndex) return list;
            if (question.multiple) {
                return list.includes(optionIndex)
                    ? list.filter(value => value !== optionIndex)
                    : list.concat(optionIndex).sort((a, b) => a - b);
            }
            return list.includes(optionIndex) ? list : [optionIndex];
        }));
        if (!question.multiple) {
            // 单选：选择普通选项时清掉「其他」自定义输入，保持互斥
            setOthers(current => current.map((text, index) => (index === questionIndex ? '' : text)));
        }
    };

    const changeOther = (questionIndex, value) => {
        if (submitting) return;
        setLocalError('');
        setOthers(current => current.map((text, index) => (index === questionIndex ? value : text)));
        const question = questions[questionIndex];
        if (!question.multiple && value.trim()) {
            // 单选：输入「其他」时取消普通选项
            setSelected(current => current.map((list, index) => (index === questionIndex ? [] : list)));
        }
    };

    const submit = async () => {
        if (submitting) return;
        if (!complete) {
            setLocalError('请先回答所有问题，或点击「取消回答」让 Agent 继续。');
            return;
        }
        setSubmitting('submit');
        setLocalError('');
        const answers = questions.map((question, index) => ({
            questionId: question.id,
            selected: selected[index] || [],
            other: String(others[index] || '').trim()
        }));
        try {
            const result = typeof onAnswer === 'function'
                ? await onAnswer(message, {cancelled: false, answers})
                : {ok: false, error: {message: '当前无法提交回答'}};
            if (result && result.ok === false) {
                setSubmitting('');
                setLocalError((result.error && result.error.message) || '提交回答失败，请重试');
            }
        } catch (error) {
            setSubmitting('');
            setLocalError(error && error.message ? error.message : '提交回答失败，请重试');
        }
    };

    const cancel = async () => {
        if (submitting) return;
        setSubmitting('cancel');
        setLocalError('');
        try {
            const result = typeof onAnswer === 'function'
                ? await onAnswer(message, {cancelled: true, answers: []})
                : {ok: false, error: {message: '当前无法取消询问'}};
            if (result && result.ok === false) {
                setSubmitting('');
                setLocalError((result.error && result.error.message) || '取消询问失败，请重试');
            }
        } catch (error) {
            setSubmitting('');
            setLocalError(error && error.message ? error.message : '取消询问失败，请重试');
        }
    };

    return (
        <div className="sag-ask" data-testid="sag-ask" data-state="pending">
            <div className="sag-ask-head">
                <span className="sag-ask-kicker">需要你的回答</span>
                <span className="sag-ask-count">{questions.length} 个问题</span>
            </div>
            <div className="sag-ask-questions">
                {questions.map((question, qIndex) => {
                    const picked = selected[qIndex] || [];
                    const otherActive = String(others[qIndex] || '').trim().length > 0;
                    return (
                        <div
                            className="sag-ask-question"
                            key={question.id}
                            data-testid="sag-ask-question"
                            data-question-id={question.id}
                        >
                            <div className="sag-ask-question-head">
                                <div className="sag-ask-question-title" data-testid="sag-ask-title">
                                    {question.title}
                                </div>
                                <span className="sag-ask-mode">{question.multiple ? '多选' : '单选'}</span>
                            </div>
                            {question.options.length > 0 ? (
                                <div
                                    className="sag-ask-options"
                                    role={question.multiple ? 'group' : 'radiogroup'}
                                    aria-label={question.title}
                                >
                                    {question.options.map((option, oIndex) => {
                                        const isPicked = picked.includes(oIndex);
                                        return (
                                            <button
                                                key={`${question.id}-${oIndex}`}
                                                type="button"
                                                role={question.multiple ? 'checkbox' : 'radio'}
                                                aria-checked={isPicked}
                                                className={`sag-ask-option${isPicked ? ' is-selected' : ''}`}
                                                data-testid="sag-ask-option"
                                                disabled={!!submitting}
                                                onClick={() => toggleOption(qIndex, oIndex)}
                                            >
                                                <span className="sag-ask-option-mark" aria-hidden="true">
                                                    {isPicked ? '✓' : ''}
                                                </span>
                                                <span className="sag-ask-option-label">{option.label}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            ) : null}
                            <div className={`sag-ask-other${otherActive ? ' is-selected' : ''}`}>
                                <span className="sag-ask-other-tag">
                                    <span className="sag-ask-other-mark" aria-hidden="true">{otherActive ? '✓' : ''}</span>
                                    其他
                                </span>
                                <input
                                    type="text"
                                    className="sag-ask-other-input"
                                    data-testid="sag-ask-other-input"
                                    aria-label={`其他回答：${question.title}`}
                                    placeholder="输入其他回答…"
                                    value={others[qIndex] || ''}
                                    disabled={!!submitting}
                                    onChange={event => changeOther(qIndex, event.target.value)}
                                />
                            </div>
                        </div>
                    );
                })}
            </div>
            {localError ? <div className="sag-ask-local-error" role="alert">{localError}</div> : null}
            <div className="sag-ask-actions">
                <button
                    type="button"
                    className="sag-btn sag-btn--ghost sag-btn--sm"
                    data-testid="sag-ask-cancel"
                    disabled={!!submitting}
                    onClick={cancel}
                >
                    {submitting === 'cancel' ? '正在取消…' : '取消回答'}
                </button>
                <button
                    type="button"
                    className="sag-btn sag-btn--primary sag-btn--sm"
                    data-testid="sag-ask-submit"
                    disabled={!!submitting || !complete}
                    title={complete ? '提交回答' : '请先回答所有问题（或点击取消回答）'}
                    onClick={submit}
                >
                    {submitting === 'submit' ? '正在提交…' : '提交回答'}
                </button>
            </div>
        </div>
    );
}