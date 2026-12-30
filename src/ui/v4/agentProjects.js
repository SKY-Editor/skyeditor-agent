/**
 * Agent 工作区项目（独立于 SKYEditor 文件管理器里的 Scratch 项目）
 *
 * 每个 Agent 工作区项目是对话的归属容器；可选择性绑定一个当前在编辑器中打开的
 * Scratch 项目（tab id + 标题快照），用来在「仅查看 / 工作区内修改」模式下授权
 * Agent 读取/修改该项目。未绑定或完全权限不强制绑定。
 *
 * 数据仅保存轻量元数据，localStorage 持久化；会话通过 workspaceProjectId 关联。
 */

export const AGENT_PROJECTS_KEY = 'sky-agent-workspace-projects-v1';
export const AGENT_PROJECTS_VERSION = 1;
export const DEFAULT_AGENT_PROJECT_NAME = '默认项目';

const makeId = () => `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const normalizeScratchProject = value => {
    if (!value || typeof value !== 'object') return null;
    const id = String(value.id == null ? '' : value.id).trim();
    if (!id) return null;
    return {id, title: String(value.title || '').trim() || '未命名 Scratch 项目'};
};

const normalizeProject = (raw, now = Date.now()) => {
    if (!raw || typeof raw !== 'object' || !raw.id) return null;
    return {
        id: String(raw.id),
        name: String(raw.name || '').replace(/\s+/g, ' ').trim().slice(0, 40) || '未命名 Agent 项目',
        scratchProject: normalizeScratchProject(raw.scratchProject),
        createdAt: Number(raw.createdAt) || now,
        updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || now
    };
};

const normalizeState = (raw, now = Date.now()) => {
    const projects = [];
    const seen = new Set();
    if (raw && Array.isArray(raw.projects)) {
        raw.projects.forEach(item => {
            const p = normalizeProject(item, now);
            if (p && !seen.has(p.id)) {
                seen.add(p.id);
                projects.push(p);
            }
        });
    }
    let activeProjectId = raw && raw.activeProjectId ? String(raw.activeProjectId) : '';
    if (!projects.some(p => p.id === activeProjectId)) {
        activeProjectId = projects[0] ? projects[0].id : '';
    }
    return {version: AGENT_PROJECTS_VERSION, activeProjectId, projects};
};

/**
 * 读取工作区项目状态。
 * 不再自动创建「默认项目」：首次使用或没有项目时返回空列表，由用户按需添加工作区；
 * 旧版本自动生成的未绑定「默认项目」会在读取时清理掉（对话本身不会删除）。
 */
export const loadAgentProjects = (storage) => {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    let raw = null;
    if (store) {
        try {
            const text = store.getItem(AGENT_PROJECTS_KEY);
            if (text) raw = JSON.parse(text);
        } catch (e) { raw = null; }
    }
    const now = Date.now();
    let state = normalizeState(raw, now);
    // 兼容旧版本自动创建的「默认项目」（未绑定任何 Scratch 项目）：直接移除，不再保留这个不可删除的占位项目
    if (state.projects.length > 0) {
        const cleaned = state.projects.filter(p => !(p.name === DEFAULT_AGENT_PROJECT_NAME && !p.scratchProject));
        if (cleaned.length !== state.projects.length) {
            state = normalizeState({...state, projects: cleaned}, now);
            if (store) {
                try { store.setItem(AGENT_PROJECTS_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
            }
        }
    }
    return state;
};

export const saveAgentProjects = (state, storage) => {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return state;
    const normalized = normalizeState(state);
    try { store.setItem(AGENT_PROJECTS_KEY, JSON.stringify(normalized)); } catch (e) { /* ignore */ }
    return normalized;
};

export const getActiveAgentProject = state => {
    if (!state || !Array.isArray(state.projects)) return null;
    return state.projects.find(p => p.id === state.activeProjectId) || state.projects[0] || null;
};

export const getAgentProjectById = (state, id) => {
    if (!state || !Array.isArray(state.projects) || !id) return null;
    return state.projects.find(p => p.id === id) || null;
};

export const setActiveAgentProject = (state, id) => {
    const normalized = normalizeState(state);
    if (!normalized.projects.some(p => p.id === id)) return normalized;
    normalized.activeProjectId = id;
    return normalized;
};

export const createAgentProject = (state, {name, scratchProject = null} = {}) => {
    const normalized = normalizeState(state);
    const now = Date.now();
    const project = {
        id: makeId(),
        name: String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40) || '新 Agent 项目',
        scratchProject: normalizeScratchProject(scratchProject),
        createdAt: now,
        updatedAt: now
    };
    normalized.projects = [project, ...normalized.projects];
    normalized.activeProjectId = project.id;
    return normalized;
};

export const updateAgentProject = (state, id, patch = {}) => {
    const normalized = normalizeState(state);
    const target = normalized.projects.find(p => p.id === id);
    if (!target) return normalized;
    if (Object.prototype.hasOwnProperty.call(patch, 'name')) {
        const next = String(patch.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        if (next) target.name = next;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'scratchProject')) {
        target.scratchProject = normalizeScratchProject(patch.scratchProject);
    }
    target.updatedAt = Date.now();
    return normalized;
};

/** 删除工作区项目；允许删空列表（不再强制保留最后一个项目） */
export const deleteAgentProject = (state, id) => {
    const normalized = normalizeState(state);
    const next = normalized.projects.filter(p => p.id !== id);
    if (next.length === normalized.projects.length) return normalized;
    normalized.projects = next;
    if (!next.some(p => p.id === normalized.activeProjectId)) {
        normalized.activeProjectId = next[0] ? next[0].id : '';
    }
    return normalized;
};

/**
 * 绑定状态：bound（已绑定且编辑器激活中）/ inactive（绑定项目已打开但未激活）/ closed（绑定项目未打开）/ unbound（未绑定）
 * @param {object|null} project Agent 工作区项目
 * @param {{projects?: Array<object>, activeProjectId?: string|null}|null} openProjects 编辑器打开项目快照
 */
export const getScratchBindingStatus = (project, openProjects) => {
    const bound = project && project.scratchProject && project.scratchProject.id ? project.scratchProject : null;
    if (!bound) return {state: 'unbound', bound: null, openProject: null};
    const list = openProjects && Array.isArray(openProjects.projects) ? openProjects.projects : [];
    const openProject = list.find(item => item && String(item.id) === String(bound.id)) || null;
    if (!openProject) return {state: 'closed', bound, openProject: null};
    const activeId = openProjects && openProjects.activeProjectId ? String(openProjects.activeProjectId) : '';
    if (activeId && activeId === String(bound.id)) return {state: 'bound', bound, openProject};
    return {state: 'inactive', bound, openProject};
};