/**
 * 项目快照仓库（内存 LRU）
 *
 * 背景（M0-03）：
 *   旧实现 `EditorBridge.createSnapshot()` 直接把 `vm.saveProjectSb3()` 返回的 Blob
 *   交给工具层，工具层再 `JSON.stringify` —— Blob 没有可枚举属性，序列化结果是 "{}"，
 *   模型拿到的快照必然失效；同时 `restoreSnapshot(snapshot)` 要求模型回传整个项目 JSON，
 *   数 MB 的参数在协议层就不可行。
 *
 * 本仓库的职责：
 *   1) 快照本体只留在内存（Blob），绝不进入模型上下文；
 *   2) 对外只暴露 snapshotId + 元信息（大小/时间/项目统计）；
 *   3) LRU 上限（默认 10），超出淘汰最久未使用的；
 *   4) 提供 list / delete / clear，供 UI 与工具使用。
 *
 * 注意：页面刷新会丢失内存快照，这是有意的取舍（M0 先保证链路正确）；
 * 需要长期备份时走 exportSnapshot / downloadSnapshot 导出 .sb3。
 */

let seq = 0;

function nextId() {
  seq += 1;
  return `snap-${Date.now().toString(36)}-${seq.toString(36)}`;
}

export default class SnapshotStore {
  constructor({ max = 10 } = {}) {
    this.max = Math.max(1, Number(max) || 10);
    // Map 保持插入顺序：末尾是最近使用/创建，头部是最久未使用
    this._items = new Map();
  }

  get size() {
    return this._items.size;
  }

  /**
   * 创建快照。
   * @param {Blob|ArrayBuffer} blob 项目数据（vm.saveProjectSb3 的返回值）
   * @param {object} [meta] { label, source: 'manual'|'auto', stats }
   * @returns {object} 元信息（不含 blob）
   */
  create(blob, meta = {}) {
    if (!blob) throw new Error('SnapshotStore.create: 缺少项目数据');
    const bytes = typeof blob.size === 'number' ? blob.size : (blob.byteLength || 0);
    const item = {
      id: nextId(),
      blob,
      bytes,
      label: String(meta.label || '未命名快照').slice(0, 80),
      source: meta.source === 'auto' ? 'auto' : 'manual',
      createdAt: Date.now(),
      stats: meta.stats || null
    };
    this._items.set(item.id, item);
    this._evict();
    return this.toMeta(item);
  }

  has(id) {
    return this._items.has(String(id || ''));
  }

  /** 取快照 Blob；命中后移到末尾（LRU）。找不到返回 null。 */
  get(id) {
    const key = String(id || '');
    const item = this._items.get(key);
    if (!item) return null;
    this._items.delete(key);
    this._items.set(key, item);
    return item.blob;
  }

  list() {
    return [...this._items.values()].map(item => this.toMeta(item));
  }

  delete(id) {
    return this._items.delete(String(id || ''));
  }

  clear() {
    this._items.clear();
  }

  toMeta(item) {
    return {
      snapshotId: item.id,
      bytes: item.bytes,
      label: item.label,
      source: item.source,
      createdAt: item.createdAt,
      createdAtText: new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false }),
      stats: item.stats
    };
  }

  _evict() {
    while (this._items.size > this.max) {
      const oldestKey = this._items.keys().next().value;
      this._items.delete(oldestKey);
    }
  }
}
