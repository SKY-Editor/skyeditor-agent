/**
 * R4 Agent 工作区测试（file.listTree / stat / read / search / reveal）
 * 用假的 vm + 与 scratch-gui buildProjectFileTree 同形状的树验证：
 *   - 目录浏览与摘要
 *   - 工程 JSON 文本读取 + maxChars 截断
 *   - 文本资源（svg）解码；二进制资源（png/wav）默认只给元信息，includeData 才给 data URI
 *   - 文件夹不能当文件读（E_NOT_A_FILE）、路径不存在（E_PATH_NOT_FOUND）
 *   - 按名称搜索、按 kind 过滤
 *   - reveal：无桥返回 no_bridge；有 onReveal 回调时执行
 * 运行：npm run test:v3
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {createEditorHost} from '../../src/v3/host/editorHost.js';
import {createKernel} from '../../src/v3/core/kernel.js';
import {ERROR_CODES} from '../../src/v3/shared/errors.js';

const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
const encoder = new TextEncoder();

const svgAsset = {
    assetId: 'asset-svg',
    dataFormat: 'svg',
    data: encoder.encode(SVG_TEXT),
    encodeDataURI: () => 'data:image/svg+xml;base64,PHN2Zy8+'
};
const pngAsset = {
    assetId: 'asset-png',
    dataFormat: 'png',
    data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    encodeDataURI: () => 'data:image/png;base64,iVBORw0KGgo='
};
const wavAsset = {
    assetId: 'asset-wav',
    dataFormat: 'wav',
    data: new Uint8Array([82, 73, 70, 70]),
    encodeDataURI: () => 'data:audio/wav;base64,UklGRg=='
};

const makeVm = () => {
    const stage = {
        id: 'stage-1',
        isOriginal: true,
        isStage: true,
        blocks: {_blocks: {}},
        sprite: {
            name: 'Stage',
            costumes: [{name: '背景1', assetId: 'asset-png', dataFormat: 'png', asset: pngAsset}],
            sounds: []
        }
    };
    const sprite = {
        id: 'sprite-1',
        isOriginal: true,
        isStage: false,
        blocks: {_blocks: {}},
        sprite: {
            name: '角色1',
            costumes: [
                {name: '造型1', assetId: 'asset-svg', dataFormat: 'svg', asset: svgAsset},
                {name: '造型2', assetId: 'asset-png', dataFormat: 'png', asset: pngAsset}
            ],
            sounds: [{name: '声音1', assetId: 'asset-wav', dataFormat: 'wav', asset: wavAsset}]
        }
    };
    const targets = [stage, sprite];
    const storageMap = new Map([
        ['asset-svg', svgAsset],
        ['asset-png', pngAsset],
        ['asset-wav', wavAsset]
    ]);
    return {
        runtime: {
            targets,
            storage: {get: id => storageMap.get(id) || null},
            getTargetById: id => targets.find(target => target.id === id) || null,
            frameLoop: {framerate: 60, running: true},
            threads: []
        },
        // 真实工程 JSON 远长于 200 字符，这里补足长度以便验证 maxChars 截断
        toJSON: () => JSON.stringify({
            targets: [{name: 'Stage'}, {name: '角色1', variables: {v1: {name: '分数', value: 0}}}],
            meta: {padding: 'x'.repeat(400)}
        })
    };
};

const makeTree = () => ({
    id: '/',
    name: '测试作品',
    kind: 'folder',
    size: 0,
    payload: null,
    children: [
        {
            id: '/测试作品.js',
            name: '测试作品.js',
            kind: 'file',
            ext: 'js',
            size: 120,
            thumbnail: null,
            children: null,
            payload: {type: 'project', fileName: '测试作品.js'}
        },
        {
            id: '/stage',
            name: '背景板',
            kind: 'folder',
            pathName: 'stage',
            children: [
                {
                    id: '/stage/backdrops',
                    name: '背景',
                    kind: 'folder',
                    pathName: 'backdrops',
                    children: [
                        {
                            id: '/stage/backdrops/0',
                            name: '背景1.png',
                            kind: 'file',
                            ext: 'png',
                            size: 8,
                            children: null,
                            payload: {
                                type: 'asset', assetId: 'asset-png', fileName: '背景1.png',
                                dataFormat: 'png', targetId: 'stage-1', assetIndex: 0,
                                assetType: 'costume', targetIsStage: true
                            }
                        }
                    ],
                    payload: {type: 'folder', targetId: 'stage-1'}
                },
                {
                    id: '/stage/sounds',
                    name: '声音',
                    kind: 'folder',
                    pathName: 'sounds',
                    children: [],
                    payload: {type: 'folder', targetId: 'stage-1'}
                }
            ],
            payload: {type: 'stage', targetId: 'stage-1'}
        },
        {
            id: '/0',
            name: '角色1.sprite3',
            kind: 'folder',
            children: [
                {
                    id: '/0/costumes',
                    name: '造型',
                    kind: 'folder',
                    pathName: 'costumes',
                    children: [
                        {
                            id: '/0/costumes/0',
                            name: '造型1.svg',
                            kind: 'file',
                            ext: 'svg',
                            size: SVG_TEXT.length,
                            children: null,
                            payload: {
                                type: 'asset', assetId: 'asset-svg', fileName: '造型1.svg',
                                dataFormat: 'svg', targetId: 'sprite-1', assetIndex: 0,
                                assetType: 'costume', targetIsStage: false
                            }
                        },
                        {
                            id: '/0/costumes/1',
                            name: '造型2.png',
                            kind: 'file',
                            ext: 'png',
                            size: 8,
                            children: null,
                            payload: {
                                type: 'asset', assetId: 'asset-png', fileName: '造型2.png',
                                dataFormat: 'png', targetId: 'sprite-1', assetIndex: 1,
                                assetType: 'costume', targetIsStage: false
                            }
                        }
                    ],
                    payload: {type: 'folder', targetId: 'sprite-1'}
                },
                {
                    id: '/0/sounds',
                    name: '声音',
                    kind: 'folder',
                    pathName: 'sounds',
                    children: [
                        {
                            id: '/0/sounds/0',
                            name: '声音1.wav',
                            kind: 'file',
                            ext: 'wav',
                            size: 4,
                            children: null,
                            payload: {
                                type: 'asset', assetId: 'asset-wav', fileName: '声音1.wav',
                                dataFormat: 'wav', targetId: 'sprite-1', assetIndex: 0,
                                assetType: 'sound', targetIsStage: false
                            }
                        }
                    ],
                    payload: {type: 'folder', targetId: 'sprite-1'}
                }
            ],
            payload: {type: 'sprite3', targetId: 'sprite-1', fileName: '角色1.sprite3'}
        }
    ]
});

const setup = (options = {}) => {
    const vm = makeVm();
    const host = createEditorHost({
        vm,
        getProjectTitle: () => '测试作品',
        getWorkspaceTree: () => makeTree(),
        ...options
    });
    const kernel = createKernel({host});
    return {vm, host, kernel};
};

test('file.listTree：根目录列出项目/舞台/角色，depth 展开子项，未知路径报 E_PATH_NOT_FOUND', async () => {
    const {kernel} = setup();
    const root = await kernel.invoke('file.listTree', {});
    assert.equal(root.ok, true);
    assert.equal(root.data.path, '/');
    assert.equal(root.data.name, '测试作品');
    assert.equal(root.data.childCount, 3);
    assert.deepEqual(root.data.items.map(item => item.name), ['测试作品.js', '背景板', '角色1.sprite3']);
    assert.equal(root.data.items[0].payloadType, 'project');
    assert.equal(root.data.items[1].childCount, 2);
    assert.equal(root.data.items[1].children, undefined);

    const expanded = await kernel.invoke('file.listTree', {path: '/0', depth: 1});
    assert.equal(expanded.ok, true);
    assert.equal(expanded.data.kind, 'folder');
    assert.deepEqual(expanded.data.items.map(item => item.name), ['造型', '声音']);
    assert.equal(expanded.data.items[0].children.length, 2);
    assert.equal(expanded.data.items[0].children[0].name, '造型1.svg');

    const missing = await kernel.invoke('file.listTree', {path: '/不存在'});
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, ERROR_CODES.PATH_NOT_FOUND);
});

test('file.stat：返回节点元信息（载荷类型、assetId、dataFormat、大小）', async () => {
    const {kernel} = setup();
    const costume = await kernel.invoke('file.stat', {path: '/0/costumes/0'});
    assert.equal(costume.ok, true);
    assert.equal(costume.data.kind, 'file');
    assert.equal(costume.data.ext, 'svg');
    assert.equal(costume.data.payloadType, 'asset');
    assert.equal(costume.data.assetId, 'asset-svg');
    assert.equal(costume.data.dataFormat, 'svg');
    assert.equal(costume.data.targetId, 'sprite-1');
    assert.equal(costume.data.assetType, 'costume');
    assert.equal(costume.data.size, SVG_TEXT.length);

    const sprite = await kernel.invoke('file.stat', {path: '/0'});
    assert.equal(sprite.ok, true);
    assert.equal(sprite.data.kind, 'folder');
    assert.equal(sprite.data.payloadType, 'sprite3');
    assert.equal(sprite.data.childCount, 2);

    const missing = await kernel.invoke('file.stat', {path: '/nope'});
    assert.equal(missing.error.code, ERROR_CODES.PATH_NOT_FOUND);
});

test('file.read：工程 JSON 返回文本并按 maxChars 截断；文件夹报 E_NOT_A_FILE', async () => {
    const {kernel} = setup();
    const project = await kernel.invoke('file.read', {path: '/测试作品.js'});
    assert.equal(project.ok, true);
    assert.equal(project.data.encoding, 'text');
    assert.equal(project.data.dataFormat, 'json');
    assert.ok(project.data.content.includes('角色1'));
    assert.equal(project.data.truncated, false);

    const truncated = await kernel.invoke('file.read', {path: '/测试作品.js', maxChars: 200});
    assert.equal(truncated.ok, true);
    assert.equal(truncated.data.truncated, true);
    assert.equal(truncated.data.content.length, 200);
    assert.ok(truncated.data.note.includes('截断'));

    const folder = await kernel.invoke('file.read', {path: '/0/costumes'});
    assert.equal(folder.ok, false);
    assert.equal(folder.error.code, ERROR_CODES.NOT_A_FILE);

    const missing = await kernel.invoke('file.read', {path: '/0/costumes/99'});
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, ERROR_CODES.PATH_NOT_FOUND);
});

test('file.read：文本资源（svg）直接解码；二进制默认元信息，includeData 才给 data URI', async () => {
    const {kernel} = setup();
    const svg = await kernel.invoke('file.read', {path: '/0/costumes/0'});
    assert.equal(svg.ok, true);
    assert.equal(svg.data.encoding, 'text');
    assert.equal(svg.data.content, SVG_TEXT);

    const svgData = await kernel.invoke('file.read', {path: '/0/costumes/0', includeData: true});
    assert.equal(svgData.data.encoding, 'dataUri');
    assert.equal(svgData.data.content, 'data:image/svg+xml;base64,PHN2Zy8+');

    const png = await kernel.invoke('file.read', {path: '/0/costumes/1'});
    assert.equal(png.ok, true);
    assert.equal(png.data.encoding, 'metadata');
    assert.equal(png.data.content, undefined);
    assert.equal(png.data.dataFormat, 'png');
    assert.ok(png.data.note.includes('includeData'));

    const pngData = await kernel.invoke('file.read', {path: '/0/costumes/1', includeData: true});
    assert.equal(pngData.data.encoding, 'dataUri');
    assert.equal(pngData.data.content, 'data:image/png;base64,iVBORw0KGgo=');

    const wav = await kernel.invoke('file.read', {path: '/0/sounds/0', includeData: true});
    assert.equal(wav.data.encoding, 'dataUri');
    assert.ok(wav.data.content.startsWith('data:audio/wav'));
});

test('file.read：资源未载入时返回 encoding=none 而不是抛错', async () => {
    const {vm, kernel} = setup();
    vm.runtime.storage.get = () => null;
    const sprite = vm.runtime.targets[1];
    sprite.sprite.costumes[1].asset = null;
    const result = await kernel.invoke('file.read', {path: '/0/costumes/1', includeData: true});
    assert.equal(result.ok, true);
    assert.equal(result.data.encoding, 'none');
});

test('file.search：按名称子串匹配、kind 过滤与 limit', async () => {
    const {kernel} = setup();
    const all = await kernel.invoke('file.search', {query: '造型'});
    assert.equal(all.ok, true);
    assert.ok(all.data.total >= 3);
    assert.ok(all.data.matched.every(item => item.name.includes('造型')));
    assert.ok(all.data.matched.some(item => item.id === '/0/costumes/0'));

    const filesOnly = await kernel.invoke('file.search', {query: '造型', kind: 'file'});
    assert.ok(filesOnly.data.matched.every(item => item.kind === 'file'));

    const foldersOnly = await kernel.invoke('file.search', {query: '造型', kind: 'folder'});
    assert.deepEqual(foldersOnly.data.matched.map(item => item.name), ['造型']);

    const limited = await kernel.invoke('file.search', {query: '造型', limit: 1});
    assert.equal(limited.data.matched.length, 1);
    assert.ok(limited.data.total > 1);

    const none = await kernel.invoke('file.search', {query: '不存在的名字'});
    assert.equal(none.ok, true);
    assert.equal(none.data.total, 0);
});

test('file.reveal：无窗口桥返回 no_bridge；有 onReveal 时回调并返回结果', async () => {
    const {kernel} = setup();
    const noBridge = await kernel.invoke('file.reveal', {path: '/0/costumes/0'});
    assert.equal(noBridge.ok, true);
    assert.equal(noBridge.data.found, true);
    assert.equal(noBridge.data.revealed, false);
    assert.equal(noBridge.data.reason, 'no_bridge');
    assert.equal(noBridge.data.node.name, '造型1.svg');

    const missing = await kernel.invoke('file.reveal', {path: '/ghost'});
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, ERROR_CODES.PATH_NOT_FOUND);

    const revealed = [];
    const bridged = setup({
        onReveal: async node => {
            revealed.push(node.id);
            return {opened: true};
        }
    });
    const result = await bridged.kernel.invoke('file.reveal', {path: '/0/costumes'});
    assert.equal(result.ok, true);
    assert.equal(result.data.revealed, true);
    assert.equal(result.data.opened, true);
    assert.deepEqual(revealed, ['/0/costumes']);

    const declined = setup({onReveal: () => false});
    const refused = await declined.kernel.invoke('file.reveal', {path: '/'});
    assert.equal(refused.data.revealed, false);
    assert.equal(refused.data.reason, 'declined');
});

test('工作区能力：宿主没有 workspace 新方法时返回 E_HOST_UNAVAILABLE', async () => {
    const kernel = createKernel({
        host: {
            project: {getOverview: () => ({available: false}), getRevision: () => 0},
            runtime: {getFps: () => 0},
            workspace: {getTree: () => ({id: 'sky-workspace', name: '工作区', children: []})}
        }
    });
    const result = await kernel.invoke('file.listTree', {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, ERROR_CODES.HOST_UNAVAILABLE);
});