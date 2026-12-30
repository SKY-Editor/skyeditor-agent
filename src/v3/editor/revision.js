/**
 * 项目修订号（revision）
 *
 * 规则（对应规划 7.5 / 10.4）：
 *   - 每次成功的写能力提交后 revision + 1。
 *   - 写操作必须携带开始时读取的 baseRev；提交前与当前 revision 比较。
 *   - 不一致返回 E_CONFLICT，不覆盖，由调用方重新读取后再写。
 *   - 读能力不改变 revision。
 */

import {AgentError, ERROR_CODES} from '../shared/errors.js';

export class RevisionTracker {
    /**
     * @param {number} [initial] 初始修订号
     */
    constructor(initial = 0) {
        this.revision = Number.isInteger(initial) && initial >= 0 ? initial : 0;
    }

    /** @returns {number} */
    get() {
        return this.revision;
    }

    /**
     * 提交一次写入
     * @param {string} [reason] 便于审计的原因（能力 id）
     * @returns {number} 新修订号
     */
    bump(reason = '') {
        this.revision += 1;
        this.lastReason = reason;
        return this.revision;
    }

    /**
     * 校验 baseRev 是否是当前版本
     * @param {number|undefined} baseRev
     * @param {string} [capability]
     */
    assertCurrent(baseRev, capability = '') {
        if (baseRev === undefined || baseRev === null) {
            throw new AgentError(
                ERROR_CODES.CONFLICT,
                '写操作缺少 baseRev，请先读取当前修订号',
                {capability, currentRevision: this.revision}
            );
        }
        if (!Number.isInteger(baseRev) || baseRev !== this.revision) {
            throw new AgentError(
                ERROR_CODES.CONFLICT,
                '项目已被其它操作修改，请重新读取后再写入',
                {capability, baseRev, currentRevision: this.revision}
            );
        }
    }
}

export const createRevisionTracker = initial => new RevisionTracker(initial);
