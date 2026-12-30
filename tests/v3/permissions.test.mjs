/**
 * R8 权限模式与内核门禁测试
 *   - 仅查看 / 工作区内修改 / 完全权限 的绑定要求与能力范围
 *   - 内核 invoke 权限拦截（不误触其他错误）、listTools 按会话策略过滤
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    ERROR_CODES,
    PERMISSION_MODES,
    createKernel,
    createPermissionPolicy,
    evaluatePermission,
    normalizePermissionMode
} from '../../src/v3/index.js';

const BOUND = {id: 'tab-1', title: '作品A'};
const ACTIVE = {id: 'tab-1', title: '作品A'};

test('权限模式枚举 / 归一化 / 元数据', () => {
    assert.deepEqual(PERMISSION_MODES.map(m => m.id), ['read-only', 'workspace-write', 'full']);
    assert.equal(normalizePermissionMode('readonly'), 'read-only');
    assert.equal(normalizePermissionMode('workspace'), 'workspace-write');
    assert.equal(normalizePermissionMode('all'), 'full');
    assert.equal(normalizePermissionMode('unknown'), 'workspace-write');
    assert.equal(PERMISSION_MODES.find(m => m.id === 'read-only').requiresBinding, true);
    assert.equal(PERMISSION_MODES.find(m => m.id === 'full').requiresBinding, false);
});

test('evaluatePermission：绑定要求与三种模式的能力范围', () => {
    const read = {id: 'project.listTargets', domain: 'project', risk: 'read'};
    const sourceWrite = {id: 'source.writeTarget', domain: 'source', risk: 'write'};
    const sourceUndo = {id: 'source.undo', domain: 'source', risk: 'write'};
    const editorInvoke = {id: 'editor.invoke', domain: 'editor', risk: 'write'};
    const editorList = {id: 'editor.listActions', domain: 'editor', risk: 'read'};
    const uiRender = {id: 'ui.render', domain: 'ui', risk: 'read'};

    // 未绑定：两种受限模式都拒绝；完全权限放行
    const unboundWrite = createPermissionPolicy({mode: 'workspace-write', workspaceProject: {id: 'w1'}});
    assert.equal(evaluatePermission(unboundWrite, read).allowed, false);
    assert.match(evaluatePermission(unboundWrite, read).message, /绑定/);
    const unboundRead = createPermissionPolicy({mode: 'read-only', workspaceProject: {id: 'w1'}});
    assert.equal(evaluatePermission(unboundRead, read).allowed, false);
    const unboundFull = createPermissionPolicy({mode: 'full', workspaceProject: {id: 'w1'}});
    assert.equal(evaluatePermission(unboundFull, editorInvoke).allowed, true);
    assert.equal(evaluatePermission(unboundFull, editorList).allowed, true);

    // 已绑定但未激活：全部拒绝
    const inactive = createPermissionPolicy({
        mode: 'workspace-write', workspaceProject: {id: 'w1'},
        boundScratchProject: BOUND, activeScratchProject: {id: 'tab-2', title: '作品B'}
    });
    assert.equal(evaluatePermission(inactive, read).allowed, false);
    assert.match(evaluatePermission(inactive, read).message, /未在编辑器中激活/);
    const closed = createPermissionPolicy({
        mode: 'read-only', workspaceProject: {id: 'w1'},
        boundScratchProject: BOUND, activeScratchProject: null
    });
    assert.equal(evaluatePermission(closed, read).allowed, false);

    // 仅查看：读项目内容放行，写与全局功能拒绝
    const readOnly = createPermissionPolicy({
        mode: 'read-only', workspaceProject: {id: 'w1'},
        boundScratchProject: BOUND, activeScratchProject: ACTIVE
    });
    assert.equal(evaluatePermission(readOnly, read).allowed, true);
    assert.equal(evaluatePermission(readOnly, {id: 'file.read', domain: 'file', risk: 'read'}).allowed, true);
    const roWrite = evaluatePermission(readOnly, sourceWrite);
    assert.equal(roWrite.allowed, false);
    assert.match(roWrite.message, /仅可查看/);
    assert.equal(evaluatePermission(readOnly, editorList).allowed, false);

    // 工作区内修改：读与项目脚本写入放行，编辑器/UI 拒绝
    const workspaceWrite = createPermissionPolicy({
        mode: 'workspace-write', workspaceProject: {id: 'w1'},
        boundScratchProject: BOUND, activeScratchProject: ACTIVE
    });
    assert.equal(evaluatePermission(workspaceWrite, read).allowed, true);
    assert.equal(evaluatePermission(workspaceWrite, sourceWrite).allowed, true);
    assert.equal(evaluatePermission(workspaceWrite, sourceUndo).allowed, true);
    assert.equal(evaluatePermission(workspaceWrite, editorInvoke).allowed, false);
    assert.equal(evaluatePermission(workspaceWrite, editorList).allowed, false);
    assert.equal(evaluatePermission(workspaceWrite, uiRender).allowed, false);

    // 完全权限：不绑定、任何域都放行
    assert.equal(evaluatePermission(unboundFull, sourceWrite).allowed, true);
    assert.equal(evaluatePermission(unboundFull, uiRender).allowed, true);
    // null 策略 = 关闭门禁（兼容旧测试/直接调用）
    assert.equal(evaluatePermission(null, editorInvoke).allowed, true);
});

const makeHost = () => ({
    project: {
        listTargets: () => ({available: true, editingTargetId: 't1', targets: []}),
        getRevision: () => 0
    },
    source: {
        listTargets: () => ({targets: []}),
        readTarget: () => null,
        getSymbols: () => ({}),
        writeTarget: ({targetId, blocks}) => ({targetId, blocks}),
        undoLast: () => null
    },
    runtime: {getFps: () => 60},
    editor: {
        listActions: () => ({actions: [], total: 0}),
        getAction: () => null,
        invoke: async (id, params) => ({ok: true, value: params && params.value, message: 'ok', action: {id}}),
        openSettings: () => ({ok: true, tab: 'theme'})
    }
});

test('内核门禁：invoke 拒绝与 listTools 过滤均按会话策略生效', async () => {
    const kernel = createKernel({host: makeHost()});
    let policy = createPermissionPolicy({
        mode: 'read-only', workspaceProject: {id: 'ws-1', name: '项目一'},
        boundScratchProject: BOUND, activeScratchProject: ACTIVE
    });
    kernel.setPolicyResolver(() => policy);

    const read = await kernel.invoke('project.listTargets', {}, {sessionId: 's1'});
    assert.equal(read.ok, true);

    const deniedWrite = await kernel.invoke(
        'source.writeTarget',
        {targetId: 't1', blocks: {}},
        {sessionId: 's1', baseRev: kernel.getRevision()}
    );
    assert.equal(deniedWrite.ok, false);
    assert.equal(deniedWrite.error.code, ERROR_CODES.PERMISSION_DENIED);
    assert.equal(kernel.getRevision(), 0, '被拒绝的写操作不推进 revision');
    assert.equal(JSON.stringify(deniedWrite).includes('sk-'), false);

    const deniedEditor = await kernel.invoke('editor.invoke', {actionId: 'settings.theme.accent', params: {value: 'red'}}, {sessionId: 's1', baseRev: 0});
    assert.equal(deniedEditor.ok, false);
    assert.equal(deniedEditor.error.code, ERROR_CODES.PERMISSION_DENIED);

    const readOnlyTools = kernel.listTools({sessionId: 's1'}).map(t => t.name);
    assert.ok(readOnlyTools.includes('project__listTargets'));
    assert.ok(readOnlyTools.includes('source__readTarget'));
    assert.equal(readOnlyTools.includes('source__writeTarget'), false);
    assert.equal(readOnlyTools.includes('editor__invoke'), false);
    assert.equal(readOnlyTools.includes('editor__listActions'), false);

    // 切到工作区内修改：允许脚本写，仍不允许编辑器设置
    policy = createPermissionPolicy({
        mode: 'workspace-write', workspaceProject: {id: 'ws-1'},
        boundScratchProject: BOUND, activeScratchProject: ACTIVE
    });
    const allowedWrite = await kernel.invoke(
        'source.writeTarget',
        {targetId: 't1', blocks: {}},
        {sessionId: 's1', baseRev: kernel.getRevision()}
    );
    assert.equal(allowedWrite.ok, true);
    assert.equal(kernel.getRevision(), 1);
    const workspaceTools = kernel.listTools({sessionId: 's1'}).map(t => t.name);
    assert.ok(workspaceTools.includes('source__writeTarget'));
    assert.equal(workspaceTools.includes('editor__invoke'), false);

    // 切到完全权限：不绑定也可调用编辑器全部动作
    policy = createPermissionPolicy({mode: 'full', workspaceProject: {id: 'ws-1'}});
    const fullInvoke = await kernel.invoke(
        'editor.invoke',
        {actionId: 'settings.theme.accent', params: {value: 'red'}},
        {sessionId: 's1', baseRev: kernel.getRevision()}
    );
    assert.equal(fullInvoke.ok, true);
    assert.equal(fullInvoke.data.value, 'red');
    const fullTools = kernel.listTools({sessionId: 's1'}).map(t => t.name);
    assert.ok(fullTools.includes('editor__invoke'));
    assert.ok(fullTools.includes('editor__listActions'));

    // 未传 sessionId 时不启用会话门禁（内核自身的直接调用/旧测试兼容）
    const noSession = kernel.listTools().map(t => t.name);
    assert.ok(noSession.includes('editor__invoke'));
});