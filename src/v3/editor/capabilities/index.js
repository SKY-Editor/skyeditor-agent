/**
 * 能力集合
 *
 * R0：3 个只读能力，跑通“模型 → 工具 → 能力 → 结果 → UI”最小闭环。
 * R3：4 个积木源码能力，提供读取与带 baseRev 的写回、撤销。
 * R4：file.* 工作区能力（文件树 / 元信息 / 读取 / 搜索 / 定位）+ ui.render。
 * R34：utility.* 基础工具（时间 / 地区 / 天气 / 计数器 / 单位换算 / 货币换算 / 算术）。
 */

import {
    PROJECT_CAPABILITIES,
    PROJECT_ACTION_CAPABILITIES,
    projectGetOverview,
    projectListTargets,
    projectGetTarget,
    projectGetVariables,
    projectGetStage,
    projectGetExtensions,
    projectCreate,
    projectOpen,
    projectRevealFile
} from './project.js';
import {EDITOR_CAPABILITIES} from './editor.js';
import {runtimeGetFps} from './runtime.js';
import {
    fileGetWorkspace,
    fileListTree,
    fileStat,
    fileRead,
    fileSearch,
    fileReveal
} from './file.js';
import {SOURCE_CAPABILITIES} from './source.js';
import {createUICapabilities} from './ui.js';
import {UTILITY_CAPABILITIES, createUtilityCapabilities} from './utility.js';

export {
    PROJECT_CAPABILITIES,
    PROJECT_ACTION_CAPABILITIES,
    projectGetOverview,
    projectListTargets,
    projectGetTarget,
    projectGetVariables,
    projectGetStage,
    projectGetExtensions,
    projectCreate,
    projectOpen,
    projectRevealFile,
    EDITOR_CAPABILITIES,
    runtimeGetFps,
    fileGetWorkspace,
    fileListTree,
    fileStat,
    fileRead,
    fileSearch,
    fileReveal,
    SOURCE_CAPABILITIES,
    createUICapabilities,
    UTILITY_CAPABILITIES,
    createUtilityCapabilities
};

export const READ_ONLY_CAPABILITIES = Object.freeze([
    ...PROJECT_CAPABILITIES,
    runtimeGetFps,
    fileGetWorkspace
]);

export const WORKSPACE_CAPABILITIES = Object.freeze([
    fileListTree,
    fileStat,
    fileRead,
    fileSearch,
    fileReveal
]);

/**
 * 把只读能力 + 源码能力 + 工作区能力 + 生成式 UI 能力注册到 Registry
 * @param {import('../registry.js').CapabilityRegistry} registry
 * @returns {import('../registry.js').CapabilityRegistry}
 */
export const registerReadOnlyCapabilities = registry => {
    registry.registerAll(READ_ONLY_CAPABILITIES);
    // R18：project.create / project.open / project.revealFile
    registry.registerAll(PROJECT_ACTION_CAPABILITIES);
    registry.registerAll(EDITOR_CAPABILITIES);
    registry.registerAll(SOURCE_CAPABILITIES);
    registry.registerAll(WORKSPACE_CAPABILITIES);
    registry.registerAll(createUICapabilities({registry}));
    registry.registerAll(UTILITY_CAPABILITIES);
    return registry;
};

export const registerAllCapabilities = registerReadOnlyCapabilities;