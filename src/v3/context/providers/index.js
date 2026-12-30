/**
 * Context Provider 集合
 */
export {createSystemProvider} from './systemProvider.js';
export {createProjectProvider} from './projectProvider.js';
export {createHistoryProvider} from './historyProvider.js';
export {createSummaryProvider} from './summaryProvider.js';
export {createSelectionProvider} from './selectionProvider.js';

import {createSystemProvider} from './systemProvider.js';
import {createProjectProvider} from './projectProvider.js';
import {createHistoryProvider} from './historyProvider.js';
import {createSummaryProvider} from './summaryProvider.js';
import {createSelectionProvider} from './selectionProvider.js';

/**
 * R1 默认 Provider 组合
 * @param {{kernel: object, workspaceDepth?: number, maxMessages?: number}} options
 */
export const createDefaultContextProviders = ({kernel, workspaceDepth = 1, maxMessages = 24} = {}) => [
    createSystemProvider({kernel}),
    createSummaryProvider(),
    createProjectProvider({kernel, workspaceDepth}),
    createSelectionProvider(),
    createHistoryProvider({maxMessages})
];
