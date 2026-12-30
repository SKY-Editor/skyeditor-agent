/**
 * EditorHost —— 把 scratch-vm 适配成 v3 HostAdapter
 *
 * 只读、无副作用：
 *   - project.getOverview：从 vm.runtime.targets 统计舞台 / 角色 / 积木 / 素材
 *   - runtime.getFps：监听 runtime 的 AFTER_EXECUTE，统计最近 1 秒真实步数
 *   - workspace.getTree：优先用宿主传入的 buildProjectFileTree，否则返回空根
 *   - workspace.getRawTree / findNode / listTree / stat / readFile / search / reveal（R4 工作区）
 *
 * 不直接依赖 scratch-gui：项目名、工作区树构建函数都由挂载壳注入，
 * 这样同一份 host 也能在测试或 Electron 其他窗口里复用。
 */

import {assertHost} from './hostContract.js';
import {collectScriptIds} from '../source/sourceTree.js';

const UNTITLED = '未命名项目';
const WORKSPACE_ROOT_FALLBACK = Object.freeze({
    id: 'sky-workspace',
    name: '工作区',
    kind: 'folder',
    children: [],
    size: 0,
    payload: null
});

// 文本类资源格式：可直接解码成字符串给模型/预览用
const TEXT_ASSET_FORMATS = new Set([
    'svg', 'txt', 'json', 'js', 'md', 'xml', 'csv', 'gltf', 'obj', 'mtl', 'html', 'css'
]);
const DEFAULT_READ_MAX_CHARS = 20000;
const MAX_READ_MAX_CHARS = 60000;
const SEARCH_LIMIT_DEFAULT = 50;
const SEARCH_LIMIT_MAX = 200;

const normalizeProjectName = value => {
    const raw = String(value || '').trim();
    if (!raw) return UNTITLED;
    return raw.replace(/\.sb3$/i, '');
};

const countBlocks = target => {
    const blocks = target && target.blocks;
    if (!blocks) return 0;
    if (blocks._blocks && typeof blocks._blocks === 'object') {
        return Object.keys(blocks._blocks).length;
    }
    if (typeof blocks.getBlocks === 'function') {
        const list = blocks.getBlocks();
        return Array.isArray(list) ? list.length : 0;
    }
    return 0;
};

const countAssets = target => {
    const sprite = (target && target.sprite) || {};
    const costumes = Array.isArray(sprite.costumes) ? sprite.costumes.length : 0;
    const sounds = Array.isArray(sprite.sounds) ? sprite.sounds.length : 0;
    return costumes + sounds;
};

const pruneNode = (node, depth, maxDepth) => {    if (!node) return null;
    const copy = {
        id: node.id,
        name: node.name,
        kind: node.kind || 'file'
    };
    if (typeof node.size === 'number') copy.size = node.size;
    if (Array.isArray(node.children)) {
        if (depth >= maxDepth) {
            copy.childCount = node.children.length;
            copy.truncated = node.children.length > 0;
            copy.children = [];
        } else {
            copy.children = node.children
                .map(child => pruneNode(child, depth + 1, maxDepth))
                .filter(Boolean);
        }
    } else {
        copy.children = [];
    }
    return copy;
};

/**
 * 帧率采样：统计最近 1 秒 runtime 真正执行的步数。
 * 与调试器性能页同一口径（AFTER_EXECUTE），不是浏览器刷新率。
 */
const createFpsSampler = vm => {
    const runtime = vm && vm.runtime;
    const frameTimes = [];
    const now = () => (
        typeof performance !== 'undefined' && performance.now
            ? performance.now()
            : Date.now()
    );
    const trim = time => {
        while (frameTimes.length > 0 && frameTimes[0] <= time - 1000) {
            frameTimes.shift();
        }
    };
    const onAfterExecute = () => {
        const time = now();
        frameTimes.push(time);
        trim(time);
    };
    let attached = false;
    if (runtime && typeof runtime.on === 'function') {
        runtime.on('AFTER_EXECUTE', onAfterExecute);
        attached = true;
    }
    return {
        get() {
            if (!runtime) return {fps: 0, running: false, available: false};
            const time = now();
            trim(time);
            const max = (runtime.frameLoop && runtime.frameLoop.framerate) || 60;
            return {
                fps: Math.min(frameTimes.length, max),
                // frameLoop.running 只表示渲染循环已启动（编辑器常驻），
                // 项目是否在运行要看是否存在活动脚本线程。
                running: Boolean(runtime.threads && runtime.threads.length > 0),
                available: true
            };
        },
        dispose() {
            if (attached && runtime && typeof runtime.removeListener === 'function') {
                runtime.removeListener('AFTER_EXECUTE', onAfterExecute);
            }
        }
    };
};

/**
 * 把多种二进制形态统一成 Uint8Array（解码文本 / 计算长度用）
 * @param {any} data
 * @returns {Uint8Array|null}
 */
const toBytes = data => {
    if (!data) return null;
    if (data instanceof Uint8Array) return data;
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return new Uint8Array(data);
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    if (typeof data === 'string') {
        if (data.indexOf('data:') === 0) {
            const comma = data.indexOf(',');
            if (comma !== -1 && /;base64/i.test(data.slice(0, comma))) {
                try {
                    const binary = atob(data.slice(comma + 1));
                    const bytes = new Uint8Array(binary.length);
                    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
                    return bytes;
                } catch (error) {
                    return null;
                }
            }
        }
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(data);
    }
    return null;
};

const decodeUtf8 = data => {
    const bytes = toBytes(data);
    if (!bytes) return null;
    try {
        if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
        return String.fromCharCode.apply(null, bytes);
    } catch (error) {
        return null;
    }
};

const summarizeNode = (node, depth) => {
    const summary = {
        id: node.id,
        name: node.name,
        kind: node.kind || 'file'
    };
    if (typeof node.size === 'number') summary.size = node.size;
    if (node.ext) summary.ext = node.ext;
    if (node.payload && node.payload.type) summary.payloadType = node.payload.type;
    if (Array.isArray(node.children)) {
        summary.childCount = node.children.length;
        if (depth > 0) {
            summary.children = node.children
                .map(child => summarizeNode(child, depth - 1))
                .filter(Boolean);
        }
    }
    return summary;
};

/**
 * 创建编辑器 Host
 * @param {object} options
 * @param {object} options.vm scratch-vm 实例
 * @param {() => string} [options.getProjectTitle] 读取 Redux 中的项目标题
 * @param {() => object} [options.getWorkspaceTree] 构建完整工作区树（scratch-gui 侧）
 * @param {() => {fps: number, running?: boolean}} [options.getFps] 自定义 FPS 来源
 * @param {(node: object) => (boolean|object|Promise<boolean|object>)} [options.onReveal]
 *        工作区“在文件管理器中定位”桥接；返回 false 表示未执行
 * @returns {object} HostAdapter + dispose()
 */
export const createEditorHost = ({vm, getProjectTitle, getWorkspaceTree, getFps, onReveal, editor} = {}) => {
    const fpsSampler = createFpsSampler(vm);

    const getOriginals = () => {
        const runtime = vm && vm.runtime;
        return runtime && Array.isArray(runtime.targets)
            ? runtime.targets.filter(target => target && target.isOriginal)
            : [];
    };
    const findTarget = targetId => getOriginals().find(target => target.id === targetId) || null;
    const blocksOf = target => (target && target.blocks && target.blocks._blocks) || {};
    const clone = value => JSON.parse(JSON.stringify(value));
    // 撤销栈按目标保留最近一次，限制总条数，避免大项目占内存
    const undoStack = [];
    const UNDO_LIMIT = 10;

    const getRawTree = () => {
        if (typeof getWorkspaceTree === 'function') {
            try {
                const tree = getWorkspaceTree();
                if (tree && typeof tree === 'object') return tree;
            } catch (error) {
                // 工作区树构建失败时回退空根，不把异常抛给模型
            }
        }
        return {...WORKSPACE_ROOT_FALLBACK, children: []};
    };

    const findNodeByPath = path => {
        const tree = getRawTree();
        if (!tree) return null;
        const raw = path === undefined || path === null ? '/' : String(path).trim();
        if (raw === '' || raw === '/' || raw === 'sky-workspace' || raw === tree.id) return tree;
        const wanted = raw.startsWith('/') ? raw : `/${raw}`;
        const stack = [tree];
        while (stack.length > 0) {
            const node = stack.pop();
            if (!node) continue;
            if (node.id === wanted || node.id === raw) return node;
            if (Array.isArray(node.children)) {
                for (const child of node.children) stack.push(child);
            }
        }
        return null;
    };

    const findTargetById = targetId => {
        const runtime = vm && vm.runtime;
        if (!runtime || !targetId) return null;
        if (typeof runtime.getTargetById === 'function') {
            try {
                const found = runtime.getTargetById(targetId);
                if (found) return found;
            } catch (error) {
                // 回退到 targets 过滤
            }
        }
        return getOriginals().find(target => target.id === targetId) || null;
    };

    const getAssetResource = payload => {
        const target = findTargetById(payload.targetId);
        if (!target) return null;
        const index = payload.assetIndex;
        if (!Number.isInteger(index) || index < 0) return null;
        if (payload.assetType === 'costume') {
            const list = target.sprite && Array.isArray(target.sprite.costumes) ? target.sprite.costumes : [];
            return list[index] || null;
        }
        if (payload.assetType === 'sound') {
            const list = target.sprite && Array.isArray(target.sprite.sounds) ? target.sprite.sounds : [];
            return list[index] || null;
        }
        if (payload.assetType === 'texture') {
            const list = Array.isArray(target.textures) ? target.textures : [];
            return list[index] || null;
        }
        return null;
    };

    const resolveResourceAsset = (resource, payload) => {
        if (!resource) return null;
        if (resource.asset) return resource.asset;
        const runtime = vm && vm.runtime;
        const assetId = (payload && payload.assetId) || resource.assetId;
        if (assetId && runtime && runtime.storage && typeof runtime.storage.get === 'function') {
            try {
                return runtime.storage.get(assetId) || null;
            } catch (error) {
                return null;
            }
        }
        return null;
    };

    const readWorkspaceFile = async ({path, includeData = false, maxChars} = {}) => {
        const node = findNodeByPath(path);
        if (!node) return {found: false};
        const summary = summarizeNode(node, 0);
        if (node.kind === 'folder' || Array.isArray(node.children)) {
            return {found: true, folder: true, node: summary};
        }
        const limit = Math.min(
            MAX_READ_MAX_CHARS,
            Math.max(200, Number.isFinite(maxChars) ? Math.floor(maxChars) : DEFAULT_READ_MAX_CHARS)
        );
        const payload = node.payload || null;
        const base = {
            found: true,
            folder: false,
            node: summary,
            ...(typeof node.size === 'number' ? {size: node.size} : {}),
            ...(payload && payload.type ? {payloadType: payload.type} : {})
        };
        const baseFormat = payload && payload.dataFormat ? payload.dataFormat : node.ext;
        if (baseFormat) base.dataFormat = baseFormat;

        if (!payload) {
            return {...base, encoding: 'none', note: '该节点没有可读取的载荷'};
        }

        if (payload.type === 'project') {
            let json = null;
            try {
                if (vm && typeof vm.toJSON === 'function') json = vm.toJSON();
            } catch (error) {
                json = null;
            }
            if (typeof json !== 'string') {
                return {...base, encoding: 'none', note: '当前项目无法序列化'};
            }
            const truncated = json.length > limit;
            return {
                ...base,
                encoding: 'text',
                dataFormat: 'json',
                content: truncated ? json.slice(0, limit) : json,
                truncated,
                ...(truncated ? {note: `工程 JSON 共 ${json.length} 字符，已截断到 ${limit}`} : {})
            };
        }

        if (payload.type === 'model') {
            const target = findTargetById(payload.targetId);
            const models = target && Array.isArray(target.models) ? target.models : [];
            const model = models[payload.modelIndex];
            const isDataUri = !!(model && typeof model.data === 'string' && model.data.indexOf('data:') === 0);
            if (isDataUri && includeData) {
                return {...base, encoding: 'dataUri', content: model.data, dataFormat: node.ext || 'gltf'};
            }
            return {
                ...base,
                encoding: isDataUri ? 'metadata' : 'none',
                ...(isDataUri
                    ? {note: '模型是内嵌 data URI；需要内容时传 includeData=true'}
                    : {note: '模型数据未载入'})
            };
        }

        if (payload.type === 'asset') {
            const resource = getAssetResource(payload);
            if (!resource) return {...base, encoding: 'none', note: '资源未找到（角色或资源索引已变化）'};
            const dataFormat = String(resource.dataFormat || payload.dataFormat || node.ext || '').toLowerCase();
            const inlineData = typeof resource.data === 'string' && resource.data.indexOf('data:') === 0;
            if (includeData) {
                let dataUri = null;
                if (inlineData) {
                    dataUri = resource.data;
                } else {
                    const asset = resolveResourceAsset(resource, payload);
                    if (asset && typeof asset.encodeDataURI === 'function') {
                        try {
                            const encoded = asset.encodeDataURI();
                            dataUri = encoded && typeof encoded.then === 'function' ? await encoded : encoded;
                        } catch (error) {
                            dataUri = null;
                        }
                    }
                }
                if (typeof dataUri === 'string') {
                    return {...base, encoding: 'dataUri', content: dataUri, dataFormat};
                }
                return {...base, encoding: 'none', note: '资源尚未载入存储，无法编码为 data URI'};
            }
            const asset = resolveResourceAsset(resource, payload);
            if (TEXT_ASSET_FORMATS.has(dataFormat)) {
                const text = inlineData ? decodeUtf8(resource.data) : decodeUtf8(asset && asset.data);
                if (typeof text === 'string') {
                    const truncated = text.length > limit;
                    return {
                        ...base,
                        encoding: 'text',
                        dataFormat,
                        content: truncated ? text.slice(0, limit) : text,
                        truncated,
                        ...(truncated ? {note: `文本共 ${text.length} 字符，已截断到 ${limit}`} : {})
                    };
                }
            }
            return {
                ...base,
                encoding: 'metadata',
                dataFormat,
                note: '二进制素材只返回元信息；需要内容时传 includeData=true 取 data URI'
            };
        }

        return {...base, encoding: 'none', note: `暂不支持读取该类型节点（${payload.type}）`};
    };

    const searchWorkspace = ({query, kind, limit} = {}) => {
        const rawQuery = String(query || '').trim();
        const q = rawQuery.toLowerCase();
        const max = Math.min(
            SEARCH_LIMIT_MAX,
            Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : SEARCH_LIMIT_DEFAULT)
        );
        if (!q) return {query: rawQuery, matched: [], total: 0};
        const matched = [];
        let total = 0;
        const tree = getRawTree();
        const stack = tree ? [tree] : [];
        while (stack.length > 0) {
            const node = stack.pop();
            if (!node) continue;
            const name = String(node.name || '').toLowerCase();
            const kindOk = !kind || (node.kind || 'file') === kind;
            if (kindOk && name.includes(q)) {
                total += 1;
                if (matched.length < max) matched.push(summarizeNode(node, 0));
            }
            if (Array.isArray(node.children)) {
                for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i]);
            }
        }
        return {query: rawQuery, matched, total};
    };

    const revealWorkspaceNode = async ({path} = {}) => {
        const node = findNodeByPath(path);
        if (!node) return {found: false};
        const summary = summarizeNode(node, 0);
        if (typeof onReveal !== 'function') {
            return {found: true, revealed: false, reason: 'no_bridge', node: summary};
        }
        try {
            const result = await onReveal(node);
            if (result === false) {
                return {found: true, revealed: false, reason: 'declined', node: summary};
            }
            return {
                found: true,
                revealed: true,
                node: summary,
                ...(result && typeof result === 'object' ? result : {})
            };
        } catch (error) {
            return {
                found: true,
                revealed: false,
                reason: 'error',
                message: error && error.message ? error.message : String(error),
                node: summary
            };
        }
    };

    const cloneValue = value => {
        if (value === undefined || value === null) return value;
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (error) {
            return String(value);
        }
    };

    const readCostumes = target => {
        const list = target && target.sprite && Array.isArray(target.sprite.costumes)
            ? target.sprite.costumes
            : [];
        return list.map((costume, index) => ({
            index,
            name: (costume && costume.name) || `造型${index + 1}`,
            ...(costume && costume.assetId ? {assetId: costume.assetId} : {}),
            ...(costume && costume.dataFormat ? {dataFormat: costume.dataFormat} : {}),
            ...(costume && typeof costume.bitmapResolution === 'number'
                ? {bitmapResolution: costume.bitmapResolution}
                : {}),
            ...(costume && typeof costume.rotationCenterX === 'number'
                ? {rotationCenterX: costume.rotationCenterX}
                : {}),
            ...(costume && typeof costume.rotationCenterY === 'number'
                ? {rotationCenterY: costume.rotationCenterY}
                : {})
        }));
    };

    const readSounds = target => {
        const list = target && target.sprite && Array.isArray(target.sprite.sounds)
            ? target.sprite.sounds
            : [];
        return list.map((sound, index) => ({
            index,
            name: (sound && sound.name) || `声音${index + 1}`,
            ...(sound && sound.assetId ? {assetId: sound.assetId} : {}),
            ...(sound && sound.dataFormat ? {dataFormat: sound.dataFormat} : {}),
            ...(sound && typeof sound.rate === 'number' ? {rate: sound.rate} : {}),
            ...(sound && typeof sound.sampleCount === 'number' ? {sampleCount: sound.sampleCount} : {})
        }));
    };

    const countScripts = target => Object.values(blocksOf(target))
        .filter(block => block && block.topLevel).length;

    const summarizeTarget = target => {
        const blocks = blocksOf(target);
        const sprite = (target && target.sprite) || {};
        const variables = (target && target.variables) || {};
        const values = Object.values(variables);
        return {
            id: target.id,
            name: target.getName ? target.getName() : (target.id || ''),
            isStage: Boolean(target.isStage),
            visible: target.visible !== false,
            x: typeof target.x === 'number' ? Math.round(target.x * 100) / 100 : null,
            y: typeof target.y === 'number' ? Math.round(target.y * 100) / 100 : null,
            size: typeof target.size === 'number' ? target.size : null,
            direction: typeof target.direction === 'number' ? target.direction : null,
            layerOrder: typeof target.layerOrder === 'number' ? target.layerOrder : null,
            currentCostume: typeof target.currentCostume === 'number' ? target.currentCostume : 0,
            blockCount: Object.keys(blocks).length,
            scriptCount: countScripts(target),
            costumeCount: Array.isArray(sprite.costumes) ? sprite.costumes.length : 0,
            soundCount: Array.isArray(sprite.sounds) ? sprite.sounds.length : 0,
            variableCount: values.filter(item => item && item.type !== 'list' && item.type !== 'broadcast_msg').length,
            listCount: values.filter(item => item && item.type === 'list').length
        };
    };

    const readTargetDetail = target => {
        const stage = getOriginals().find(item => item.isStage) || null;
        const rows = [];
        const collect = (owner, scope) => {
            if (!owner || !owner.variables || typeof owner.variables !== 'object') return;
            Object.keys(owner.variables).forEach(id => {
                const variable = owner.variables[id];
                if (!variable || variable.type === 'broadcast_msg') return;
                rows.push({
                    id,
                    name: variable.name || id,
                    kind: variable.type === 'list' ? 'list' : 'variable',
                    scope,
                    value: cloneValue(variable.value)
                });
            });
        };
        if (target.isStage) {
            collect(stage || target, 'global');
        } else {
            collect(stage, 'global');
            collect(target, 'local');
        }
        const costumes = readCostumes(target);
        const currentIndex = typeof target.currentCostume === 'number' ? target.currentCostume : 0;
        return {
            ...summarizeTarget(target),
            currentBackdrop: target.isStage ? (costumes[currentIndex] || costumes[0] || null) : undefined,
            costumes,
            sounds: readSounds(target),
            variables: rows.filter(row => row.kind === 'variable'),
            lists: rows.filter(row => row.kind === 'list'),
            blocksHint: '积木脚本详情请调用 source.readTarget 读取真实 blocks'
        };
    };

    const host = {
        project: {
            getOverview: () => {
                const runtime = vm && vm.runtime;
                const targets = runtime && Array.isArray(runtime.targets) ? runtime.targets : [];
                const originals = targets.filter(target => target && target.isOriginal);
                const stage = originals.find(target => target.isStage) || null;
                const sprites = originals.filter(target => !target.isStage);
                const blockCount = originals.reduce((total, target) => total + countBlocks(target), 0);
                const assetCount = originals.reduce((total, target) => total + countAssets(target), 0);
                return {
                    available: Boolean(runtime),
                    name: normalizeProjectName(
                        typeof getProjectTitle === 'function' ? getProjectTitle() : ''
                    ),
                    targetCount: originals.length,
                    spriteCount: sprites.length,
                    stageCount: stage ? 1 : 0,
                    blockCount,
                    assetCount
                };
            },
            // ── 编辑器 API：项目信息读取（角色 / 变量 / 舞台 / 扩展） ───────
            listTargets: () => {
                const runtime = vm && vm.runtime;
                const targets = getOriginals();
                return {
                    available: Boolean(runtime),
                    editingTargetId: runtime && runtime.editingTarget ? runtime.editingTarget : null,
                    targets: targets.map(target => summarizeTarget(target))
                };
            },
            getTarget: ({targetId} = {}) => {
                const runtime = vm && vm.runtime;
                if (!runtime) return null;
                let target = targetId ? findTarget(targetId) : null;
                if (!target && runtime && runtime.editingTarget) {
                    target = findTarget(runtime.editingTarget) || null;
                }
                if (!target) {
                    const stage = getOriginals().find(item => item.isStage);
                    target = stage || getOriginals()[0] || null;
                }
                if (!target) return null;
                return readTargetDetail(target);
            },
            getVariables: ({targetId, includeGlobals = true} = {}) => {
                const runtime = vm && vm.runtime;
                if (!runtime) return {available: false, variables: [], lists: []};
                const stage = getOriginals().find(item => item.isStage) || null;
                const target = targetId ? findTarget(targetId) : null;
                const rows = [];
                const collect = (owner, scope) => {
                    if (!owner || !owner.variables || typeof owner.variables !== 'object') return;
                    Object.keys(owner.variables).forEach(id => {
                        const variable = owner.variables[id];
                        if (!variable || variable.type === 'broadcast_msg') return;
                        rows.push({
                            id,
                            name: variable.name || id,
                            kind: variable.type === 'list' ? 'list' : 'variable',
                            scope,
                            value: cloneValue(variable.value)
                        });
                    });
                };
                if (target && target.isStage) {
                    collect(stage, 'global');
                } else {
                    if (includeGlobals) collect(stage, 'global');
                    if (target) collect(target, 'local');
                }
                return {
                    available: true,
                    targetId: target ? target.id : null,
                    targetName: target ? (target.getName ? target.getName() : target.id) : null,
                    variables: rows.filter(row => row.kind === 'variable'),
                    lists: rows.filter(row => row.kind === 'list')
                };
            },
            getStage: () => {
                const runtime = vm && vm.runtime;
                if (!runtime) return {available: false};
                const originals = getOriginals();
                const stage = originals.find(item => item.isStage) || null;
                const costumes = stage ? readCostumes(stage) : [];
                const currentIndex = stage && typeof stage.currentCostume === 'number' ? stage.currentCostume : 0;
                return {
                    available: true,
                    width: Number(runtime.stageWidth) || 480,
                    height: Number(runtime.stageHeight) || 360,
                    targetCount: originals.length,
                    spriteCount: originals.filter(item => !item.isStage).length,
                    running: Boolean(runtime.threads && runtime.threads.length > 0),
                    tempo: stage && typeof stage.tempo === 'number' ? stage.tempo : null,
                    volume: stage && typeof stage.volume === 'number' ? stage.volume : null,
                    currentBackdrop: costumes[currentIndex] || costumes[0] || null,
                    backdropCount: costumes.length,
                    backdrops: costumes.map(item => item.name)
                };
            },
            getExtensions: () => {
                const runtime = vm && vm.runtime;
                const manager = vm && vm.extensionManager;
                if (!manager) return {available: false, extensions: []};
                let ids = [];
                try {
                    if (manager._loadedExtensions instanceof Map) {
                        ids = Array.from(manager._loadedExtensions.keys());
                    } else if (manager._loadedExtensions && typeof manager._loadedExtensions === 'object') {
                        ids = Object.keys(manager._loadedExtensions);
                    }
                } catch (error) {
                    ids = [];
                }
                return {
                    available: Boolean(runtime),
                    extensions: ids.map(id => ({id, loaded: true}))
                };
            },
            getRevision: () => 0
        },
        editor: editor || {
            listActions: () => ({actions: [], total: 0}),
            getAction: () => null,
            invoke: async id => ({ok: false, error: `当前宿主未接入编辑器 API，无法执行动作：${id}`}),
            openSettings: () => ({ok: false, error: '当前宿主未接入设置定位能力'}),
            createProject: async () => ({ok: false, error: '当前宿主未接入新建项目能力'}),
            activateProject: () => ({ok: false, error: '当前宿主未接入项目切换能力'}),
            revealProjectInFileManager: async () => ({ok: false, error: '当前宿主未接入文件管理器定位能力'})
        },
        runtime: {
            getFps: () => (
                typeof getFps === 'function' ? getFps() : fpsSampler.get()
            )
        },
        workspace: {
            getTree: ({depth} = {}) => {
                if (typeof getWorkspaceTree !== 'function') {
                    return {id: 'sky-workspace', name: '工作区', kind: 'folder', children: [], childCount: 0};
                }
                const tree = getWorkspaceTree();
                if (!tree) {
                    return {id: 'sky-workspace', name: '工作区', kind: 'folder', children: [], childCount: 0};
                }
                const maxDepth = Number.isInteger(depth) ? depth : 3;
                return pruneNode(tree, 0, maxDepth);
            },
            // ── R4：工作区浏览 / 读取 / 搜索 / 定位 ─────────────────────
            getRawTree,
            findNode: ({path} = {}) => findNodeByPath(path),
            listTree: ({path = '/', depth = 0} = {}) => {
                const node = findNodeByPath(path);
                if (!node) return null;
                const expand = Number.isInteger(depth) && depth > 0 ? Math.min(depth, 6) : 0;
                const children = Array.isArray(node.children) ? node.children : [];
                return {
                    path: node.id,
                    name: node.name,
                    kind: node.kind || 'folder',
                    childCount: children.length,
                    items: children
                        .map(child => summarizeNode(child, expand))
                        .filter(Boolean)
                };
            },
            stat: ({path} = {}) => {
                const node = findNodeByPath(path);
                if (!node) return null;
                const payload = node.payload || null;
                return {
                    ...summarizeNode(node, 0),
                    ...(node.ext ? {ext: node.ext} : {}),
                    ...(payload && payload.type ? {payloadType: payload.type} : {}),
                    ...(payload && payload.dataFormat ? {dataFormat: payload.dataFormat} : {}),
                    ...(payload && payload.assetId ? {assetId: payload.assetId} : {}),
                    ...(payload && payload.targetId ? {targetId: payload.targetId} : {}),
                    ...(payload && payload.fileName ? {fileName: payload.fileName} : {}),
                    ...(payload && payload.assetType ? {assetType: payload.assetType} : {})
                };
            },
            readFile: readWorkspaceFile,
            search: searchWorkspace,
            reveal: revealWorkspaceNode
        },
        source: {
            listTargets: () => getOriginals().map(target => {
                const blocks = blocksOf(target);
                return {
                    id: target.id,
                    name: target.getName ? target.getName() : (target.id || ''),
                    isStage: Boolean(target.isStage),
                    blockCount: Object.keys(blocks).length,
                    scriptCount: collectScriptIds(blocks).length
                };
            }),

            readTarget: ({targetId}) => {
                const target = findTarget(targetId);
                if (!target) return null;
                return {
                    targetId: target.id,
                    name: target.getName ? target.getName() : '',
                    isStage: Boolean(target.isStage),
                    blocks: clone(blocksOf(target))
                };
            },

            getSymbols: ({targetId}) => {
                const target = findTarget(targetId);
                const stage = getOriginals().find(item => item.isStage) || target;
                const variables = (target && target.variables) || {};
                const stageVariables = (stage && stage.variables) || {};
                const all = {...stageVariables, ...variables};
                const variableIds = [];
                const listIds = [];
                Object.keys(all).forEach(id => {
                    const variable = all[id];
                    if (!variable) return;
                    if (variable.type === 'list') listIds.push(id);
                    else variableIds.push(id);
                });
                // 广播存在舞台变量里，type 为 broadcast_msg
                Object.keys(stageVariables).forEach(id => {
                    const variable = stageVariables[id];
                    if (variable && variable.type === 'broadcast_msg') variableIds.push(id);
                });
                const variableIdSet = new Set(variableIds);
                return {
                    variableIds,
                    listIds,
                    broadcastIds: Array.from(variableIdSet)
                };
            },

            writeTarget: ({targetId, blocks}) => {
                const target = findTarget(targetId);
                if (!target || !target.blocks) return null;
                const container = target.blocks;
                const before = clone(blocksOf(target));
                undoStack.push({targetId, blocks: before});
                while (undoStack.length > UNDO_LIMIT) undoStack.shift();

                const nextBlocks = clone(blocks || {});
                Object.keys(container._blocks || {}).forEach(id => {
                    delete container._blocks[id];
                });
                Object.assign(container._blocks, nextBlocks);
                container._scripts = collectScriptIds(nextBlocks);
                if (typeof container.resetCache === 'function') container.resetCache();
                const runtime = vm && vm.runtime;
                if (runtime && typeof runtime.requestBlocksUpdate === 'function') {
                    runtime.requestBlocksUpdate();
                }
                if (runtime && typeof runtime.emitProjectChanged === 'function') {
                    runtime.emitProjectChanged();
                }
                return {
                    targetId,
                    blocks: clone(blocksOf(target))
                };
            },

            undoLast: ({targetId} = {}) => {
                let index = -1;
                if (targetId) {
                    for (let i = undoStack.length - 1; i >= 0; i -= 1) {
                        if (undoStack[i].targetId === targetId) {
                            index = i;
                            break;
                        }
                    }
                } else {
                    index = undoStack.length - 1;
                }
                if (index < 0) return null;
                const entry = undoStack.splice(index, 1)[0];
                const target = findTarget(entry.targetId);
                if (!target || !target.blocks) return null;
                const container = target.blocks;
                Object.keys(container._blocks || {}).forEach(id => {
                    delete container._blocks[id];
                });
                Object.assign(container._blocks, clone(entry.blocks));
                container._scripts = collectScriptIds(entry.blocks);
                if (typeof container.resetCache === 'function') container.resetCache();
                const runtime = vm && vm.runtime;
                if (runtime && typeof runtime.requestBlocksUpdate === 'function') {
                    runtime.requestBlocksUpdate();
                }
                if (runtime && typeof runtime.emitProjectChanged === 'function') {
                    runtime.emitProjectChanged();
                }
                return {targetId: entry.targetId, blocks: clone(blocksOf(target))};
            }
        },
        dispose: () => fpsSampler.dispose()
    };

    return assertHost(host);
};

export {pruneNode, countBlocks, countAssets};
