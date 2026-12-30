/**
 * R5 多窗口通道测试（agentChannel）
 * 覆盖：
 *   - 内存 hub：互相发现（peers）、leader 选举（windowId 最小者）
 *   - 聊天锁：持锁窗口阻止其它窗口发送，释放后放行，锁事件广播
 *   - revision / session-summary 广播
 *   - 窗口退出（bye）与心跳超时（tick）清理 peer 与其持有的锁
 *   - roundTrip 往返延迟测量
 *   - skyAgentHost 传输：走 host.invoke('session:broadcast') / host.on 回调
 * 运行：npm run test:v3
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    AGENT_CHANNEL_KIND,
    createMemoryTransportHub,
    createSkyAgentHostTransport,
    createDefaultTransport,
    createAgentChannel
} from '../../src/v3/window/agentChannel.js';

const flush = () => new Promise(resolve => setTimeout(resolve, 10));

const makePair = (options = {}) => {
    const hub = createMemoryTransportHub();
    const a = createAgentChannel({
        windowId: 'win-a',
        transport: hub.createTransport(),
        heartbeatMs: 0,
        peerTimeoutMs: 60000,
        ...options.a
    });
    const b = createAgentChannel({
        windowId: 'win-b',
        transport: hub.createTransport(),
        heartbeatMs: 0,
        peerTimeoutMs: 60000,
        ...options.b
    });
    return {hub, a, b};
};

test('两个窗口通过通道互相发现，leader 为 windowId 最小者', async () => {
    const {hub, a, b} = makePair();
    a.start();
    const joined = [];
    a.on('peer-joined', info => joined.push(info.windowId));
    b.start();
    await flush();
    assert.deepEqual(a.getPeers().map(peer => peer.windowId), ['win-b']);
    assert.deepEqual(b.getPeers().map(peer => peer.windowId), ['win-a']);
    assert.deepEqual(joined, ['win-b']);
    assert.equal(a.leaderId(), 'win-a');
    assert.equal(a.isLeader(), true);
    assert.equal(b.isLeader(), false);
    assert.equal(b.leaderId(), 'win-a');

    // 第三个窗口加入：leader 仍是最小 windowId
    const c = createAgentChannel({windowId: 'win-0', transport: hub.createTransport(), heartbeatMs: 0, peerTimeoutMs: 60000});
    c.start();
    await flush();
    assert.equal(c.isLeader(), true);
    assert.equal(a.isLeader(), false);
    assert.equal(a.getPeers().length, 2);
    c.stop();
    a.stop();
    b.stop();
});

test('聊天锁：一个窗口持锁时另一窗口被拦截，释放后可以获取', async () => {
    const {a, b} = makePair();
    a.start();
    b.start();
    await flush();

    const seenByB = [];
    b.on('chat-lock', info => seenByB.push(info));
    assert.equal(a.acquireChatLock('s1'), true);
    await flush();
    assert.equal(b.isChatLockedByOther('s1'), true);
    assert.equal(b.acquireChatLock('s1'), false, '另一窗口持锁时应拦截');
    assert.equal(seenByB.length, 1);
    assert.equal(seenByB[0].owner, 'win-a');
    assert.equal(seenByB[0].sessionId, 's1');

    // 不同会话互不影响
    assert.equal(b.acquireChatLock('s2'), true);
    await flush();
    assert.equal(a.isChatLockedByOther('s2'), true);
    assert.equal(a.isChatLockedByOther('s1'), false);
    b.releaseChatLock('s2');
    await flush();

    // 释放后对方可获取
    a.releaseChatLock('s1');
    await flush();
    assert.equal(b.isChatLockedByOther('s1'), false);
    assert.equal(b.acquireChatLock('s1'), true);
    await flush();
    const busy = a.getPeerBusySession();
    assert.equal(busy.sessionId, 's1');
    assert.equal(busy.owner, 'win-b');

    a.stop();
    b.stop();
});

test('revision 与 session-summary 广播到其它窗口', async () => {
    const {a, b} = makePair();
    a.start();
    b.start();
    await flush();

    const revisions = [];
    b.on('revision', info => revisions.push(info));
    a.announceRevision(5, {projectKey: '新建作品'});
    await flush();
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0].revision, 5);
    assert.equal(revisions[0].projectKey, '新建作品');
    assert.equal(revisions[0].from, 'win-a');
    assert.equal(b.getRevisionState().remote.revision, 5);
    assert.equal(a.getRevisionState().remote, null, '自己的 revision 不算远程');
    assert.equal(a.getRevisionState().localRevision, 5);

    const summaries = [];
    a.on('session-summary', info => summaries.push(info));
    b.send('session-summary', {sessionId: 's1', title: '关于造型'});
    await flush();
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].sessionId, 's1');
    assert.equal(summaries[0].title, '关于造型');
    assert.equal(summaries[0].from, 'win-b');

    a.stop();
    b.stop();
});

test('窗口退出（bye）与心跳超时（tick）都会清理 peer 及其持有的锁', async () => {
    // 1) 正常退出：stop() 广播 bye
    const pair = makePair();
    pair.a.start();
    pair.b.start();
    await flush();
    pair.b.acquireChatLock('s-by');
    await flush();
    assert.equal(pair.a.isChatLockedByOther('s-by'), true);
    const releasedByA = [];
    pair.a.on('chat-release', info => releasedByA.push(info));
    pair.b.stop();
    await flush();
    assert.deepEqual(pair.a.getPeers(), []);
    assert.deepEqual(pair.a.getChatLocks(), {});
    assert.equal(releasedByA.length, 1, '离线窗口持有的锁释放时要通知界面');
    assert.equal(releasedByA[0].sessionId, 's-by');
    assert.equal(releasedByA[0].reason, 'bye');
    pair.a.stop();

    // 2) 心跳超时：时钟前进后 tick() 清理
    let clock = 1000;
    const hub = createMemoryTransportHub();
    const opts = {heartbeatMs: 0, peerTimeoutMs: 1000, now: () => clock};
    const c = createAgentChannel({windowId: 'win-c', transport: hub.createTransport(), ...opts});
    const d = createAgentChannel({windowId: 'win-d', transport: hub.createTransport(), ...opts});
    c.start();
    d.start();
    await flush();
    d.acquireChatLock('s-timeout');
    await flush();
    assert.equal(c.isChatLockedByOther('s-timeout'), true);
    clock += 2000;
    const timeoutReleases = [];
    c.on('chat-release', info => timeoutReleases.push(info));
    const left = c.tick();
    assert.deepEqual(left, ['win-d']);
    assert.deepEqual(c.getPeers(), []);
    assert.equal(c.isChatLockedByOther('s-timeout'), false);
    assert.deepEqual(c.getChatLocks(), {});
    assert.equal(timeoutReleases.length, 1);
    assert.equal(timeoutReleases[0].reason, 'timeout');
    c.stop();
    d.stop();
});

test('roundTrip 测量跨窗口往返延迟（< 200ms）', async () => {
    const {a, b} = makePair();
    a.start();
    b.start();
    await flush();
    const result = await a.roundTrip({timeoutMs: 1000});
    assert.equal(result.ok, true);
    assert.equal(result.from, 'win-b');
    assert.equal(typeof result.latencyMs, 'number');
    assert.ok(result.latencyMs >= 0 && result.latencyMs < 200, `延迟 ${result.latencyMs}ms 应小于 200ms`);

    // 没有 peer 时超时
    const hub = createMemoryTransportHub();
    const lonely = createAgentChannel({windowId: 'win-lonely', transport: hub.createTransport(), heartbeatMs: 0});
    lonely.start();
    const timeout = await lonely.roundTrip({timeoutMs: 30});
    assert.equal(timeout.ok, false);
    assert.equal(timeout.timeout, true);
    lonely.stop();
    a.stop();
    b.stop();
});

test('skyAgentHost 传输：发送走 session:broadcast，接收走 host.on 回调', async () => {
    const invokes = [];
    const handlers = [];
    const host = {
        invoke: async (channel, payload) => {
            invokes.push({channel, payload});
            return {delivered: 1};
        },
        on: callback => {
            handlers.push(callback);
            return () => {
                const index = handlers.indexOf(callback);
                if (index >= 0) handlers.splice(index, 1);
            };
        }
    };
    const transport = createSkyAgentHostTransport(host);
    const received = [];
    const unsubscribe = transport.subscribe(message => received.push(message));
    transport.post({kind: AGENT_CHANNEL_KIND, type: 'hello'});
    assert.equal(invokes.length, 1);
    assert.equal(invokes[0].channel, 'session:broadcast');
    assert.equal(invokes[0].payload.type, 'hello');
    assert.equal(handlers.length, 1);
    handlers[0]({kind: AGENT_CHANNEL_KIND, type: 'revision', from: 'win-x', payload: {revision: 3}});
    assert.equal(received.length, 1);
    assert.equal(received[0].payload.revision, 3);
    unsubscribe();
    handlers[0]({kind: AGENT_CHANNEL_KIND, type: 'revision', from: 'win-x', payload: {revision: 4}});
    assert.equal(received.length, 1, '取消订阅后不再收到');
    transport.close();
    assert.equal(handlers.length, 0);

    // createDefaultTransport 优先使用传入的 host
    const defaultTransport = createDefaultTransport({host});
    assert.equal(defaultTransport.kind, 'skyAgentHost');
    defaultTransport.close();
});