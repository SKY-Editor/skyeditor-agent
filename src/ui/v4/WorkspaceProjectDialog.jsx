/**
 * SKY Agent v4 UI — Agent 工作区项目对话框（新建 / 编辑 / 删除）
 *
 * Agent 工作区项目独立于文件管理器里的 Scratch 项目，用于组织对话；
 * 可选绑定一个当前已在编辑器中打开的 Scratch 项目，作为「仅可查看 / 工作区内修改」的授权范围。
 */
import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './primitives.jsx';

export default function WorkspaceProjectDialog({
    mode = 'create',
    project = null,
    openProjects = {projects: [], activeProjectId: null},
    onSave,
    onDelete,
    onClose
}) {
    const editing = mode === 'edit' && project ? project : null;
    const [name, setName] = useState(editing ? editing.name : '');
    const [bindId, setBindId] = useState(
        editing && editing.scratchProject && editing.scratchProject.id ? String(editing.scratchProject.id) : ''
    );
    const [error, setError] = useState('');
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const inputRef = useRef(null);

    useEffect(() => {
        if (inputRef.current) {
            inputRef.current.focus();
            try { inputRef.current.select(); } catch (e) { /* ignore */ }
        }
    }, []);

    const openList = Array.isArray(openProjects && openProjects.projects) ? openProjects.projects : [];
    const activeOpenId = openProjects && openProjects.activeProjectId ? String(openProjects.activeProjectId) : '';
    const bound = editing && editing.scratchProject && editing.scratchProject.id ? editing.scratchProject : null;
    const boundOpen = bound ? openList.find(p => p && String(p.id) === String(bound.id)) || null : null;
    const boundMissing = !!bound && !boundOpen;
    const selectedOpen = bindId ? openList.find(p => p && String(p.id) === bindId) || null : null;

    const submit = e => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        if (!clean) {
            setError('请输入 Agent 工作区项目名称');
            return;
        }
        let scratchProject = null;
        if (bindId) {
            if (selectedOpen) {
                scratchProject = {id: selectedOpen.id, title: selectedOpen.title || '未命名 Scratch 项目'};
            } else if (bound && String(bound.id) === String(bindId)) {
                scratchProject = {id: bound.id, title: bound.title || '未命名 Scratch 项目'};
            } else {
                setError('选择的 Scratch 项目当前未打开，请重新选择');
                return;
            }
        }
        if (typeof onSave === 'function') {
            onSave({
                ...(editing ? {id: editing.id} : {}),
                name: clean,
                scratchProject
            });
        }
        if (typeof onClose === 'function') onClose();
    };

    const doDelete = async () => {
        if (!editing || deleting) return;
        if (!confirmDelete) {
            setConfirmDelete(true);
            setError('');
            return;
        }
        setDeleting(true);
        try {
            const result = typeof onDelete === 'function' ? await onDelete(editing.id) : {ok: false, error: '无法删除'};
            if (result && result.ok === false) {
                setError(result.error || '删除失败');
                setConfirmDelete(false);
                setDeleting(false);
                return;
            }
            if (typeof onClose === 'function') onClose();
        } catch (err) {
            setError(err && err.message ? err.message : '删除失败');
            setConfirmDelete(false);
            setDeleting(false);
        }
    };

    return (
        <div
            className="sag-modal sag-ws-modal"
            role="presentation"
            data-testid="sag-workspace-dialog"
            onClick={() => { if (typeof onClose === 'function') onClose(); }}
        >
            <form
                className="sag-ws-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={editing ? '编辑 Agent 工作区项目' : '新建 Agent 工作区项目'}
                onClick={e => e.stopPropagation()}
                onSubmit={submit}
            >
                <div className="sag-ws-dialog-head">
                    <span className="sag-ws-dialog-title">{editing ? '编辑 Agent 工作区项目' : '新建 Agent 工作区项目'}</span>
                    <button type="button" className="sag-iconbtn" onClick={onClose} aria-label="关闭" title="关闭">
                        <Icon name="close" size={14} />
                    </button>
                </div>
                <div className="sag-ws-dialog-body">
                    <p className="sag-ws-dialog-desc">
                        Agent 工作区项目只用于组织对话与限定授权范围，和文件管理器里的 Scratch 项目互相独立。
                    </p>
                    <label className="sag-ws-field">
                        <span className="sag-ws-field-label">项目名称</span>
                        <input
                            ref={inputRef}
                            type="text"
                            className="sag-ws-input"
                            value={name}
                            maxLength={40}
                            placeholder="例如：校车项目、官网改版"
                            onChange={e => { setName(e.target.value); setError(''); }}
                            data-testid="sag-workspace-name"
                        />
                    </label>
                    <label className="sag-ws-field">
                        <span className="sag-ws-field-label">绑定已打开的 Scratch 项目（可选）</span>
                        <select
                            className="sag-ws-select"
                            value={bindId}
                            onChange={e => { setBindId(e.target.value); setError(''); }}
                            data-testid="sag-workspace-bind"
                        >
                            <option value="">不绑定（仅「完全权限」下可用）</option>
                            {openList.map(p => (
                                <option key={p.id} value={String(p.id)}>
                                    {(p.title || '未命名 Scratch 项目') + (p.dirty ? '（未保存）' : '') + (String(p.id) === activeOpenId ? ' · 当前激活' : '')}
                                </option>
                            ))}
                            {boundMissing && (
                                <option value={String(bound.id)}>
                                    {`${bound.title || '未命名 Scratch 项目'}（当前未打开）`}
                                </option>
                            )}
                        </select>
                    </label>
                    <div className="sag-ws-hint">
                        {openList.length === 0 && !boundMissing ? (
                            <span>编辑器当前没有打开任何 Scratch 项目；可以先不绑定保存，之后再回来绑定。</span>
                        ) : selectedOpen && String(selectedOpen.id) !== activeOpenId ? (
                            <span>该项目不是当前激活的项目标签；保存后会请求编辑器切换过去。</span>
                        ) : boundMissing ? (
                            <span>原绑定的 Scratch 项目当前未打开；保留绑定后需要重新打开它才能使用受限权限。</span>
                        ) : bindId ? (
                            <span>「仅可查看」「工作区内修改」将只允许访问这个 Scratch 项目。</span>
                        ) : (
                            <span>未绑定 Scratch 项目时，只有「完全权限」可以发送消息并调用工具。</span>
                        )}
                    </div>
                    {confirmDelete ? (
                        <div className="sag-ws-hint">删除项目不会删除其中的对话，会话会保留并继续显示在工作区列表中。</div>
                    ) : null}
                    {error ? <div className="sag-ws-error" role="alert" data-testid="sag-workspace-error">{error}</div> : null}
                </div>
                <div className="sag-ws-dialog-foot">
                    {editing ? (
                        <button
                            type="button"
                            className={`sag-btn sag-btn--sm${confirmDelete ? ' sag-btn--danger' : ''}`}
                            onClick={doDelete}
                            disabled={deleting}
                            title="删除这个 Agent 工作区项目"
                            data-testid="sag-workspace-delete"
                        >
                            <Icon name="trash" size={13} />
                            {deleting ? '正在删除…' : (confirmDelete ? '确认删除项目？' : '删除项目')}
                        </button>
                    ) : <span />}
                    <div className="sag-ws-dialog-actions">
                        <button type="button" className="sag-btn sag-btn--ghost sag-btn--sm" onClick={onClose}>取消</button>
                        <button type="submit" className="sag-btn sag-btn--primary sag-btn--sm" data-testid="sag-workspace-save">
                            {editing ? '保存' : '创建项目'}
                        </button>
                    </div>
                </div>
            </form>
        </div>
    );
}

/** 工作区项目「更多 → 删除工作区」确认框（复用项目对话框样式） */
export function WorkspaceProjectDeleteDialog({ project, onDelete, onClose }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const name = project && project.name ? project.name : '未命名项目';

    const doDelete = async () => {
        if (!project || busy) return;
        setBusy(true);
        setError('');
        try {
            const result = typeof onDelete === 'function' ? await onDelete(project.id) : { ok: false, error: '无法删除' };
            if (result && result.ok === false) {
                setError(result.error || '删除失败');
                setBusy(false);
                return;
            }
            if (typeof onClose === 'function') onClose();
        } catch (err) {
            setError(err && err.message ? err.message : '删除失败');
            setBusy(false);
        }
    };

    return (
        <div
            className="sag-modal sag-ws-modal"
            role="presentation"
            data-testid="sag-project-delete-dialog"
            onClick={() => { if (!busy && typeof onClose === 'function') onClose(); }}
        >
            <div
                className="sag-ws-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="删除 Agent 工作区项目"
                onClick={e => e.stopPropagation()}
            >
                <div className="sag-ws-dialog-head">
                    <span className="sag-ws-dialog-title">删除工作区项目</span>
                    <button type="button" className="sag-iconbtn" onClick={onClose} disabled={busy} aria-label="关闭" title="关闭">
                        <Icon name="close" size={14} />
                    </button>
                </div>
                <div className="sag-ws-dialog-body">
                    <p className="sag-ws-dialog-desc">
                        确定删除工作区项目「{name}」吗？删除项目不会删除其中的对话，会话会保留并显示在「未归属会话」中。
                    </p>
                    {error ? <div className="sag-ws-error" role="alert" data-testid="sag-project-delete-error">{error}</div> : null}
                </div>
                <div className="sag-ws-dialog-foot">
                    <span />
                    <div className="sag-ws-dialog-actions">
                        <button type="button" className="sag-btn sag-btn--ghost sag-btn--sm" onClick={onClose} disabled={busy} data-testid="sag-project-delete-cancel">取消</button>
                        <button type="button" className="sag-btn sag-btn--danger sag-btn--sm" onClick={doDelete} disabled={busy} data-testid="sag-project-delete-confirm">
                            <Icon name="trash" size={13} />
                            {busy ? '正在删除…' : '删除工作区'}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}