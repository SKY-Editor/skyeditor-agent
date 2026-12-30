/**
 * Agent 工作区项目存储与 Scratch 绑定状态测试
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    AGENT_PROJECTS_KEY,
    loadAgentProjects,
    saveAgentProjects,
    getActiveAgentProject,
    getAgentProjectById,
    setActiveAgentProject,
    createAgentProject,
    updateAgentProject,
    deleteAgentProject,
    getScratchBindingStatus
} from '../../src/ui/v4/agentProjects.js';

const makeStorage = () => {
    const map = new Map();
    return {
        getItem: key => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => map.set(key, String(value)),
        removeItem: key => map.delete(key)
    };
};

test('Agent 工作区项目：首次不自动创建默认项目，旧默认项目会被清理', () => {
    const storage = makeStorage();
    const state = loadAgentProjects(storage);
    assert.equal(state.projects.length, 0);
    assert.equal(state.activeProjectId, '');
    assert.equal(getActiveAgentProject(state), null);
    assert.equal(storage.getItem(AGENT_PROJECTS_KEY), null);

    // 损坏数据恢复为空列表
    storage.setItem(AGENT_PROJECTS_KEY, '{bad json');
    const recovered = loadAgentProjects(storage);
    assert.equal(recovered.projects.length, 0);

    // 旧版本自动生成的未绑定「默认项目」会被清理，且不写回占位项目
    const now = Date.now();
    storage.setItem(AGENT_PROJECTS_KEY, JSON.stringify({
        version: 1,
        activeProjectId: 'ws-default',
        projects: [{id: 'ws-default', name: '默认项目', scratchProject: null, createdAt: now, updatedAt: now}]
    }));
    const cleaned = loadAgentProjects(storage);
    assert.equal(cleaned.projects.length, 0);
    assert.equal(cleaned.activeProjectId, '');
    assert.equal(JSON.parse(storage.getItem(AGENT_PROJECTS_KEY)).projects.length, 0);

    // 已绑定 Scratch 项目的同名项目属于用户配置，不会被清理
    storage.setItem(AGENT_PROJECTS_KEY, JSON.stringify({
        version: 1,
        activeProjectId: 'ws-bound',
        projects: [{id: 'ws-bound', name: '默认项目', scratchProject: {id: 'tab-1', title: '作品A'}, createdAt: now, updatedAt: now}]
    }));
    const kept = loadAgentProjects(storage);
    assert.equal(kept.projects.length, 1);
    assert.equal(kept.activeProjectId, 'ws-bound');
});

test('Agent 工作区项目：创建 / 重命名 / 绑定 / 切换 / 可删除最后一个项目', () => {
    const storage = makeStorage();
    let state = loadAgentProjects(storage);
    assert.equal(state.projects.length, 0);

    state = createAgentProject(state, {
        name: '  我的游戏  ',
        scratchProject: {id: 'tab-1', title: '作品A'}
    });
    assert.equal(state.projects.length, 1);
    const first = state.projects[0];
    assert.equal(first.name, '我的游戏');
    assert.equal(first.scratchProject.id, 'tab-1');
    assert.equal(state.activeProjectId, first.id);
    const firstId = state.activeProjectId;

    state = createAgentProject(state, {
        name: '官网改版',
        scratchProject: null
    });
    assert.equal(state.projects.length, 2);
    const second = state.projects[0];
    assert.equal(second.name, '官网改版');
    assert.equal(state.activeProjectId, second.id);
    assert.equal(state.projects[1].id, firstId);

    state = updateAgentProject(state, second.id, {name: '新名字', scratchProject: {id: 'tab-2', title: '作品B'}});
    assert.equal(getAgentProjectById(state, second.id).name, '新名字');
    assert.equal(getAgentProjectById(state, second.id).scratchProject.title, '作品B');
    state = updateAgentProject(state, second.id, {scratchProject: null});
    assert.equal(getAgentProjectById(state, second.id).scratchProject, null);

    state = setActiveAgentProject(state, firstId);
    assert.equal(state.activeProjectId, firstId);

    // 持久化往返
    const saved = saveAgentProjects(state, storage);
    assert.equal(saved.projects.length, 2);
    const reloaded = loadAgentProjects(storage);
    assert.equal(reloaded.projects.length, 2);
    assert.equal(reloaded.projects[0].name, '新名字');

    // 删除一个后仍保留一个；最后一个也允许删除，删空后 activeProjectId 为空
    state = deleteAgentProject(reloaded, firstId);
    assert.equal(state.projects.length, 1);
    assert.equal(state.activeProjectId, second.id);
    const afterLast = deleteAgentProject(state, second.id);
    assert.equal(afterLast.projects.length, 0);
    assert.equal(afterLast.activeProjectId, '');
    assert.equal(getActiveAgentProject(afterLast), null);
});

test('Scratch 绑定状态：unbound / bound / inactive / closed', () => {
    const project = {id: 'ws-1', scratchProject: {id: 'tab-1', title: '作品A'}};
    assert.equal(getScratchBindingStatus({id: 'ws-x', scratchProject: null}, {projects: [], activeProjectId: null}).state, 'unbound');
    assert.equal(getScratchBindingStatus(project, {
        projects: [{id: 'tab-1', title: '作品A'}], activeProjectId: 'tab-1'
    }).state, 'bound');
    assert.equal(getScratchBindingStatus(project, {
        projects: [{id: 'tab-1', title: '作品A'}, {id: 'tab-2', title: '作品B'}], activeProjectId: 'tab-2'
    }).state, 'inactive');
    assert.equal(getScratchBindingStatus(project, {
        projects: [{id: 'tab-2', title: '作品B'}], activeProjectId: 'tab-2'
    }).state, 'closed');
    assert.equal(getScratchBindingStatus(project, {projects: [], activeProjectId: null}).state, 'closed');
});