# skyeditor-agent v3（R0–R5）

这是 Agent 重做的 v3 内核。旧版 React 窗口 + EditorBridge 仍是当前 UI 外壳；v3 提供新的能力契约、上下文管理、Token 记账与模型接入层，并通过 `src/v3/index.js` 对外导出。

## R0 已交付

| 模块 | 文件 | 内容 |
|---|---|---|
| 公共契约 | `src/v3/shared/types.js` | `CapabilityDescriptor`、`ContextItem`、`ChatRequest/ChatChunk`、`UIComponent` 四组类型与运行时校验 |
| 错误码 | `src/v3/shared/errors.js` | 能力/输入/冲突/确认，以及模型与 Token 错误码 |
| Schema | `src/v3/shared/schema.js` | 最小 JSON Schema 校验（type/required/enum/items/边界） |
| 事件总线 | `src/v3/core/eventBus.js` | `on/once/off/emit/recent`，监听器异常隔离 |
| 内核 | `src/v3/core/kernel.js` | 会话、轮次、能力调用、工具列表、`invoice` 能力调用记账 |
| 能力注册表 | `src/v3/editor/registry.js` | 注册/查找/工具 schema/输入输出校验/确认/修订号/审计 |
| 修订号 | `src/v3/editor/revision.js` | `baseRev` 校验，过期返回 `E_CONFLICT` |
| Host 契约 | `src/v3/host/hostContract.js` | `project.getOverview` / `runtime.getFps` / `workspace.getTree` |
| 只读能力 | `src/v3/editor/capabilities/` | `project.getOverview`、`runtime.getFps`、`file.getWorkspace` |
| 测试 | `tests/v3/contracts.test.mjs` | 17 项契约与调用测试 |

## R1 已交付

| 模块 | 文件 | 内容 |
|---|---|---|
| Token 估算 | `context/tokenEstimator.js` | CJK 1 字≈1 token、ASCII 4 字符≈1、其他 2 字符≈1，安全系数 1.08；支持 parts/工具调用/工具 schema/完整请求 |
| Token 预算 | `context/tokenBudget.js` | `inputBudget = contextWindow - maxOutput - reserved`；L0–L5 六层比例；超额按层裁剪，pinned 不丢 |
| 系统提示 | `context/systemPrompt.js` | 身份、5 条工作原则、工具清单、回答要求 |
| 压缩 | `context/compaction.js` | 锚点提取、结构化摘要、85% 触发、切分保留区 |
| 上下文管理 | `context/contextManager.js` | Provider 按优先级组装 → 去重 → 估算 → 预算裁剪 → ChatRequest；Provider 失败降级为警告 |
| Provider | `context/providers/` | `system`(L0)、`project`(L1)、`history`(L3)、`summary`(L2)、`selection`(L4) |
| 价格与成本 | `token/pricing.js` | 价格表、`calculateCost`（无价格标记 unpriced） |
| Token 记账 | `token/meter.js` | task/session/day 三级累计、单轮预算校验、估算偏差修正因子、`E_TOKEN_BUDGET_EXCEEDED` |
| 密钥存储 | `model/secretStore.js` | memory / sessionStorage 两种实现，按 `apiKeyRef` 取用 |
| 模型注册表 | `model/modelRegistry.js` | 6 类 Provider、模型归一化、安全脱敏、routing（default/planning/execution/summary/vision/fallback） |
| 配置持久化 | `model/modelStore.js` | 只持久化非敏感配置（Provider 元信息 + 路由），headers 与密钥不落 localStorage |
| 设置页 | `ui/v4/ModelSettingsPage.jsx` | Provider 增删改、模型行编辑、密钥写入 secretStore、连通性测试、模型发现、默认/fallback 路由 |
| SSE | `model/sse.js` | SSE 解析、NDJSON、字符串转流 |
| 适配器 | `model/providers/` | OpenAI 兼容、Ollama、Anthropic、Gemini |
| 对话客户端 | `model/chatClient.js` | 解析模型 → 预算检查 → 流式转发 → usage 记账；429/5xx/网络重试与 fallback |
| Agent 运行时 | `runtime/agentRuntime.js` | 会话消息写回、上下文构建、流式聚合、工具调用收集、轮次记账 |
| 工厂 | `runtime/createAgentStack.js` | 一行创建 registry/meter/contextManager/chatClient/runtime |
| 测试 | `tests/v3/{context,model}.test.mjs` | 7 项 + 12 项 |

## R2 已交付

| 模块 | 文件 | 内容 |
|---|---|---|
| 工具循环 | `runtime/agentRuntime.js` | `text → beginTurn → 上下文 → ChatRequest → 流 → 有 tool_calls 就执行真实能力 → role:'tool' 回填 → 继续请求`；`__` 工具名与能力 id 互转 |
| 防失控 | `runtime/agentRuntime.js` | 同一 (name,arguments) 一轮最多 2 次（`E_TOOL_REPEAT`，R17 改为仅连续调用计数）；单轮最多 8 步（`E_TOOL_LOOP_LIMIT`，R17 已提高到默认 64 步）；工具结果 8000 字符截断 |
| 对话页 | `ui/v4/V3ChatPage.jsx` | 流式文本、工具卡片（执行中/完成/失败 + 参数 + 结果摘要）、错误条、循环上限提示、底部 Token 用量、停止生成 |
| 测试 | `tests/v3/tool-loop.test.mjs` | 3 项：工具回填继续生成、重复调用被阻止、步数上限停止 |

## R3 已交付

| 模块 | 文件 | 内容 |
|---|---|---|
| 源码树 | `source/sourceTree.js` | 渲染可读脚本树；校验 blocks 映射（键/id 一致、引用存在、顶层无 parent、变量/列表/广播 id、环检测）；收集顶层脚本 id |
| source 能力 | `editor/capabilities/source.js` | `source.listTargets`（读）、`source.readTarget`（读 blocks + 文本 + symbols + revision）、`source.writeTarget`（写，带 baseRev）、`source.undo`（写） |
| Host 适配 | `host/editorHost.js` | 读取 clone blocks；写入前快照、清空 `_blocks` 后重建、`resetCache()`、`requestBlocksUpdate()`、`emitProjectChanged()`；撤销栈上限 10 |
| baseRev 注入 | `runtime/agentRuntime.js` | 运行时把本轮最近一次读到的 revision 作为写能力 `baseRev`，模型无需自己传；读写之间被外部改动会得到 `E_CONFLICT` |
| 提示词 | `context/systemPrompt.js` | 检测到 `source__*` 工具时追加「积木源码操作」规则段（先读后写、整体替换、文本只读、按校验错误逐条修） |
| 测试 | `tests/v3/source.test.mjs` | 9 项：列表/读取/缺 baseRev/过期 baseRev/写入成功/破损引用拒绝/撤销/工具循环自动注入 baseRev/外部改动冲突 |

**写接口取舍**：`source.writeTarget` 只接受 vm 原格式 blocks 映射，不做文本 DSL 反向解析。`text` 仅供模型理解与用户阅读，避免因缺少 shadow opcode 元信息把项目写坏。

## R4 已交付

| 模块 | 文件 | 内容 |
|---|---|---|
| UI 契约 | `ui/uiContract.js` | 12 类组件白名单（settings-panel / action-button / form / select / file-picker / asset-preview / git-panel / collab-panel / progress / table / chart / confirm）；props 按类型白名单过滤、未知字段丢弃；字符串/数量上限；action 绑定的能力必须已注册，`destructive/external` 自动 `confirm:true`；`normalizeUIComponent` 返回 `{valid, errors, component}` |
| UI 事件回传 | `ui/uiDispatcher.js` | `createUIDispatcher({kernel}).dispatch({component, componentId, actionId, values, baseRev, confirm})`：`inputFrom:'form'` 取表单值，否则 `input` 与 values 合并；有 capability 走 `kernel.invoke`（写能力带 baseRev + confirm）；只有 prompt 时返回 `{ok:true, kind:'prompt', prompt}`；缺组件/动作返回 `E_UI_COMPONENT_NOT_FOUND` / `E_UI_ACTION_NOT_FOUND` |
| ui.render 能力 | `editor/capabilities/ui.js` | `ui.render`（risk `read`）调用 `normalizeUIComponent`，非法返回 `E_UI_INVALID`（details.errors 最多 20 条），成功结果带 `ui` 字段并触发 `ui.rendered` 事件 |
| 工作区能力 | `editor/capabilities/file.js` | `file.listTree`（path/depth 0..6 懒加载）、`file.stat`、`file.read`（文本 / dataUri / metadata / folder → `E_NOT_A_FILE`）、`file.search`（query/kind/limit，返回 `{query, matched, total}`）、`file.reveal`（无宿主桥返回 `revealed:false, reason:'no_bridge'`） |
| Host 适配 | `host/editorHost.js` | `workspace.listTree / stat / readFile / search / reveal`：按项目文件树取节点、按 assetIndex 解析 costume/sound/texture/model 资源，svg/txt/json 等文本格式解码为文本，二进制默认只返回元信息，`includeData:true` 返回 data URI；节点路径不存在返回 `found:false`（能力层转 `E_PATH_NOT_FOUND`） |
| 运行时 | `runtime/agentRuntime.js`、`runtime/createAgentStack.js` | 工具结果带 `ui` 时额外 `yield {type:'ui', ui, toolCall, step}`；新增 `runtime.dispatchUIEvent(event)`；stack 暴露 `kernel / uiDispatcher / dispatchUIEvent` |
| 提示词 | `context/systemPrompt.js` | 新增「生成式 UI（ui.render）」与「Agent 工作区（file.*）」规则段，按可用工具自动插入；`formatTools` 只列工具名（完整描述在 tools schema 里），避免 8k 上下文模型被重复描述撑爆 |
| UI 渲染器 | `ui/v4/UiCard.jsx` | `UIComponentCard` 12 类组件渲染：表单/设置面板、选择、文件选择、素材预览（img/audio）、进度、表格、图表、确认、按钮组、git/collab 面板；动作按钮支持 `confirm` 内联二次确认与 `E_CONFIRM_REQUIRED` 确认条；结果行显示「已完成 / 已发送到对话」或错误码 |
| 工作区抽屉 | `ui/v4/RightPanel.jsx`（`WorkspaceView`） | 文件树（`file.listTree` 懒加载目录）、点击文件 `file.read` 预览（文本 `<pre>`、图片、音频、元信息）、「引用到对话 / 取消引用」、「定位」（R4 返回 `未定位：no_bridge`，等 R5 接 `onReveal` 桥） |
| 对话页 | `ui/v4/V3ChatPage.jsx` | 消费 `ui` 事件渲染卡片；`dispatchUIAction` 调 `runtime.dispatchUIEvent`（带当前 revision）；`prompt` 动作自动作为下一条用户消息发送；引用工作区文件后发送时在文本末尾追加「【引用工作区文件】」列表并带 `selection` |
| 新增错误码 | `shared/errors.js` | `E_PATH_NOT_FOUND`、`E_NOT_A_FILE`、`E_UI_INVALID`、`E_UI_COMPONENT_NOT_FOUND`、`E_UI_ACTION_NOT_FOUND` |
| 测试 | `tests/v3/ui.test.mjs`、`tests/v3/workspace.test.mjs`、`contracts.test.mjs`（13 能力） | 7 项 + 10 项 + 更新后的契约测试，`npm run test:v3` 共 64 项 |

**已真实验证（浏览器，新建 Scratch 项目 + 临时 mock OpenAI 兼容服务）**：工作区抽屉加载根树（`/新建作品.js`、`/stage 背景板 2`、`/0 角色1.sprite3 2`）→ 展开 `/0` 懒加载「造型/声音」→ 预览 `造型1.svg`（图片 + 元信息）→ 引用到对话（chip + 发送时写入文本引用块）→ 定位返回 `未定位：no_bridge` → 模型调用 `ui__render` 后在对话里渲染表单卡片 → 填写关键词点「开始搜索」触发 `dispatchUIEvent` → `file.search` 返回 `{matched:[{id:'/0/costumes/0', name:'造型1.svg'}], total:1}`、卡片显示「已完成」→ 点 prompt 动作「继续分析角色」→ 自动发送「请分析角色1的造型」并收到回复、卡片显示「已发送到对话」。mock 与临时 Provider 已清理，未写入 localStorage。

## R5 已交付

| 模块 | 文件 | 内容 |
|---|---|---|
| 会话持久化 | `storage/sessionStore.js` | `serializeSession`（消息 / 工具调用 / 用量快照，超长截断 20k / 16k，最多 30 个会话）、`dumpSessions` / `loadStoredSessions`；后端三选一：IndexedDB（`createIndexedDbBackend`，浏览器 / Electron 默认）、localStorage 降级、memory 测试 |
| 旧键迁移 | `storage/sessionStore.js` | `migrateLegacySessions`：把 `skyeditor-agent-sessions-v1` 迁到 v2 schema（只迁文本 + 工具摘要），写 `sky-agent-migration-v1` 标记，原键保留 30 天后由 `cleanupLegacySessions` 清理；坏 JSON 不阻塞启动、不写标记、不动旧键 |
| 会话恢复桥 | `storage/sessionStore.js` | `createSessionPersistence({kernel, store})`：`restore / latest / loadSession / save / scheduleSave`；`sessionToChatView` 把持久消息还原成对话页消息（user / assistant / tool 卡 / ui 卡，含参数与错误码） |
| 运行时接线 | `runtime/agentRuntime.js`、`runtime/createAgentStack.js`、`core/kernel.js` | `createAgentStack({sessionStore})` 生成 `stack.persistence`；`runtime.chat` 每轮成功 / 失败收尾 `await persistSession()`；`createSession` 初始化 `messages: []` |
| 多窗口通道 | `window/agentChannel.js` | transport：`BroadcastChannel`（浏览器降级）/ `skyAgentHost`（Electron，走 `session:broadcast`）/ 内存 hub（测试）；presence + 心跳、leader 选举（windowId 最小）、会话聊天锁（`acquireChatLock / releaseChatLock / isChatLockedByOther / getPeerBusySession`，离线或超时自动释放并广播 `chat-release`）、`announceRevision` 广播、`roundTrip()` 测延迟 |
| revision 广播 | `editor/registry.js` | 写能力 bump revision 后额外 `eventBus.emit('revision.changed', {capability, revision, ...})`；`sky-ai-window.jsx` 监听后通过通道广播到其它窗口 |
| Electron 桌面桥 | `desktop/src-preload/editor.js`、`desktop/src-main/agent-host.js`、`desktop/src-main/windows/editor.js`、`model/secretStore.js` | preload 暴露 `window.skyAgentHost`（`invoke / on / secrets / windows`）；主进程 `agent-host.js` 白名单处理 `host:info`、`window:list|open|focus|close`、`host:secret:get|set|delete`（`safeStorage` 加密落盘 `userData/sky-agent-secrets.json`）、`session:broadcast`（转发其它编辑器窗口 `sky-agent:event`）；`createSecretStore({kind:'skyAgentHost'})` → `SkyAgentHostSecretStore`（同步缓存 + `hydrate(refs)` 预加载） |
| 定位桥接 | `scratch-gui/src/components/gui/sky-ai-window.jsx`、`gui.jsx` | `SkyAiWindow` 接收 `onReveal` 并透传为 host 的 `onReveal(node)` → `handleSkySearchOpenFile(node.id)`；`file.reveal` 从 `no_bridge` 变为真实打开文件管理器并定位，返回 `已在文件管理器中定位` |
| 对话页接入 | `ui/v4/V3ChatPage.jsx`、`sky-ai-window.jsx` | 打开即恢复最近会话（消息 / 工具卡 / UI 卡 / 用量）；「新对话」按钮切换新会话；接入通道：订阅 `peers / chat-lock / chat-release / revision`，显示「多窗口 N」「正在另一窗口回复此会话…」「另一窗口已更新项目（revision N）」并禁用输入；发送前 `acquireChatLock` 被拒时提示 `E_WINDOW_BUSY`，`finally` 中释放锁 |
| 测试 | `tests/v3/session.test.mjs`（7）、`tests/v3/window.test.mjs`（6）、`package.json` | `npm run test:v3` 共 77 项（7 文件）；`npm test` 43 项 |

**已真实验证（浏览器，新建 Scratch 项目 + 临时 mock 模型）**：
- 主世界探测：`stack.kernel` 存在、`stack.persistence.store.backend.kind = 'indexedDB'`、`stack.channel` 已启动（`broadcast`，leader = 自己）。
- 定位：工作区展开 `/0/costumes/0` 造型1.svg → 点「定位」→ 提示「已在文件管理器中定位」，屏幕上出现第二个窗口「文件管理」。
- 多窗口（真实 BroadcastChannel 双通道）：探针通道加入 → peers 互见、leader 选最小 windowId → 探针 `acquireChatLock` → 本窗口 `isChatLockedByOther = true` → `roundTrip` 1ms → 探针 stop 后 peers=0、锁释放。
- 会话持久化：mock 对话（ui.render 表单卡 + tool 卡 + 文案）→ 页面被 dev-server 刷新后重新新建项目 → 打开 Agent → v3 对话 → 会话 573477 及全部消息 / UI 卡 / 用量（408 tokens · 2 次）完整恢复。
- UI 锁与 revision：探针窗口持锁并 `announceRevision(7)` → 对话页显示两条提示、「多窗口 2」、输入框禁用；释放并退出后提示收起、输入框恢复；点「新对话」清空消息并切到新会话 id。
- 清理：mock Provider、路由、测试会话（IndexedDB）均已移除，未写 localStorage。

**未完成 / 已知限制**：
- Electron 侧（`desktop/src-preload/editor.js`、`desktop/src-main/agent-host.js`、`editor.js` 的 attach）只做了 `node --check` 语法检查，未实际启动 Electron 验证（当前验证走浏览器 dev server）。
- 规划的「Git / 协作能力卡」本次未接（`git-panel / collab-panel` 渲染器在 R4 已有，真实 `git.* / collab.*` 能力待宿主提供桥接后补）；「可选 CLI 外壳」未做。
- revision 广播是跨窗口告知（提示「另一窗口已更新项目」），各浏览器标签页的 vm 状态彼此独立，真正的跨窗口编辑合并仍依赖 Electron 共享工程或后续 R6 设计。

## 使用

```js
import {createKernel, createAgentStack} from './src/v3/index.js';

const kernel = createKernel({host});
const stack = createAgentStack({kernel});

stack.secretStore.set('my-key', 'sk-...');
stack.registry.addProvider({
    id: 'openai',
    type: 'openai-compatible',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyRef: 'my-key',
    models: [{id: 'gpt-4o-mini', contextWindow: 128000, maxOutput: 4096}]
});
stack.registry.setRouting({default: 'openai/gpt-4o-mini'});

for await (const chunk of stack.runtime.chat({text: '这个项目有几个角色？'})) {
    if (chunk.type === 'text') process.stdout.write(chunk.delta);
    if (chunk.type === 'usage') console.log(chunk.usage);
    if (chunk.type === 'error') console.error(chunk.error.code);
}
```

未配置模型时，`runtime.chat` 首帧返回 `E_MODEL_NOT_CONFIGURED`，不会产生任何伪造文本。

`host` 由宿主注入，能力实现不直接读 `window.vm`：

```js
const host = {
    project: {getOverview: () => ({...})},
    runtime: {getFps: () => 60},
    workspace: {getTree: () => ({id: 'sky-workspace', name: '工作区', children: []})}
};
```

## 测试

```bash
npm run test:v3        # v3 契约 + 上下文 + 模型 + 工具循环 + source + ui + workspace + session + window，共 79 项
npm test               # 旧版 43 项，确认没有回归
```

## 边界

- 已交付 R0 只读、R1 上下文/Token/模型、R2 工具循环、R3 积木源码读写、R4 生成式 UI + Agent 工作区、R5 会话持久化 / 多窗口通道 / 定位桥接 / Electron 桌面桥。
- `file.reveal` 的宿主 `onReveal` 桥已在 R5 接入 `gui.jsx` 的 `handleSkySearchOpenFile`（打开文件管理器并定位）。
- Electron 桌面桥代码尚未在真实 Electron 里跑过（见 R5「未完成 / 已知限制」）。
- 模型配置页已接真实 registry / secretStore / ChatClient；密钥存 sessionStorage（刷新保留、关闭标签页失效），非敏感配置存 localStorage。
- 旧版 UI / EditorBridge 未改动，v3 通过 `kernel.stack` 挂载。

## R6（v4.1 UI）：v3 会话全面接管 Agent 对话（DeepSeek Harness 功能/布局对齐）

从 R6 起，Agent 窗口的「会话」不再使用旧版 `ChatSession` / localStorage v1 体系，唯一真源是
`window.__SKY_AGENT_V3__.stack` 的 kernel 会话 + `sessionStore`（IndexedDB → localStorage → memory 降级）。

### 新增 / 改动

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 会话控制器 | `ui/v4/useV3Sessions.js` | 会话列表（恢复 / 新建草稿 / 切换 / 重命名 / 置顶 / 删除 / 自动命名 / 最后会话记忆 `sky-agent-last-session-v3`）、发送流（文本 / reasoning / tool / ui / usage / error / notice）、生成式 UI 事件回传、多窗口聊天锁与 revision、模型切换（`registry.setRouting` + `saveModelConfig`）、`/` `@` 所需的工作区文件枚举（走 `host.workspace.getTree`） |
| 对话渲染 | `ui/v4/ChatThread.jsx` | 用户气泡 + 附件卡、助手 Markdown 流 + 「已思考」折叠（思考中默认展开，完成折叠并显示用时）+ 回答操作、工具调用卡（状态 / 耗时 / 可展开参数与结果 / 错误码）、生成式 UI 卡 |
| 根壳 | `ui/v4/AgentApp.jsx` | 移除 `ChatSession` / `sendChatCompletion` / `stageRouter` / v1 sessions 持久化；页面改为 `home / chat / picker / plugins / v3-settings`（「项目概览」页已移除：项目/运行状态/工作区是给 AI 读取的内部数据，不做人工面板）；启动按 `agent.startPage`（`last` 默认恢复最后 v3 会话，`picker` 进选择页，`home` 进欢迎页）；首页发送即新建 v3 会话；删除独立 `V3ChatPage` 入口 |
| 输入框 | `ui/v4/Composer.jsx` | 新增模型选择 chip（默认模型菜单 + 管理入口）、`/` 指令菜单（`/new` `/workspace` `/model` `/deep` `/search` `/settings`）、`@` 工作区文件提及（上下键选择，Enter/Tab 插入并加入引用） |
| 侧栏 | `ui/v4/Sidebar.jsx` | 会话来自 v3 `metas`（置顶在前、updatedAt 倒序；`messageCount` 判断空会话）；导航键 `v3-chat → chat`（当前会话） |
| 持久化增强 | `v3/storage/sessionStore.js` | `serializeMessage/normalizeStoredSession` 保留 assistant `reasoning`；session 支持 `pinned` 字段；`createSessionPersistence` 新增 `list()` 与 `remove(sessionId)`（内存 + 存储同时删除） |
| 推理落库 | `v3/runtime/agentRuntime.js` | 消费 provider 的 `reasoning` 分片，随 assistant 消息写入 `reasoning`（历史恢复后仍可显示「已思考」） |
| 样式 | `ui/v4/theme.css` | 追加 v4.1 节：`.sag-think-text` / 工具卡详情 `.sag-tool-*` / `.sag-chat-status` / Composer 弹出层与模型菜单（中性黑白灰、纯色、无渐变） |

### 行为约定

- **默认会话**：打开 Agent 窗口（`startPage=last`）自动打开上次打开的 v3 会话；没有最后记录时打开最近更新的会话（置顶优先）；旧版 v1 会话由宿主 `migrateLegacySessions` 迁移为 `legacy-*`，控制器在启动后 0.7s / 2s 各刷新一次列表以接住异步迁移结果。
- **新建会话**：侧栏「新会话」/ `/new` / 侧栏导航「对话」无活动会话时回到欢迎页（新草稿）；在欢迎页发送消息时才创建 kernel 会话，首条消息立即用文本兜底命名，并异步调用 `chatClient.stream`（`NAMING_SYSTEM_PROMPT`，48 tokens）自动命名后回写持久化。
- **停止生成**：`AbortController` 中止流；已生成的 reasoning / 正文会补写进会话并 `scheduleSave`，刷新后不丢；气泡标记「已停止生成」。
- **模型选择**：composer 模型 chip 读取 `registry.listModels()` / `resolve('default')`，切换即 `setRouting({default})` 并 `saveModelConfig`（只存非敏感配置，密钥仍在 secretStore）。
- **附件**：复用 `readAttachment` / `composeUserContent`（文本/代码内容拼入用户消息文本；不把 dataURL 塞进上下文），附件清单随用户气泡展示，点击在右侧附件面板查看。
- **深度思考 / 智能搜索**：保留 v4 的两个偏好开关（`flags` 持久化）；v3 runtime 目前不读取这两个标志，模型返回的 `reasoning` 始终以「已思考」展示，检索类工具待 v3 增加对应 capability。

### 测试 / 验收

- `npm run test:v3`：79 项（新增 pinned/reasoning 往返、`persistence.list/remove`、`runtime.chat` 推理流落库 2 项）。
- `npm test`：43 项不回归。
- 无头 Edge CDP 验收脚本 `E:\豆包下载\_agent_ui_audit\audit-v41.mjs`（日志 `audit-v41-log.txt`）：预置 3 条 v2 会话 + 模型配置 + mock 模型流，验证默认恢复最后会话、切换会话（Markdown 表格/代码块/思考折叠/工具卡展开）、模型菜单、`/` 指令、`@` 工作区文件、新会话欢迎页、mock 全链路发送（reasoning → tool → reasoning + Markdown，自动命名写入侧栏）、置顶/重命名/删除并确认落盘 IndexedDB。

## R7：编辑器 API 项目信息 + 对话内功能卡片（skycard）

让 Agent 通过编辑器提供的真实 API 读取项目信息，并在回答里用 Markdown 围栏代码块
（```` ```skycard ```` JSON）输出可交互功能卡片：点击按钮直接调用编辑器 API 修改设置/执行功能，
设置项自动附带「在设置中打开」按钮并跳转、滚动、高亮到设置窗口里的对应设置项。
不限制卡片数量、单卡项目数量与按钮数量。

### 新增 / 改动

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 编辑器动作注册表 | `scratch-gui/src/lib/sky-editor-api.js` | `createSkyEditorApi({vm, dispatch, getState})` 提供 `listActions / getAction / invoke / openSettings`；内置主题（主题色/深浅/界面主题/积木颜色/菜单栏/窗口标签栏）、布局 5 项、高级功能 2 项、界面语言、编辑器入口（文件管理器/终端/全局搜索）、项目运行/停止；`registerSkyEditorAction` 可继续追加任意动作；设置类动作通过 Redux + 原有 persist 函数生效并持久化 |
| Host 项目 API | `v3/host/editorHost.js`、`v3/host/hostContract.js` | `createEditorHost({..., editor})`：`host.project` 新增 `listTargets / getTarget / getVariables / getStage / getExtensions`（只读 vm.runtime.targets），`host.editor` 转发编辑器动作注册表；stub host 明确返回不可用 |
| 项目能力 | `v3/editor/capabilities/project.js` | `project.listTargets / getTarget / getVariables / getStage / getExtensions`，加原有 `project.getOverview` 共 6 项只读能力；无宿主接口返回 `E_HOST_UNAVAILABLE` |
| 编辑能力 | `v3/editor/capabilities/editor.js` | `editor.listActions`（读，支持 query/category 过滤）、`editor.invoke`（写，带 baseRev 防冲突；未知/失败分别 `E_EDITOR_ACTION_NOT_FOUND` / `E_EDITOR_ACTION_FAILED`）、`editor.openSettings`（读，派发 `sky-open-settings` 深链） |
| skycard 解析 | `v3/ui/skyCardSyntax.js` | 纯函数 `parseSkyCard / extractSkyCardSegments / stripSkyCards`：支持任意数量 ```skycard / ```sky-card 块、流式未闭合标记 `pendingCard`、非法 JSON 返回错误卡片不崩溃 |
| 功能卡片 UI | `ui/v4/SkyCard.jsx`、`ui/v4/theme.css` | 支持 button / options / select / toggle / input(text/number/color/slider)，未知类型回退 button；执行后显示成功/失败反馈与选中态；按动作目录 `settings.tab/anchor` 或 `openInSettings` 自动渲染「在设置中打开」 |
| 对话接线 | `ui/v4/ChatThread.jsx`、`useV3Sessions.js`、`AgentApp.jsx` | `invokeEditorAction / openEditorSettings / resolveEditorAction` 接入 kernel；回答按段渲染 Markdown + SkyCard；工具卡新增 project__/editor__ 中文标签 |
| 设置深链定位 | `scratch-gui/src/components/menu-bar/menu-bar.jsx`、`settings-window/settings-window.jsx` 及各 tab | `sky-open-settings` 打开设置并切 tab；`focusAnchor` 按 `[data-settings-anchor]` 滚动居中并临时高亮；主题/布局/高级功能/语言各设置分区均已加锚点 |
| 系统提示 | `v3/context/systemPrompt.js` | 新增「项目信息（编辑器 API）」与「功能卡片（skycard）」规则段，按可用工具自动插入；身份保持「由 SKY Studio 为 SKYEditor 开发的 Scratch Code Agent」 |

### 测试 / 验收

- `npm run test:v3`：86 项全部通过（新增 `tests/v3/editor.test.mjs` 5 项：真实 Host 项目信息、缺接口报错、editor.* 动作与 baseRev/错误码、skycard 多卡/40 按钮/非法/未闭合、系统提示词规则）。
- `npm test`：43 项不回归。
- `npm run build:sync`：产物已同步到 `scratch-gui/static/skyeditor-agent.js`。
- 无头 Edge CDP 验收脚本 `E:\豆包下载\_agent_ui_audit\audit-skycard.mjs`（日志 `audit-skycard-log.txt`）：mock 模型响应 `editor__listActions` 工具调用并输出 skycard；真实 vm 载入作品后 project.* 返回舞台/角色/变量/扩展；点击卡片「红色」→ 主题色变为 red 并写入 `tw:theme`，刷新后仍为 red；点击「在设置中打开」→ 设置窗口打开并高亮 `theme-accent`，设置页下拉显示当前主题色「红色」。

## R8：Agent 工作区项目 + 三种权限模式 + 后台运行

Agent 拥有独立于文件管理器的「Agent 工作区项目」，每个对话必须归属一个 Agent 项目；
Agent 项目可选绑定一个已打开的 Scratch 项目用于授权读写；对话按权限模式受内核门禁约束；
切换对话、切换项目或关闭 Agent 窗口时，正在进行的生成继续在后台执行，返回或重开后恢复结果。

### 新增 / 改动

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 权限规则 | `v3/shared/permissions.js` | 三种模式 `read-only`（仅查看）/ `workspace-write`（工作区内修改，默认）/ `full`（完全权限）；前两种要求绑定项目且为编辑器当前激活项目；受限模式只读域 `project/source/file/runtime`，`workspace-write` 仅允许 `source.writeTarget` / `source.undo` 写入，`editor`/`ui` 域仅在 `full` 放开；`full` 全部放行 |
| 内核门禁 | `v3/kernel.js`、`v3/runtime/agentRuntime.js` | 工具调用前按会话 `permissionMode` 与实时项目绑定/激活状态判定，拒绝时返回 `E_PERMISSION_DENIED`（带中文原因）；受限模式工具过滤只暴露允许能力 |
| 会话持久化 | `v3/storage/sessionStore.js` | session 新增 `workspaceProjectId` / `permissionMode` 字段并往返保存 |
| Agent 项目存储 | `ui/v4/agentProjects.js` | localStorage `sky-agent-workspace-projects-v1`：`{activeProjectId, projects:[{id,name,scratchProject:{id,title}|null}]}`；首次使用不自动创建项目，旧版未绑定的「默认项目」读取时清理；`createAgentProject / updateAgentProject / deleteAgentProject / setActiveAgentProject / getScratchBindingStatus`（bound / inactive / closed / unbound）；任何项目（包括最后一个）都可删除，项目内会话保留并解除归属（无项目禁止开启/继续对话，见 R19） |
| 后台运行注册表 | `ui/v4/sessionRunRegistry.js` | 模块级 `startSessionRun / updateSessionRun / finishSessionRun / getSessionRun / hasSessionRun / listRunningSessionIds / subscribeSessionRuns`；生成循环不绑定 React 生命周期，结束先移除再广播 |
| 会话层 | `ui/v4/useV3Sessions.js` | 打开/新建/删除会话不再中止运行；切到运行中会话从注册表恢复实时消息并 `busy=true`；发送校验「必须归属 Agent 项目」与「受限模式绑定已激活」；流式更新写入注册表；停止只中止当前会话；权限 resolver 实时读取持久化配置与编辑器打开项目快照，窗口关闭期间门禁仍生效；返回 `workspaceState / draftProjectId / openProjectsState / permissionMode / runningIds` 及项目/权限动作 |
| 窗口持久运行时 | `scratch-gui/src/components/gui/sky-ai-window.jsx` | 模块级 `persistentAgent` 与 `agentLive` 保存 kernel / host / editorApi / 通道；关窗只卸载 UI，不 dispose kernel、不停止流；重开直接复用同一 kernel 并 `mount` |
| 项目对话框 | `ui/v4/WorkspaceProjectDialog.jsx` | 新建 / 编辑 Agent 项目：名称 + 绑定当前已打开 Scratch 项目（可不绑定；非激活绑定保存后请求切换；原绑定关闭时保留「当前未打开」）；删除二次确认 |
| 输入框 | `ui/v4/Composer.jsx` | 顶部 Agent 项目 chip + 下拉（列表/编辑/新建）；绑定状态提示；底部权限 chip + 三模式菜单（仅查看 / 工作区内修改 / 完全权限，含描述与对勾）；受限未就绪时警告与快捷操作（去绑定 / 重新绑定 / 切换项目 / 新建） |
| 侧栏 | `ui/v4/Sidebar.jsx` | 工作区区域改为 Agent 项目列表（新建/编辑/绑定副标题/active 高亮）；会话按自身归属的项目分组，未归属会话单列（见 R19）；运行中会话呼吸点 + 项目后台运行标记；切换项目不静默移动旧会话，回到该项目新建对话页 |
| 根壳 / 首页 | `ui/v4/AgentApp.jsx`、`ui/v4/Screens.jsx` | 接入项目/权限/后台状态；新建 Agent 项目时若正在看旧会话则回到新项目新建页；首页与对话页错误条；首页展示当前工作区与绑定提示 |
| 编辑器桥 | `scratch-gui/src/lib/sky-editor-api.js`、`sky-open-projects.js` | 暴露打开项目快照 `getOpenProjects / activateProject`，供绑定状态与门禁判断 |

### 权限模式

| 模式 | 绑定 Scratch 项目 | 能力 |
| --- | --- | --- |
| 仅查看 | 必需且已激活 | 只读 `project / source / file / runtime` 域 |
| 工作区内修改（默认） | 必需且已激活 | 只读域 + `source.writeTarget / source.undo` 写入 |
| 完全权限 | 不要求 | 所有工具与 `editor.* / ui.*` 编辑器动作 |

### 测试 / 验收

- `npm run test:v3`：92 项全部通过（新增 `permissions.test.mjs`、`agentProjects.test.mjs`）。
- `npm run build:sync`：产物已同步到 `scratch-gui/static/skyeditor-agent.js`。
- 无头 Edge CDP 验收脚本 `E:\豆包下载\_agent_ui_audit\audit-r8.mjs`（日志 `audit-r8-log.txt`）：默认项目自动创建与旧会话迁移；受限未绑定发送被拦截 `E_PERMISSION_DENIED` 且输入保留；权限三模式菜单与切完全权限；新建/编辑 Agent 项目与按项目过滤会话；慢请求运行中切换项目（侧栏运行点 / 项目后台标记）；后台完成后切回项目打开会话显示结果；关闭窗口后 kernel 存活并完成后台回答，重新打开窗口恢复显示。

## R17：Agent 持续工作状态与长工作流修复

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 运行时事件 | `v3/runtime/agentRuntime.js` | 每个模型步骤开始先发 `step-start`，reasoning 分片也带 `step`；默认单轮工具上限 `DEFAULT_MAX_STEPS = 64`；连续相同工具调用才计入重复保护（穿插其它工具或读写交替后重新计数）；到达上限的最后一步仍执行已请求的工具并保留 tool 结果，历史不留悬空 `tool_calls`；中止信号在步骤/工具边界及时退出 |
| 中止传递 | `v3/model/chatClient.js`、`v3/model/providers/*` | 修复 `ERROR_CODES.ABORTED` 未定义导致的取消误判；`AbortSignal` 透传到各 Provider 的 fetch；取消返回 `E_CANCELLED`，不重试、不切换 fallback；用户主动停止不显示为错误 |
| 工作阶段状态 | `ui/v4/sessionRunRegistry.js`、`ui/v4/useV3Sessions.js`、`ui/v4/agentActivity.js` | run 增加实时 `activity`（thinking / reasoning / generating / tool / after-tool），流式阶段切换去重后写入注册表，切换会话仍能看到当前阶段 |
| 持续工作指示 | `ui/v4/ChatThread.jsx`、`ui/v4/Composer.jsx`、`ui/v4/primitives.jsx`、`ui/v4/theme.css` | 消息流底部持续显示旋转图标 + 当前阶段 + 步数 + 已用时，直到整轮结束才淡出；输入框停止按钮左侧显示「Agent 正在工作 · 当前阶段」胶囊，停止按钮带中性外圈脉冲；工具卡执行中保持旋转；行内加载态改为旋转环；思考折叠/首步占位持续旋转 |
| 测试 | `tests/v3/tool-loop.test.mjs`、`tests/v3/model.test.mjs` | 新增 4 项：默认 64 步长工作流（13 步）、交替工具不误判重复、上限最后一步工具落库无悬空调用、AbortSignal 透传与 E_CANCELLED 不重试/不切 fallback（共 113 项） |

## R18：Agent 新建项目 + 直接/间接按钮卡片 + 询问卡片

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 编辑器新建桥 | `scratch-gui/src/lib/sky-open-projects.js`、`src/containers/project-tabs.jsx` | `subscribeCreateOpenProject / requestCreateOpenProject({name,type})`，15 秒超时兜底；`createProjectWithConfig` 按 `2d / 3d / sky3d` 创建并支持自定义项目名（trim + 最长 120），广播的打开项目快照补充 `spaceKind` |
| 编辑器 API | `scratch-gui/src/lib/sky-editor-api.js`、`src/components/gui/gui.jsx` | 新增 `createProject`、`revealProjectInFileManager`（非激活先切标签，再派发 `sky-agent-open-panel` `{panel:'files',nodeId:'/项目名.js'}`）；新增真实动作 `editor.openSettings`，带 `presentation.mode='direct'` / `appearance='menubar-settings'`，并把 `presentation` 透传到动作快照 |
| 项目能力 | `v3/editor/capabilities/project.js`、`capabilities/index.js` | 新增 `project.create`（`name/type`，兼容宿主 `{ok,value}` 与扁平结果，成功自动返回 `project-card`，含「打开项目」「在文件管理器中打开」动作）、`project.open`、`project.revealFile` |
| 询问契约/服务 | `v3/ui/askContract.js`、`v3/ui/askBroker.js` | `normalizeAskInput`（1–12 题、标题 ≤2000、选项 ≤24、每项默认单选、多选、每题固定其他输入、非法输入报错）与 `buildAskResult`（回答逐题回传 questionId/question/type/selected/other/display/answered；取消或中止返回 `{answered:false,cancelled:true,answers:[]}`）；`waitForAsk / resolvePendingAsk` 按 sessionId + toolCallId 挂起与唤醒，AbortSignal 自动唤醒 |
| 询问能力 | `v3/editor/capabilities/ui.js`、`v3/shared/permissions.js`、`v3/core/kernel.js`、`v3/runtime/agentRuntime.js` | `ui.ask` 首次调用挂起等待用户回答，`AgentRuntime.resolveAsk` 委托 broker 唤醒；权限门禁对 `ui.ask` 恒允许；kernel 透传 `toolCallId` 与 `signal` |
| 卡片协议 | `v3/shared/types.js`、`v3/ui/uiContract.js` | 新增 `project-card` 与 `direct-button` 类型及字段白名单；直接按钮只允许 `actionId/description`，由前端补全真实按钮外观与功能 |
| 项目/直接按钮渲染 | `ui/v4/DirectActionButton.jsx`、`UiCard.jsx`、`SkyCard.jsx`、`theme.css` | 直接按钮复刻编辑器菜单栏真实「设置」按钮（30px 高、6px 圆角、齿轮 SVG、跟随 `--menu-bar-background/foreground`、纯色无渐变）；`ui.render` 的 `direct-button` 与 skycard 的 `direct-button / action='editor.openSettings' / presentation.mode='direct'` 统一走直接呈现；项目卡片显示类型标记、项目名、类型说明和两个动作按钮 |
| 询问卡片 UI | `ui/v4/AskCard.jsx`、`ChatThread.jsx`、`useV3Sessions.js`、`sessionStore.js` | 待答态多问题列表、单选互斥 / 多选叠加、每题底部固定「其他」输入框；提交后显示「用户回答：」与每题实际选择/自定义内容，取消显示「用户未回答」；`answerAsk` 调 `runtime.resolveAsk`；工具视图与持久化保留 `args` 与 `rawResult`，刷新后仍能还原卡片状态 |
| 系统提示 | `v3/context/systemPrompt.js` | 新增项目新建规则（必须原样使用用户指定的项目名与类型、成功后不要重复 `ui.render`）、直接/间接按钮呈现规则、询问卡片规则（何时询问、深度思考衔接、≤10 建议、禁止自造「其他」、取消时不编造回答） |

### 测试 / 验收

- `npm run test:v3`：119 项全部通过（新增 6 项：direct-button/project-card 白名单、askContract 规范化与结果、ui.ask 挂起/提交/取消/中止、project.create/open/revealFile 与项目卡片、权限门禁、系统提示规则）。
- `npm run build:sync`：产物已同步到 `scratch-gui/static/skyeditor-agent.js`（约 2.38 MB，hash 校验一致）。
- 无头 Edge CDP 验收脚本 `E:\豆包下载\_agent_ui_audit\audit-r18.mjs`（日志 `audit-r18.log`，全部 PASS）：新建 2D / 3D / SKY 3D 混合项目（自定义名称「我的2D作品」「立体世界」「星辰大海」）并校验新标签类型与项目卡片；卡片「打开项目」切回对应项目、「在文件管理器中打开」打开文件管理器并定位高亮 `/星辰大海.js`；`ui.render` direct-button 与 skycard direct-button 呈现真实设置按钮切片（30px / 6px / 纯色无渐变），点击打开编辑器真实设置窗口；询问卡片多问题（问题A 单选、问题B 多选）、单选与其他互斥、多选叠加、其他输入、提交后回传 AI 并继续输出；取消显示「用户未回答」并回传 `cancelled:true` 后 AI 继续完成。

## R19：默认无项目 + 无项目门禁 + 未归属会话单列

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 侧栏分组 | `ui/v4/Sidebar.jsx`、`ui/v4/theme.css` | 移除 `projects.length === 0` 时渲染的 `.sag-ws-line` 伪「SKYEditor 项目」行；会话只按自身有效的 `workspaceProjectId` 归组，不再回退到当前/首个项目；无归属（空或指向已删除项目）的会话统一进入独立轻量分区「未归属会话」（无编辑按钮、不伪装成项目文件夹）；无项目且无会话时显示「还没有项目」+「新建项目」；搜索同时匹配「未归属会话」；扁平视图保留 |
| 会话层 | `ui/v4/useV3Sessions.js` | `refreshMetas` 只保留真实有效归属；`migrateSessionsToProjects` 只清理失效归属，不再把无归属旧会话迁到当前项目；`openSession` 只清理失效归属，不自动补项目；`forkSession / forkSessionFromMessage` 保留源会话的有效归属（无效/空则保持无归属）；`resolveWorkspaceForSession` 与权限策略 resolver 仅认会话自身项目，不 fallback 当前/首个项目；`send` 新增硬门禁：无有效项目时设置 `E_WORKSPACE_PROJECT_REQUIRED` 并返回 false（任何权限模式，含完全权限），新会话用当前明确选中的项目，已有会话只认自身归属项目 |
| 根壳 / 输入框 | `ui/v4/AgentApp.jsx`、`ui/v4/Composer.jsx`、`ui/v4/Screens.jsx` | 当前项目只取当前会话自身归属（有 activeId 时）或新建草稿明确选中的项目，不再回退 `projects[0]`；无项目时输入框提示「还没有可用的 Agent 项目，请先创建一个项目后再开始对话。」或「当前会话未归属项目，请先在输入框上方选择或新建一个项目后再继续对话。」+「新建项目」按钮（`sag-project-required-hint` / `sag-project-create-cta`）；首页与对话页错误条对 `E_WORKSPACE_PROJECT_REQUIRED` 提供「新建项目」按钮；项目创建/选择后自动清除该错误 |

### 测试 / 验收

- `npm run test:v3`：119 项全部通过；`npm test`：43 项全部通过。
- `npm run build:sync`：产物已同步到 `scratch-gui/static/skyeditor-agent.js`。
- 无头 Edge CDP 验收脚本 `E:\豆包下载\_agent_ui_audit\audit-r19.mjs`（日志 `audit-r19.log`，全部 PASS）：全新环境无项目/无伪项目行/无「SKYEditor 项目」标题；完全权限下无项目发送被 `E_WORKSPACE_PROJECT_REQUIRED` 拦截（不发请求、保留输入、错误条/提示条均有新建入口）；新建项目A后可发送且会话归入项目A；删除最后一个项目后原会话进入「未归属会话」且无假项目行，继续发送被拦截；新建项目B后旧会话仍留在未归属区、项目B内无旧会话；打开未归属会话仍保持无项目状态，显式通过项目胶囊选择项目B后才移入项目B并可继续发送；刷新后项目与会话归属保持。

## R20：设置持久化修复（默认启动页）+ 恢复会话提示新样式

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 启动状态 | `ui/v4/AgentApp.jsx` | 移除模块级 `BOOT_STATE` 单例缓存；每次挂载（含关闭 Agent 窗口再打开）都从 localStorage 重新读取最新 `loadAgentState()`，不再用首次加载的旧值覆盖用户已保存的设置（默认启动页「修改后不保存」的根因）；`agent / typo` 改用 ref + 同步 `saveAgent / saveTypo`，点击即落盘，不依赖渲染后 effect；函数式更新基于 ref，避免同帧连续修改互相覆盖；`resetTypo` 同样即时保存 |
| 设置弹窗 | `ui/v4/SettingsDialog.jsx` | `set` 改为函数式 `onChange(prev => ({ ...(prev || {}), ...patch }))`，基于最新配置合并字段，避免旧闭包覆盖其它字段 |
| 恢复提示 | `ui/v4/Screens.jsx`、`ui/v4/theme.css`、`ui/v4/AgentApp.jsx` | 移除旧顶部 `.sag-tip*` 样式与 DOM；`RestoreTip` 改用底部深色浮层 toast 新样式（`sag-toast is-info`：深色 `#2c2c2e` 圆角 12px、蓝色信息圆图标、`#f4f4f5` 文字、`#6ea8ff` 操作「此处」、右侧中性关闭按钮），与全局 toast 共用 `.sag-toast-stack` 底部居中栈（`bottom: 26px; z-index: 240`），两者同时出现时上下堆叠不重叠；保留 `sag-restore-tip / sag-restore-tip-link / sag-restore-tip-close` 测试标识与 9 秒自动消失、点击「此处」打开设置并定位 `startPage` 的行为 |

### 测试 / 验收

- `npm run test:v3`：119 项全部通过；`npm test`：43 项全部通过。
- `npm run build:sync`：产物已同步到 `scratch-gui/static/skyeditor-agent.js`（2497424 B，sha256 前缀 `4c51c313f5cdb008…`）。
- 无头 Edge CDP 验收脚本 `E:\豆包下载\_agent_ui_audit\audit-r20.mjs`（日志 `audit-r20.log`，全部 PASS）：创建项目并生成会话后关闭/重开窗口，恢复提示为底部深色 toast 新样式（计算样式背景/圆角/文字/图标/链接色与位置均校验，旧 `.sag-tip` 为 0）；点击「此处」打开设置并聚焦默认启动页，提示关闭；切换「打开首页」后 localStorage 立即为 `startPage=home`；阅读排版滑杆与恢复默认也即时落盘；再次关闭/重开 Agent 窗口后仍为 `startPage=home`，直接进入首页、不再被旧缓存覆盖，设置页仍高亮「打开首页」；改回 `startPage=last` 即时保存，重开恢复会话并出现提示，点击关闭按钮可隐藏。

## R21：功能卡片改为真实控件嵌入 + 前端注册表驱动 + 在 XXX 中打开

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 真实控件桥（GUI） | `scratch-gui/src/components/gui/sky-agent-control-bus.js`、`sky-agent-control-bridge.jsx`、`sky-agent-control-bridge.css` | 新增 15 个直接控件注册表与模块级 slot 总线（`window.__SKY_EDITOR_CONTROLS__`）；`SkyAgentControlBridge` 挂在编辑器 Redux/Intl 上下文内，用 `createPortal` 把设置窗口真实控件渲染到 Agent 卡片宿主，React 17 下用 `useState/useEffect` 订阅 slot；CSS Modules 环境用 `:global(...)` + 属性选择器覆盖窗口壳样式，控件为真实切片而非仿制 |
| 共享主题色控件 | `scratch-gui/src/Theme/sky-editor/components/settings-window/theme-accent-control.jsx`、`merged-theme-tab.jsx`、`settings-widgets.js` | 抽出设置页与卡片桥共用的真实主题色下拉控件；设置内修改主题色会写入 `tw:theme` 并广播同步，卡片内修改与设置窗口双向实时同步；内嵌副本不输出 `data-settings-anchor`，避免设置窗口锚点串位 |
| 定位高亮 | `scratch-gui/src/components/menu-bar/settings-menu.jsx`、`menu-bar.jsx` | 真实顶栏设置按钮标记 `data-sky-agent-control="editor.openSettings"`（内嵌副本关闭 marker）；菜单栏监听 `sky-locate-control`，滚动到真实控件并以 `#4083fb` 短暂高亮 |
| 编辑器 API | `scratch-gui/src/lib/sky-editor-api.js` | 为直接控件动作自动补全 `presentation={mode:'direct', controlId, location}` 元数据（设置控件指向对应 tab/anchor，`editor.openSettings` 指向菜单栏） |
| 卡片协议（Agent） | `src/v3/ui/skyCardSyntax.js`、`src/v3/shared/types.js`、`src/v3/ui/uiContract.js` | 新协议只接受 `{cardId, features}`（兼容 `card/featureIds/feature` 别名，去重上限 40；忽略 AI 传入的 title/description/style/items 等样式字段）；`feature-card` 进入类型白名单，仅保留 `cardId` + `features`，空 features 报错；旧 `{title,description,items}` 解析保持兼容 |
| 前端注册表卡片 | `src/ui/v4/FeatureCard.jsx`、`SkyCard.jsx`、`UiCard.jsx`、`ChatThread.jsx` | 前端 `CARD_TEMPLATES` 决定布局/标题/文案/样式；`EmbeddedEditorControlHost` 通过 API 挂载真实控件，挂载失败显示明确错误不伪造；每个真实控件右下角渲染「在 设置 / 菜单栏 中打开」，点击打开原界面并定位高亮；间接按钮与未注册功能分别由前端绘制按钮或显示明确错误；旧 skycard 中命中 `presentation.mode='direct'` 的项自动升级为真实控件卡片，旧仿制按钮路径不再渲染；旧 `DirectActionButton.jsx` 文件保留但不再被引用 |
| 提示词与样式 | `src/v3/context/systemPrompt.js`、`src/v3/editor/capabilities/ui.js`、`src/ui/v4/theme.css` | 重写 UI/skycard 规则：AI 只输出 `cardId` 与 `features` 功能 ID，不输出样式字段，真实控件与「在 XXX 中打开」由前端自动生成；追加 `.sag-feature-*` 样式，中性纯色无渐变 |

### 测试 / 验收

- `npm run test:v3`：122 项全部通过；`npm test`：43 项全部通过。
- `npm run build:sync`：产物已同步到 `scratch-gui/static/skyeditor-agent.js`（2514164 B，sha256 前缀 `e638dc7010ff88c1…`）。
- 无头 Edge CDP 验收脚本 `E:\豆包下载\_agent_ui_audit\audit-r21.mjs`（日志 `audit-r21.log`，全部 PASS）：卡片内为设置窗口真实主题色下拉（点击选红色写入 `tw:theme`，设置内改紫色后卡片实时同步）；点击「在 设置 中打开」打开设置并高亮 `theme-accent`；`editor.openSettings` 嵌入真实菜单栏设置按钮且点击真实可用，点击「在 菜单栏 中打开」高亮真实顶栏按钮（marker 仅 1 个且不在 Agent 内）；13 个设置控件全部挂载且均带「在 设置 中打开」；标签栏布局真实切换写入 `sky:tab-layout=horizontal`；混合卡（真实控件 + 间接按钮 + 未注册错误）与旧 skycard 升级正常；AI 传入的伪造 title/style/items 被忽略；无未捕获异常。
- 回归：`audit-r20.mjs` 重跑 ALL PASS（日志 `audit-r20-rerun-r21.log`）。

## R23：分割积木区非线性可打断动画 + Agent 思考/工具转圈与耗时显示修正

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 分割积木区动画 | `scratch-gui/src/containers/blocks.jsx`、`src/components/blocks/blocks.css` | 布局动画保持 `easeInOutCubic` 非线性缓动；新增 `getCurrentSplitFrameForTransition / cancelSplitAnimationPreserveFrame / abortSplitAnimationToLayout / reopenVerticalSplitFromInterruptedClose`；动画进行中点击分割按钮不再被忽略，按当前动画目标状态推进 `none → vertical → horizontal → none` 并从当前中间帧续接（含关闭中途点击重新展开纵向）；动画期间 `.splitToggle` 保持 `pointer-events:auto` 可命中点击 |
| 思考折叠标题 | `skyeditor-agent/src/ui/v4/agentActivity.js`、`ui/v4/ChatThread.jsx` | `formatElapsed` 按需省略高位零单位（`X秒` / `X分Y秒` / `X时Y分Z秒`）；`ThinkingFold` 顶部显示「深度思考 用时 …」，思考中每 250ms 刷新计时并仅在标题前缀显示转圈，完成后用 spark 图标且默认折叠；移除旧的底部 `WorkingIndicator` 与 pending Loader 文案 |
| 输出态清理 | `ui/v4/Composer.jsx`、`ui/v4/AgentApp.jsx` | 删除输入框「Agent 正在工作」胶囊（`sag-composer-working`）及旧 activity 传递，仅保留流式停止按钮；消息流不再渲染常驻转圈/阶段提示 |
| 工具转圈时机 | `ui/v4/useV3Sessions.js`、`ui/v4/ChatThread.jsx` | `tool-result` 到达后工具卡先保留 running + 转圈（`resultPending`），直到下一步 `step-start`（模型真正收到工具结果并开始下一步）才统一切为完成/失败；`step-start` 开启新思考气泡并只显示思考转圈；中止/异常时 `settleToolMessages({forceFinish:true, aborted})` 收尾为 `E_CANCELLED / 已停止生成` 或 `工具未返回结果`，不残留 running；正文输出阶段不添加任何转圈 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js`、`skyeditor-agent/tests` | `npm run test:v3` 122/122 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2513059 B（sha256 前缀 `4974b23cc981ca59…`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R23_备份_20261220-145434`（本轮涉及的 11 个文件）。
- 分割积木区无头 Edge CDP 验收 `audit-r23-split.mjs`（日志 `audit-r23-split.log`，ALL PASS）：展开动画逐帧采样偏离线性（maxDeviation≈0.81）；展开/切换/关闭中途真实鼠标点击均被响应并从当前中间帧续接（多帧过渡无瞬跳）；关闭中打断重开纵向、快速连点后无残留 `data-sky-split-animating`；无未捕获异常。
- Agent 无头 Edge CDP 验收 `audit-r23-agent.mjs`（日志 `audit-r23-agent.log`，ALL PASS）：mock SSE 三步工作流全程无 `sag-working / sag-composer-working / sag-inline-loading`；思考中 `深度思考 用时 0秒→1秒→2秒` 实时刷新并转圈，结束后保留耗时、折叠且不转圈；工具卡 running 转圈，`tool-result` 后至 `step-start` 观察窗内保持 running，下一步 step-start 才转完成；正文输出阶段全程 0 个转圈；仅思考/工具内部出现转圈（strayTotal=0）；思考中停止与工具执行中停止均正确清理、无残留转圈且不报错误条（后者工具卡标记 `E_CANCELLED · 已停止生成`）。

## R24：侧栏工作区项目行改为仅悬浮高亮（取消选中态常亮）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 项目行样式 | `ui/v4/theme.css` | 删除两处 `.sag-project.is-active` 的选中态高亮规则（背景 `--sag-bg-active`、文字颜色、图标背景/主题色 `--sag-accent`、字重覆盖）；仅保留 `.sag-project:hover` 使用 `--sag-bg-hover` 高亮，项目行当前项目与普通项目在静置时外观一致（透明背景 + 中性灰图标） |
| 项目行图标 | `ui/v4/Sidebar.jsx` | 项目行图标固定为中性 `folder`，不再随当前项目切换为 `folderOpen`；项目点击选中逻辑、会话归属与「该项目还没有会话」提示保持不变 |
| 构建与文档 | `scratch-gui/static/skyeditor-agent.js`、`src/v3/README.md` | `npm run build:sync` 生成 `skyeditor-agent.js` 2512590 B（sha256 前缀 `543e67ca7c06fb5b…`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R24_备份_20261220-161151`（`theme.css`、`Sidebar.jsx`、`skyeditor-agent.js`）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r24-sidebar-project.mjs`（日志 `audit-r24-sidebar-project.log`，ALL PASS）：浅色/暗色下当前项目静置背景均为透明、图标为中性灰（非 `--sag-accent`）；鼠标悬浮项目行时背景切换为对应主题 `--sag-bg-hover`，移开恢复透明；点击切换当前项目后移开鼠标仍不保留高亮，两个项目均无选中态常亮；无未捕获异常。

## R25：项目行右侧三按钮（更多 / 编辑 / 在该项目内新建会话）+ 项目更多菜单

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 项目行三按钮 | `ui/v4/Sidebar.jsx`、`ui/v4/theme.css` | 项目行右侧固定为 `.sag-project-actions` 三按钮，顺序：更多（`more`）→ 编辑项目/绑定（`edit`）→ 在该项目中新建会话（`plusCircle`）；默认隐藏，仅项目行 `:hover / :focus-within / .is-menu-open` 时显示，行内重命名（`.is-editing`）时隐藏；按钮沿用中性色 hover，不引入常驻高亮（保持 R24） |
| 项目更多菜单 | `ui/v4/Sidebar.jsx`、`ui/v4/theme.css` | 点击更多在项目行下方展开局部菜单（`.sag-session-menu.sag-project-menu`，宽 204px、右对齐、空间不足自动向上翻转、外点/Escape 关闭）：重命名（行内输入框自动全选原名，Enter 保存 / Esc 取消）、在文件夹显示（未绑定项目为禁用态且点击给出轻提示）、归档所有会话、删除工作区（危险色 + 分隔线）；打开项目菜单时自动关闭会话菜单，反之亦然 |
| 项目操作接线 | `ui/v4/AgentApp.jsx`、`ui/v4/WorkspaceProjectDialog.jsx` | 新增 `handleNewSessionInProject`：`newDraft()` + 清空输入/附件/错误 + 关闭悬浮面板 + `selectWorkspaceProject(projectId)` + 回首页，新建草稿与发送后的会话都归属目标项目；`handleRenameWorkspaceProject` 保留原 `scratchProject` 绑定并持久化新名字；`handleRevealWorkspaceProject` 调 `editor.revealProjectInFileManager`；`handleArchiveProjectSessions` 批量归档并支持 toast「撤销」恢复置顶；新增 `WorkspaceProjectDeleteDialog` 独立删除确认框，说明会话保留并显示在「未归属会话」，确认后移除工作区并解绑会话归属 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js`、`skyeditor-agent/tests` | `npm run test:v3` 122/122 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2525400 B（sha256 前缀 `502a872fc092f212…`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R25_备份_20261220-161854`（`theme.css`、`Sidebar.jsx`、`AgentApp.jsx`、`WorkspaceProjectDialog.jsx`、`README.md`、`skyeditor-agent.js`）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r25-project-actions.mjs`（日志 `audit-r25-project-actions.log`，ALL PASS）：悬浮项目行仅显示三个按钮且顺序为 更多 → 编辑 → 新建会话、全部位于行内右侧；更多菜单四项顺序/图标/危险色正确、未绑定项目「在文件夹显示」为禁用态并给出提示、菜单完整位于 `.sag-root` 内不裁切；重命名输入框自动聚焦全选原名，回车后行内与 localStorage 同步；编辑按钮打开原编辑对话框并可绑定 Scratch 项目；绑定后「在文件夹显示」打开文件管理器并定位 `/新建作品.js`；当前项目为 B 时点击 A 的「在该项目内新建会话」立即进入 A 的新草稿（项目胶囊与 `activeProjectId` 均为 A），发送后新会话 `workspaceProjectId='p-a'` 且只出现在 A 分组；「归档所有会话」归档 A 全部会话并 toast 提示「已归档 1 个会话」；删除工作区独立确认框可取消，确认后 B 从侧栏与本地存储移除；无未捕获异常。

## R26：新建会话立即显示在侧栏（独立草稿置顶 / 项目草稿项目内第一），未发送切换直接关闭

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 空草稿会话 | `ui/v4/useV3Sessions.js` | 新增 `startDraftSession(projectId)`：在 kernel 创建带 `draft: true` 的空会话（标题「新会话」），`projectId` 为空时 `workspaceProjectId=''`（独立未归属），有效时归属该项目；草稿只存在内存、不写入持久化（所有 `persistence.save` 路径跳过 draft），首条消息发送时原地复用同一会话 ID、移除 `draft` 标记并转正落盘；`refreshMetas` 仅在 `messageCount>0 \|\| isDraft` 时纳入侧栏并输出 `isDraft` |
| 取消 / 切换关闭 | `ui/v4/useV3Sessions.js`、`ui/v4/AgentApp.jsx` | 新增 `discardDraftSession()`：仅对无消息 draft 生效，从 kernel 与持久化移除并清空激活态；切换其它会话（`openSession`）、重新新建（`startDraftSession` 先关闭旧草稿）、切换/点击项目行、首页、插件页、新建项目、窗口关闭/页面刷新均会关闭未发送草稿；`newDraft` 同步清理当前 draft；`renameSession / setPermissionMode / togglePinSession / toggleArchiveSession / restoreArchivedSession / assignActiveSessionProject / removeWorkspaceProject / autoName` 均不为 draft 落盘；`send` 优先复用当前激活 draft（含从首页发送与项目胶囊重新归属后发送），并基于 draft 自身 `workspaceProjectId` 做项目校验（独立草稿未选项目仍返回 `E_WORKSPACE_PROJECT_REQUIRED`，草稿保留、输入不丢） |
| 侧栏顺序与展示 | `ui/v4/Sidebar.jsx` | 未归属分区 `renderUnassignedGroup()` 移到所有工作区项目分组之前；会话排序增加草稿优先级（draft 永远第一，其次 pinned/recent/manual），因此直接新建的独立草稿位于侧栏全部会话最上方，项目内新建草稿位于该项目会话列表第一位；会话行补 `is-draft / data-draft / data-session-id`；首页时若当前激活的是草稿，顶部「新会话」按钮保持激活态；草稿的置顶/归档操作按关闭空草稿处理，不产生归档幽灵会话 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js`、`skyeditor-agent/tests` | `npm run test:v3` 122/122 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2531245 B（sha256 前缀 `0ba98affb7d11736…`，buildId `2531245-1797756095544`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R26_备份_20261220-163232`（`useV3Sessions.js`、`Sidebar.jsx`、`AgentApp.jsx`、`theme.css`、`README.md`、`skyeditor-agent.js`）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r26-session-draft.mjs`（日志 `audit-r26-session-draft.log`，ALL PASS）：项目内新建立即在项目 A 下出现激活的「新会话」草稿，已有会话时草稿排在项目内第一位；发送后原地复用同一 ID 转正、移除 draft 标记、消息≥2 并落盘；项目内/独立空草稿未发送切换会话、切项目、点首页、切插件页、连续新建、刷新页面均直接关闭且无确认弹窗、无持久化残留；直接新建草稿为独立无项目状态（项目胶囊「选择工作区项目」+ 未归属提示），位于所有项目分组之前的「未归属会话」分区且是侧栏第一个会话；未选项目发送被 `E_WORKSPACE_PROJECT_REQUIRED` 拦截且保留草稿与输入，通过项目胶囊选项目 A 后草稿立即移入项目 A 第一位并仍为 draft，发送后原地转正归属 A；刷新重开 Agent 后 3 条已发送会话全部恢复、无草稿残留；无未捕获异常。
- R25 回归 `audit-r25-project-actions.mjs`（日志 `audit-r25-project-actions.log`，ALL PASS）：项目行三按钮、菜单、重命名、绑定与在文件夹显示、项目内新建发送归属、归档所有会话、删除工作区全部保持通过。

## R27：新会话创建 / 关闭动效

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 退场幽灵行 | `ui/v4/Sidebar.jsx` | 新增 `SIDEBAR_DRAFT_EXIT_MS = 230`、`closingDrafts` 状态与 `useLayoutEffect`：检测前后 `sessions` 列表中消失的 `isDraft` 会话，保存快照并在 230ms 后移除；新增 `renderClosingDraft`（`data-testid="sag-session-closing"`、`aria-hidden="true"`、`sag-session is-draft is-closing`）与 `renderSessionsWithClosing`（当前草稿 → 退场幽灵行 → 正式会话），项目分组、未归属分区、flat 视图统一接入；空态条件将 closing 幽灵行计入，避免最后一个独立草稿关闭时退场动画被空态替换 |
| 未归属分区展开收起 | `ui/v4/Sidebar.jsx`、`ui/v4/theme.css` | 未归属分区新增 `.sag-unassigned-inner` 包裹层与 `is-closing / data-closing` 状态；`.sag-workspace-group--unassigned` 使用 `grid-template-rows 0fr↔1fr` 整体展开/收起（入场 0.22s `cubic-bezier(0.22, 1, 0.36, 1)`，退场 0.2s `cubic-bezier(0.4, 0, 1, 1)`），仅在有当前草稿或退场幽灵行时渲染 |
| 新建 / 关闭动效 | `ui/v4/theme.css` | 草稿行 `.sag-session.is-draft` 挂载 `sag-session-draft-in`（0.24s，`cubic-bezier(0.22, 1, 0.36, 1)`，both）：高度 0→34px + 透明度 + 轻微下移缩放；退场 `.is-closing` 挂载 `sag-session-draft-out`（0.2s，`cubic-bezier(0.4, 0, 0.8, 1)`，forwards）：高度 34→0 + 左移缩小淡出；未归属整体收起时幽灵行使用 `sag-session-draft-fade-out`（0.18s 淡出 + 左移）。关键帧结束恢复 `overflow: visible` 以免裁剪会话「更多」菜单；所有分组按 `cubic-bezier` 非线性缓动，支持 `prefers-reduced-motion: reduce` 降级 |
| 替换草稿合并刷新 | `ui/v4/useV3Sessions.js` | `discardDraftSession(options)` 支持 `skipRefresh`；`startDraftSession` 在重新新建时关闭旧草稿不触发中间态刷新，新旧草稿在同一次 `refreshMetas` 中衔接（旧幽灵行退场与新草稿入场同时发生，所属分组不再先收起再展开）；创建失败时补一次 `refreshMetas` 兜底 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js`、`skyeditor-agent/tests` | `npm run test:v3` 122/122 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2535741 B（sha256 前缀 `ef1947cd29e7aa9b…`，buildId `2535741-1797758753691`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R27_备份_20261220-172114`（`Sidebar.jsx`、`theme.css`、`README.md`、`skyeditor-agent.js`）；`useV3Sessions.js` 的回滚基线为 `E:\豆包下载\SKYEditor_R26_备份_20261220-163232\useV3Sessions.js`（R27 仅追加 `skipRefresh` 合并刷新选项）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r27-session-anim.mjs`（日志 `audit-r27-session-anim.log`，17 PASS / 0 FAIL）：项目内草稿入场动画名/0.24s/fill both/`cubic-bezier(0.22, 1, 0.36, 1)`，高度采样 0→26→32.67→33.89→34px（前 1/4 时长已完成远超线性比例），结束后 `overflow: visible`；发送转正不产生退场幽灵行；项目草稿切换已有会话时立即出现 `sag-session-closing` 幽灵行并采样高度 34→28.58→15.77→0、opacity 1→0.439→0，0.2s forwards，230ms 后自动移除且 kernel 无草稿；直接新建独立草稿时未归属分区挂载 `sag-unassigned-in`（0.22s）并采样整体高度 0→52.66→64.23→66px，草稿行入场；独立草稿关闭时分区挂载 `is-closing / data-closing / sag-unassigned-out` 并整体收缩 67→57.89→37.59→0，幽灵行 `sag-session-draft-fade-out` 透明度 1→0.367→0，结束后分区与幽灵行移除；连续直接新建时旧草稿以 `sag-session-draft-out` 幽灵行退场、新草稿同时入场，未归属分区不进入收起，230ms 后仅剩 1 个新草稿；无未捕获异常。
- R26 回归 `audit-r26-session-draft.mjs`（日志 `audit-r26-session-draft.log`，ALL PASS）与 R25 回归 `audit-r25-project-actions.mjs`（日志 `audit-r25-project-actions.log`，ALL PASS）均保持通过。

## R28：Agent 对话模式（仅默认模式 / 创造模式）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 模式定义 | `v3/shared/chatModes.js` | 新增 `CHAT_MODES`，仅包含 `default`（默认模式）与 `creator`（创造模式）两项，各自带名称、说明与图标（`chat` / `spark`）；提供 `normalizeChatMode` / `getChatMode` / `loadChatMode` / `saveChatMode`，持久化键 `sky-agent-chat-mode-v1` |
| 输入框模式菜单 | `ui/v4/Composer.jsx`、`ui/v4/theme.css` | 输入框底栏左侧新增模式 chip（位于上传按钮与权限 chip 之间，对齐 DSH 位置），点击向上展开单行图标 + 名称 + 对勾菜单，仅列出「默认模式」「创造模式」；与权限 / 项目 / 模型菜单互斥，支持点击外部与 Esc 关闭；中性色样式，沿用权限菜单机制 |
| 模式传递与系统提示 | `ui/v4/AgentApp.jsx`、`ui/v4/useV3Sessions.js`、`v3/runtime/agentRuntime.js`、`v3/context/contextManager.js`、`v3/context/providers/systemProvider.js`、`v3/context/systemPrompt.js` | `AgentApp` 保存 `chatMode` 并在 `handleSend` / `handlePrompt` 中随 `sendV3` 传入；`useV3Sessions.send` 将归一化后的 `chatMode` 传给 `AgentRuntime.chat`，同时记录 `chatModeRef` 供卡片点击等内部续发沿用；`AgentRuntime` 写入本轮 `turn.chatMode` 并传入 `ContextManager.build`；`buildSystemPrompt` 在 `creator` 时追加「创造模式（creator）」规则段（用对话定制 SKYEditor、先确认目标与验收、不得声称未接入能力已生效、说明改动范围与回滚），默认模式不注入该段。当前只完成模式入口与提示语义，真正的插件创建/DSH 插件运行时仍待后续插件阶段接入 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | `npm run test:v3` 122/122 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2539640 B（sha256 前缀 `f14d2d95d546dbfb…`，buildId `2539640-1797759262350`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R28_备份_20261220-173202`（修改前的 AgentApp.jsx / Composer.jsx / useV3Sessions.js / theme.css / systemPrompt.js / systemProvider.js / contextManager.js / agentRuntime.js / README.md / skyeditor-agent.js）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r28-chat-mode.mjs`（日志 `audit-r28-chat-mode.log`，8 PASS / 0 FAIL）：默认 chip 显示「默认模式」且根节点 `data-chat-mode=default`；菜单仅两项「默认模式」「创造模式」，无标准/聊天/PTC/极简/鲸鱼娘，选中项带对勾，菜单在 chip 上方展开；点击创造模式后 chip / 根节点 / localStorage 均为 creator；实际发送请求的系统消息包含「创造模式（creator）」规则段（6144 字符）；Esc 关闭菜单、点击权限 chip 时模式菜单自动关闭；切回默认模式后系统消息不再包含创造规则（5864 字符）；刷新重开 Agent 保留创造模式；无未捕获异常。
- 回归：R27（session 动效）、R26（草稿会话）、R25（项目操作）全部 ALL PASS；`npm run test:v3` 122/122 通过。

## R29：输入框右下角模型配置按钮对齐 DSH（模型 / 推理等级 / 智能搜索）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 模型配置 chip | `ui/v4/Composer.jsx`、`ui/v4/theme.css` | 输入框右下角按钮显示「当前模型 + 推理档位」及下拉箭头（`data-testid="sag-model-chip"`、`data-model-view`、`sag-model-reasoning-badge`）；存在模型配置 `reasoning.levels` 时显示所选档位（无选择时默认 `High`，显式关闭为 `Off`），无 levels 时沿用 `deepThink` 的 `High / Off` 语义；菜单展开时箭头旋转 |
| DSH 风格主面板 | `ui/v4/Composer.jsx`、`ui/v4/theme.css` | 点击 chip 在按钮上方右对齐展开 288px 单行列表（`sag-model-menu`、`data-view="root"`）：`模型`（当前模型名）、`推理等级`（当前档位）、`智能搜索`（开启 / 关闭）；每行左侧标题、右侧当前值、右侧箭头；与权限 / 项目 / 模式菜单互斥，支持 Esc 与点击外部关闭 |
| 模型子面板 | `ui/v4/Composer.jsx`、`ui/v4/theme.css` | 点击 `模型` 行进入 `data-view="models"` 子面板：顶部返回按钮（`sag-model-back`），列出当前供应商下所有模型（`sag-model-option`、`data-model-ref`，当前项带对勾），底部保留「管理模型接入…」（`.sag-model-manage`）打开模型设置；选中模型后切换路由并关闭菜单 |
| 推理等级子面板 | `ui/v4/Composer.jsx`、`ui/v4/theme.css` | 点击 `推理等级` 行进入 `data-view="reasoning"` 子面板：模型配置了 levels 时列出各档位（`sag-reason-item-${level}`）与 `Off`（`sag-reason-item-none`），当前项带对勾；无 levels 时列出 `Off / High` 并映射原 `onToggleDeepThink`；选择写入 `sky-agent-reasoning-levels-v1`（按模型 ref 记忆）并关闭菜单 |
| 智能搜索子面板 | `ui/v4/Composer.jsx`、`ui/v4/theme.css` | 点击 `智能搜索` 行进入 `data-view="search"` 子面板：`开启`（`sag-search-on`）/ `关闭`（`sag-search-off`）两项，当前项带对勾；选择调用原 `onToggleSmartSearch`，同步输入框根节点 `data-smart-search` 并持久化。DSH 截图中的「智能体团队协作」在 SKYEditor 尚无对应服务，未伪造占位，第三行采用已实际存在的智能搜索 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js`、`skyeditor-agent/tests` | `npm run test:v3` 122/122 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2545489 B（sha256 前缀 `06b5a709f19c45c8c…`，buildId `2545489-1797759655770`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R29_备份_20261220-173929`（修改前的 `Composer.jsx`、`theme.css`、`README.md`、`skyeditor-agent.js`）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r29-model-config.mjs`（日志 `audit-r29-model-config.log`，12 PASS / 0 FAIL，三张暗色截图 `r29-model-menu-root-dark.png` / `r29-model-menu-models-dark.png` / `r29-model-menu-reasoning-dark.png`）：chip 显示 `DeepSeek-V3 High`；主面板三行顺序、当前值、箭头、位于 chip 上方且右对齐；模型子面板两个模型 + 当前项对勾 + 管理模型接入入口，切到 `DeepSeek-R1` 后 chip 同步更新；推理等级子面板 `Low / High / Off` 且当前 `High` 带对勾，切到 `Low` 后 chip 与 `sky-agent-reasoning-levels-v1` 同步为 `low`；实际发送请求体为 `model="deepseek-r1"`、`reasoning_effort="low"`；智能搜索子面板默认开启、返回按钮回主面板且菜单不关闭、切关闭后 `data-smart-search="off"`；Esc 关闭菜单、点击权限 chip 时模型菜单自动关闭且权限菜单打开；刷新重开 Agent 后模型 / 推理档位 / 智能搜索关闭状态均保留；再次开启智能搜索恢复 `on`；无未捕获异常或 console error。
- 回归：R28（对话模式）、R27（session 动效）、R26（草稿会话）、R25（项目操作）在 R29 构建上全部 ALL PASS（日志 `*.r29reg.log`）；`npm run test:v3` 122/122 通过。
- 注：旧脚本 `audit-model.mjs` 依赖点击模型 chip 后直接出现 `.sag-model-manage`；R29 按 DSH 层级已将该入口移入「模型」子面板，旧脚本若重跑需改为先点击 `sag-model-row-model`。

## R30：修复 `E_TOKEN_BUDGET_EXCEEDED` 本任务预算被终身累计导致永久阻断

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 任务预算重置 | `v3/runtime/agentRuntime.js` | `AgentRuntime.chat` 在输入校验通过后、进入 `ensureSession / beginTurn / 上下文组装 / 模型步骤` 之前调用 `meter.resetTask()`：每次新的用户任务开始时把 `task` 计数归零，同一任务内的工具循环多步仍持续累计，保留本地防失控保护；`session` 与 `day` 累计不受影响，继续按会话 / 自然日统计 |
| 错误提示明确化 | `v3/model/chatClient.js` | 将 `E_TOKEN_BUDGET_EXCEEDED` 文案改为「本地 Token 预算超限（本任务 / 本会话 / 今日 / 单轮上下文）：used / limit；这是 SKYEditor 本地防失控保护，不是模型服务商扣费或额度限制，发送新消息会重新计算本任务预算」，避免用户误以为是免费模型被服务商收费或限流 |
| 测试与构建 | `tests/v3/tool-loop.test.mjs`、`tests/v3/model.test.mjs`、`scratch-gui/static/skyeditor-agent.js` | 新增 runtime 测试：模拟旧版遗留 task=205491 时 `meter.check` 判定 task 阻断，`runtime.chat` 开始新任务后归零并成功请求，task 只累计本次 13 tokens 而 session/day 保持累计；新增 ChatClient 测试验证 task 超限文案且不发起网络请求。`npm run test:v3` 124/124 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2545911 B（sha256 前缀 `2efd6e729bcbe88a…`，buildId `2545911-1797760175476`） |

### 测试 / 验收

- 根因：`TokenMeter` 默认 `limits.task=200000`，`task` 统计被持久化到 `sky-agent-token-usage-v1` 且全项目没有任何调用 `resetTask()` 的位置；跨会话、跨刷新一直累计，累计到 20 万 tokens 后 `ChatClient.stream` 在发请求前直接返回 `E_TOKEN_BUDGET_EXCEEDED`（scope=`task`）。该限制是 SKYEditor 客户端本地保护，和模型是否免费、服务商计费无关。
- 备份：`E:\豆包下载\SKYEditor_R30_备份_20261220-174815`（修改前 `agentRuntime.js`、`chatClient.js`、`model.test.mjs`、`tool-loop.test.mjs`、`README.md`、`skyeditor-agent.js`）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r30-token-budget.mjs`（日志 `audit-r30-token-budget.log`，6 PASS / 0 FAIL，截图 `r30-token-budget-ok-dark.png`）：种子写入旧状态 task=205491/200000 并复现 `meter.check` scope=task 阻断；发送第一条消息后 runtime 重置 task，免费模型正常回复且无错误条，task=820（入 800 + 出 20）、session=820、day=205491+820=206311；同一任务内再次累计到 205991 时 `chatClient.stream` 仍阻断且错误文案包含「本地 Token 预算超限（本任务）」「不是模型服务商扣费或额度限制」「发送新消息会重新计算本任务预算」，不发网络请求；再次发送新用户消息 task 再次归零为 820，session 按会话自身累计 1640、day 累计 412302，对话正常；无未捕获异常 / console error。
- 回归：R29（模型配置按钮）与 R28（对话模式）在 R30 构建上均 ALL PASS；`npm run test:v3` 124/124 通过。

## R31：统一项目行与会话行右侧操作按钮 / 「更多」菜单样式，并支持项目行右键打开更多菜单

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 项目右键入口 | `ui/v4/Sidebar.jsx` | 抽出 `openProjectMenuAt(project, rect, anchorEl)` 按 `.sag-root` 边界统一计算项目「更多」菜单展开位置（下方空间不足自动向上翻转）；`toggleProjectMenu` 改为复用该 helper；项目行新增 `onContextMenu`：非行内重命名时 `preventDefault / stopPropagation` 并调用 `openProjectMenuAt`，与点击「更多」打开同一个菜单（4 项：重命名 / 在文件夹显示 / 归档所有会话 / 删除工作区），行进入 `.is-menu-open` 并保持右侧按钮显示；`sag-sidebar-scroll` 的 `.is-menu-open` 条件由仅 `sessionMenu` 扩展为 `(sessionMenu \|\| projectMenu)`，避免菜单被侧栏滚动容器裁剪 |
| 项目按钮视觉统一 | `ui/v4/Sidebar.jsx`、`ui/v4/theme.css` | 删除项目菜单 `.sag-session-menu.sag-project-menu` 对宽度 204px / right 4px / left auto / z-index 58 的单独覆盖，项目菜单完全继承会话菜单基类（宽 222px、圆角 14px、内边距 6px、左偏移 `calc(100% - 104px)`、深色 `#282828` / 边框 `#363636` / 阴影 / 菜单项高 36、字号 13.5/600、图标 16）；项目行右侧 padding 由 6px 改为 4px，操作按钮容器统一 `gap 2px`；`.sag-project-act, .sag-session-act` 统一为 32×28、圆角 7px、中性灰图标 hover 高亮；编辑与新建按钮图标尺寸由 14 / 15 统一为 16 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js`、`skyeditor-agent/tests` | `npm run test:v3` 124/124 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2547002 B（sha256 前缀 `1338bf20a47b73f7…`，buildId `2547002-1797760515552`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R31_备份_20261220-175404`（修改前的 `Sidebar.jsx`、`theme.css`、`README.md`、`skyeditor-agent.js`）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r31-sidebar-unify.mjs`（日志 `audit-r31-sidebar-unify.log`，10 PASS / 0 FAIL，截图 `r31-project-actions-dark.png` / `r31-session-actions-dark.png` / `r31-project-menu-dark.png` / `r31-session-menu-dark.png`）：项目行与会话行右侧三按钮均为 32×28、圆角 7px、图标 16、容器 gap 2px、最右按钮距行右缘 4px，逐项坐标与颜色一致；两处「更多」菜单计算样式完全一致（222px / 圆角 14 / padding 6 / 深色背景 `rgb(40, 40, 40)` / 边框 `rgb(54, 54, 54)` / 相同阴影与 z-index 55，菜单项高 36 / 13.5px / 600 / 圆角 9 / 图标 16），相对行左侧偏移 dx=135 且 topGap=4 一致；真实 CDP 右键项目行打开 `sag-project-menu` 4 项，行 `.is-menu-open` 且右侧按钮可见，`contextmenu` 默认行为被 `preventDefault`；右键会话行时项目菜单自动关闭并打开会话菜单（互斥）；右键项目菜单点「重命名」进入行内编辑并聚焦全选原名；Esc 正常关闭；无未捕获异常或 console error。
- 回归：R25（项目三按钮与菜单，已按 R31 统一尺寸将旧 24px 阈值断言从 `rowRight - 95` 调整为 `rowRight - 112`）、R26（草稿会话）、R27（草稿动效）、R28（对话模式）、R29（模型配置）、R30（Token 预算）在 R31 构建上均 ALL PASS（日志 `*.r31reg.log`）；`npm run test:v3` 124/124 通过。
## R32：首页改版为信息流 + 独立「新建会话」页 + 默认启动页设为「新建会话」

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 首页信息流 | `ui/v4/Screens.jsx`、`ui/v4/theme.css`、`ui/v4/AgentApp.jsx` | `HomeScreen` 重写为信息流页面：头部「首页 + 问候」与主按钮「新建会话」；发布入口卡片「开始新的会话」；筛选 Tab「全部 / 会话 / 项目」及数量；信息流卡片合并真实会话动态与工作区项目动态（会话显示项目/未归属、消息数、相对时间、置顶徽标、最近消息预览；项目显示 Scratch 绑定状态、会话数、最近会话及「在此项目新建会话 / 打开最近会话」操作）；右侧栏「工作区项目列表 + 快捷入口（管理插件 / Agent 设置 / 模型设置）」；支持空状态、首次见面提示、纯色中性配色（浅/深色）与窄屏单列响应式 |
| 真实数据预览 | `ui/v4/useV3Sessions.js` | `refreshMetas` 新增 `preview` 字段：`sessionPreviewText(messages)` 取最近一条用户/助手文本，剥离代码块（折叠为 `[代码]`）与 Markdown 标记后截断 110 字，仅用于首页信息流卡片展示，不影响会话存储与侧栏 |
| 独立新建会话页 | `ui/v4/Screens.jsx`、`ui/v4/AgentApp.jsx`、`ui/v4/Sidebar.jsx` | 恢复独立 `NewChatScreen`（`data-testid="sag-newchat-page"`），与首页（`data-testid="sag-home"`）彻底分离；`newSession` / 侧栏「新会话」/ 项目行新建 / 项目卡片新建 / 切换项目后新建统一进入 `page='newchat'`；草稿发送后自动跳转 `page='chat'`；侧栏「新会话」按钮仅在 `newchat` 页高亮；点击首页导航会关闭未发送草稿并清除旧会话选中（`goHome`），从首页点击会话卡片正常进入对话页；新建会话页保留发送错误提示与「新建项目」入口 |
| 默认启动页 | `ui/storage.js`、`ui/v4/SettingsDialog.jsx`、`ui/v4/useV3Sessions.js`、`ui/v4/AgentApp.jsx` | `DEFAULT_AGENT.startPage` 改为 `'newchat'`，`START_PAGES = ['newchat','home','last','picker']`；设置「默认启动页」新增首项「新建会话」并展示「默认」标签，原「上次会话」移除默认标签；`bootstrap('newchat')` 自动创建独立空草稿并返回 `newchat: true`，启动进入新建会话页；旧版默认 `startPage='last'` 通过一次性迁移标记 `skyeditor-agent-startpage-newchat-v1` 自动迁移为 `newchat`（只迁移一次，之后用户手动设回 `last` 会被尊重） |
| 测试与构建 | `tests/storage.test.mjs`、`scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43 通过（补充默认启动页为 `newchat` 断言），v3 测试 124/124 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2574277 B（sha256 前缀 `11fedf3e76a70a8d…`，buildId `2574277-1797761272908`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R32_备份_20261220-180322`（修改前的 `Screens.jsx`、`AgentApp.jsx`、`Sidebar.jsx`、`SettingsDialog.jsx`、`theme.css`、`useV3Sessions.js`、`storage.js`、`README.md`、`skyeditor-agent.js`）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r32-home-feed.mjs`（日志 `audit-r32-home-feed.log`，**23 PASS / 0 FAIL**；截图 `r32-home-feed-dark.png` / `r32-home-feed-light.png` / `r32-newchat-dark.png` / `r32-startpage-settings-dark.png`）：
  - 旧配置 `startPage='last'` 首次加载被一次性迁移为 `newchat`，启动进入新建会话页（不恢复旧会话、不进入首页），自动创建独立空草稿排在侧栏所有会话最上方；
  - 首页信息流筛选数量正确（全部 5 = 会话 3 + 项目 2），卡片元信息 / 预览 / 项目绑定状态 / 置顶徽标 / 右侧工作区数量均来自真实数据，布局双列无横向溢出，浅色 `#ffffff` / 深色 `rgb(28,28,28)` 卡片与入口均纯色无渐变；
  - 首页筛选、点击会话卡片进入对话、返回首页取消旧会话高亮、首页发布入口进新建会话页、未发送回首页关闭草稿、项目卡片「在此项目新建会话」草稿位于项目首位且项目胶囊正确、新建会话页发送首条消息原地转正并进入对话页、新会话出现在信息流；
  - 设置默认启动页 4 项顺序 `newchat,home,last,picker`，新建会话选中且带「默认」标签；显式改回「上次会话」并刷新后恢复目标会话，迁移不覆盖用户后续选择；无 console error / 未捕获异常。
- 单元测试：`npm test` 43/43，`npm run test:v3` 124/124。

## R33：Agent 右侧边栏对齐 DSH 工具侧栏（罗盘 + 四张工具卡片）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 右侧工具首页 | `ui/v4/RightPanel.jsx`、`ui/v4/theme.css`、`ui/v4/AgentApp.jsx` | 顶栏面板按钮 / 「更多」菜单打开右侧栏时默认进入 `tools` 工具首页（`data-testid="sag-right-tools"`），移除旧「工作区 / 附件」标签栏；居中 42×42 圆环罗盘 + 四张工具卡片，顺序与文案：工作区文件（Ctrl + P）/ 新建终端（Ctrl + `，标题带下拉箭头）/ 浏览器（Ctrl + T）/ 更多工具；暗色背景 `#151517`、卡片 `#232324`、边框 `#464647`、圆角 12，卡片高 57 / 57 / 57 / 47、间距 12，图标色 `#fbbf59` / `#4f8ff7` / `#4f8ff7` / `#8d8d92`；浅色模式中性纯色 `#f7f7f5` 背景 + `#ffffff` 卡片，无渐变 |
| 工具子视图 | `ui/v4/RightPanel.jsx` | 工作区文件卡片在右侧栏内打开原 `WorkspaceView`（只读文件树 + 预览 + 引用到对话）；新建终端卡片向宿主派发真实事件 `sky-agent-open-panel(panel=terminal)`，沿用宿主 `SkyTerminalWindow`，不伪造内嵌终端；浏览器卡片展示诚实的「浏览器尚未接入」空态（宿主无内置浏览器）；更多工具子视图列出本会话附件 / 工作区文件树 / 宿主终端窗口；原附件面板完整保留，从消息附件进入时仍直达附件视图，子页头带返回工具列表与收起按钮 |
| 会话附件兼容 | `ui/v4/AgentApp.jsx` | `attPanelTab` 初始值改为 `'tools'`；`toggleAttPanel` 每次打开右侧栏时重置为工具首页；`handleOpenAttachment` 仍通过 `openAttPanel('att')` 直接进入附件子视图，不影响附件定位、图片大图与文件详情；所有子视图切换均由 `onTabChange` 驱动，关闭后再次打开回到工具首页 |
| 测试与构建 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 124/124 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2588303 B（sha256 前缀 `e9fa17ebcfb3d6eb…`，buildId `2588303-1797762181433`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R33_备份_20261220-181627`（修改前的 `RightPanel.jsx`、`AgentApp.jsx`、`theme.css`、`README.md`、`skyeditor-agent.js`）。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r33-right-tools.mjs`（日志 `audit-r33-right-tools.log`，**16 PASS / 0 FAIL**；截图 `r33-right-tools-dark.png` / `r33-right-tools-light.png` / `r33-agent-right-tools-dark.png` / `r33-right-workspace-dark.png` / `r33-right-browser-empty-dark.png` / `r33-right-more-dark.png`）：
  - 顶栏按钮打开右侧栏默认 `data-view="tools"`，无旧头部 / 标签栏；四张卡片顺序、标题、描述、快捷键（含新建终端标题箭头）与参考图一致；
  - 暗色实测面板 `rgb(21,21,23)`、卡片 `rgb(35,35,36)`、边框 `rgb(70,70,71)`、圆角 `12px`、背景无渐变；罗盘 42×42 水平居中；卡片宽 315、高 57/57/57/47、间距 12、左右对称；图标色 `rgb(251,191,89)` / `rgb(79,143,247)` / `rgb(79,143,247)` / `rgb(141,141,146)`；无横向溢出；
  - 点击工作区文件进入侧栏内工作区视图并可返回；点击新建终端派发 `sky-agent-open-panel(panel=terminal)` 且不改工具首页；点击浏览器显示「浏览器尚未接入」空态；点击更多工具显示 3 个现有入口，本会话附件子视图保留；关闭再打开回到工具首页，子页头收起按钮可关闭；
  - 浅色模式面板 `rgb(247,247,245)`、卡片 `rgb(255,255,255)`、边框 `rgb(222,222,217)`、无渐变；Agent 自身零未捕获异常 / 零相关 console error（宿主 Scratch 原有 React Intl 等 warning 不计入）。
- 单元测试：`npm test` 43/43，`npm run test:v3` 124/124。

## R34：Agent 基础工具（编辑器 API 之外的时间 / 地区 / 天气 / 计数器 / 单位 / 货币 / 算术）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 能力域与错误码 | `v3/shared/types.js`、`v3/shared/errors.js` | `DOMAINS` 新增 `utility`；新增 `UPSTREAM_UNAVAILABLE: 'E_UPSTREAM_UNAVAILABLE'`（网络失败 / HTTP 非 2xx / 超时 / 非法 JSON 统一归类） |
| 权限与修订号隔离 | `v3/shared/permissions.js`、`v3/editor/registry.js` | `domain === 'utility'` 在权限评估中始终允许：只读 / 工作区内修改 / 完全权限模式下全部 `utility.*` 均可调用，不受「受限权限需绑定 Scratch 项目」影响；`affectsProjectRevision` 排除 `utility`，计数器等写能力不要求 `baseRev`、不推进项目 revision、不发 `revision.changed`，结果仍携带当前 revision |
| 7 个基础能力 | `v3/editor/capabilities/utility.js`、`utilityData.js`、`utilityCalc.js` | `utility.getTime`（离线城市/省份/国家时区别名表，未收录地区走 Open-Meteo 地理编码；支持 IANA 时区、`region`、`locale`，返回日期/时间/星期/UTC 偏移/格式化/时间戳）；`utility.getRegion`（Open-Meteo 地理编码，中文别名如 常州→Changzhou，返回坐标/时区/国家/行政级别/人口）；`utility.getWeather`（地区或经纬度 → Open-Meteo 实时天气与 1–7 天预报，WMO 代码与 8 方位风向中文，支持 metric/imperial）；`utility.counter`（`get/set/increment/decrement/reset/list/delete`，`sky-agent-counters-v1` localStorage 持久化，不可用时降级内存并 `persisted:false`）；`utility.convertUnit`（完全离线 11 类：长度/质量/温度/面积/体积/时间/速度/数据/压力/能量/角度，支持英文符号与中文别名）；`utility.convertCurrency`（ISO 4217 或中文货币名，open.er-api.com 主服务 + api.frankfurter.dev 回退，主/备各限时 5 秒以留在工具默认 12 秒超时内，同币种免请求）；`utility.calculate`（离线词法分析 + 递归下降求值，不使用 eval/Function，支持 `+ - * / % ^`、括号、科学计数法、常用常量与函数，拒绝除零/非法字符/代码注入） |
| 工具注册 / 导出 / 提示 | `v3/editor/capabilities/index.js`、`v3/index.js`、`v3/context/systemPrompt.js`、`ui/v4/agentActivity.js` | 默认内核能力数 25→32，工具名 `utility__*`；`DEFAULT_UTILITY_RULES` 仅在工具列表存在 `utility__*` 时注入，要求实时时间/天气/坐标/汇率必须调用工具、不得编造，并说明公开数据源与「汇率仅供参考」；工具卡中文活动标题：查询当前时间 / 查询地区信息 / 查询实时天气 / 操作计数器 / 换算计量单位 / 换算货币汇率 / 计算算术表达式 |
| 工具 schema 瘦身与测试适配 | `v3/editor/capabilities/utility.js`、`tests/v3/contracts.test.mjs`、`tests/v3/model.test.mjs`、`tests/v3/utility.test.mjs`、`package.json` | 压缩 7 个工具描述与参数说明，工具 schema 总估算约 5310 tokens（utility 1707 tokens），系统提示约 3800 tokens；能力总数断言 25→32 并补充 7 个工具名；model 测试模拟模型 `contextWindow` 由 16384 调到 32768，避免 16k 窗口被工具 schema + 系统提示 + 输出预算挡住；新增 `utility.test.mjs` 20 项（含主服务超时回退）并加入 `test:v3` |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 144/144（utility 20/20）通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2650180 B（sha256 前缀 `7dbf8d62742870df…`，buildId `2650180-1797763515489`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R34_备份_20261220-183000`（修改前的 `types.js`、`errors.js`、`permissions.js`、`registry.js`、`capabilities/index.js`、`systemPrompt.js`、`v3/index.js`、`agentActivity.js`、`README.md`、`package.json`、`skyeditor-agent.js`；`utility*.js` 与 `utility.test.mjs` 为 R34 新增文件；`tests/v3/contracts.test.mjs` 与 `tests/v3/model.test.mjs` 为测试断言适配，未纳入 R34 备份目录）。日志：`r34-utility-unit.log`（20/20）、`r34-unit.log`（43/43）、`r34-v3-unit.log`（144/144）、`r34-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r34-utility.mjs`（日志 `audit-r34-utility.log`，**17 PASS / 0 FAIL**；截图 `r34-utility-chat-dark.png` / `r34-utility-counter-turn2-dark.png`）：
  - 通过真实 Agent UI 发送消息（mock 模型返回 7 个 `utility__*` 工具调用），模型请求体 `tools` 共 32 个且包含全部 7 个 `utility__*`，系统消息包含「基础工具（utility.*，不依赖编辑器项目）」段与 7 个工具名；7 个工具结果全部回填 `ok=true`；
  - 实测结果：`getTime` 常州 → `Asia/Shanghai` / `UTC+08:00` / 2026-12-20 星期日；`convertUnit` 5 km = 5000 m；`calculate` (12+8)*3 = 60；`counter` increment 写入 `localStorage['sky-agent-counters-v1']` 为 1；`getRegion` 常州→常州市（江苏，中国，31.77359, 119.95401）；`getWeather` 常州实时晴 0.5°C / 湿度 61% / 西北风 + 当日预报；`convertCurrency` 100 CNY ≈ 14.8954 USD（open.er-api.com，2026-12-20 汇率）；
  - 界面显示 7 张工具卡，中文标题齐全、全部 `done` 无失败卡，无错误条，最终回复正常；第二轮同会话再对计数器 +2，结果 value 3 / previous 1 / persisted true，工具卡累计 8 张，验证跨轮 localStorage 持久化；无未捕获异常（宿主 Scratch 原有 React Intl / propType warning 不计入）。
- 限制说明：天气、地区、汇率依赖公开免密钥服务（Open-Meteo / open.er-api.com / api.frankfurter.dev），断网或上游故障返回 `E_UPSTREAM_UNAVAILABLE` 并在 `error.details.attempts`（汇率）保留两次尝试原因；离线能力（时间时区别名、单位换算、算术、计数器）不受影响。
- 回归：R32（信息流首页 / 新建会话 / 默认启动页）与 R33（右侧工具侧栏）UI 代码本轮未改动；基础测试 43/43、v3 测试 144/144 通过。

## R35：对话模式选择器移到输入框上方、工作区项目选择器右侧（对齐 DSH 图2）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 顶部布局调整 | `ui/v4/Composer.jsx` | 将「对话模式」`span.sag-mode-wrap` 从输入框底栏 `.sag-composer-bar` 移到输入框上方顶行 `.sag-composer-top`，紧跟工作区项目选择器 `span.sag-proj-wrap` 之后（绑定 Scratch 项目状态提示仍排在其后）；底栏保留 `+` 上传 / 权限模式 / 模型配置 / 发送，模式开关、默认/创造两项菜单、菜单互斥、Esc 关闭与持久化逻辑均未改动 |
| 顶部模式 chip 样式 | `ui/v4/theme.css` | `.sag-composer-top .sag-mode-chip`：高 32px（与工作区 chip 同高）、左右内边距 10/9px、gap 7px、圆角 10px、字号 13px / 600、无边框、纯透明背景（hover / 展开时为 `--sag-bg-hover`）、无渐变；与工作区 chip 相邻间距 8px、同一水平中线；菜单仍为 190px 宽、圆角 14、纯色 `--sag-bg-input`，在 chip 上方展开 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 144/144 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2650856 B（sha256 前缀 `dc472a14c9cd235e…`，buildId `2650856-1797763685863`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R35_备份_20261220-184713`（修改前的 `Composer.jsx`、`theme.css`、`README.md`、`skyeditor-agent.js`）。日志：`r35-unit.log`（43/43）、`r35-v3-unit.log`（144/144）、`r35-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r35-mode-top.mjs`（日志 `audit-r35-mode-top.log`，**17 PASS / 0 FAIL**；截图 `r35-hero-mode-top-dark.png` / `r35-mode-menu-top-dark.png` / `r35-hero-creator-top-dark.png` / `r35-chat-mode-top-dark.png` / `r35-chat-mode-top-light.png`）：
  - 新建会话页（工作区「秦始皇计划」）与对话页、浅色模式下：模式 chip 都在 `.sag-composer-top` 中、位于工作区 chip 右侧同一行（实测间距 8px、垂直中心一致、`y` 同高、底边在输入框顶部以上），`sag-composer-bar` 与 `sag-composer-box` 内均无模式 chip；
  - 顶部 DOM 顺序 `sag-proj-wrap → sag-mode-wrap`，testid 顺序 `sag-workspace-chip → sag-mode-chip`；底栏 testid 为 `sag-upload / sag-permission-chip / sag-model-chip / sag-model-reasoning-badge / sag-send`；
  - 实测样式：模式 chip 高 32px、圆角 10px、字号 13px、字重 600、边框透明、背景透明、`background-image: none`，与工作区 chip 同高；深浅色均保持中性纯色；
  - 点击顶部模式 chip 菜单展开（仅「默认模式 / 创造模式」，默认模式选中，在 chip 上方，纯色无渐变）；与工作区项目菜单互斥；选择创造模式后 chip / 根节点 `data-chat-mode` / 会话请求系统提示均同步为 creator；发送消息进入对话页后位置与样式不变；无未捕获异常（宿主 Scratch 原有 React Intl / propType warning 不计入）。
- 回归：R32（信息流首页 / 新建会话 / 默认启动页）22 PASS、R33（右侧工具侧栏）16 PASS、R34（基础工具）ALL PASS。旧脚本 `audit-r28-chat-mode.mjs` 与 `audit-r29-model-config.mjs` 中「发送请求」断言因 R32 起新建会话草稿必须先选择归属工作区项目而无法发出请求（脚本未选择项目，属脚本过时，非本轮 UI 回归）；R28 的菜单两项 / 切换 / 持久化 / 互斥等界面断言仍通过，R29 的模型 chip / 主面板 / 子面板断言仍通过。

## R36：取消账号授权后 Agent 页面改用默认头像与默认用户名称

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 账号展示隔离 | `ui/v4/agentAccount.js` | 仅在「编辑器已登录创客次元且当前账号已授权（`loggedIn && granted`）」时向 UI 暴露 `displayName / initial / avatar` 并返回 `authorized: true`；未授权或取消授权后这三项均为空字符串。授权校验、授权确认弹窗所需的 `consentProfile`、凭证获取与编辑器登录态保持不变 |
| 左下角账号区（展开 + 折叠） | `ui/v4/Sidebar.jsx` | `AccountControl` 新增 `showIdentity = loggedIn && granted`：仅已授权时显示创客次元头像与名称；已登录但未授权 / 取消授权时显示默认用户图标（`Icon name="user"`）与文案「默认用户」，悬停 / aria-label 同步为「默认用户 · 账号菜单」；展开态账号区与折叠 Rail 共用同一实现；账号菜单在取消授权后回到「授权使用账号」分支 |
| 设置 - 账号与余额卡片 | `ui/v4/SettingsDialog.jsx` | 未授权 / 取消授权时账号卡片使用默认用户图标与「默认用户」名称，保留副标题「尚未授权 Agent 使用账号资料」与「授权使用账号」按钮；已授权时仍显示真实头像、名称与「取消授权」 |
| 首页 / 新建会话欢迎语 | `ui/v4/AgentApp.jsx` | 移除直接使用 `accountDisplayName(account.profile)` 的逻辑：已授权时沿用账号显示名 → `currentUserName()` →「默认用户」兜底；已登录但未授权 / 取消授权时统一使用「默认用户」，未登录时不带名字；不再回退读取宿主云账号里的创客次元昵称 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 144/144 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2651078 B（sha256 前缀 `d34c852a6e0efdee…`，buildId `2651078-1797764155953`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R36_备份_20261220-185442`（修改前的 `agentAccount.js`、`Sidebar.jsx`、`SettingsDialog.jsx`、`AgentApp.jsx`、`README.md`、`skyeditor-agent.js`）。日志：`r36-unit.log`（43/43）、`r36-v3-unit.log`（144/144）、`r36-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r36-account-default.mjs`（日志 `audit-r36-account-default.log`，**14 PASS / 0 FAIL**；截图 `r36-01-authorized-dark.png` / `r36-02-revoked-dark.png` / `r36-03-revoked-menu-dark.png` / `r36-04-home-default-dark.png` / `r36-05-settings-revoked-dark.png` / `r36-06-consent-reauth-dark.png` / `r36-07-settings-reauthorized-dark.png` / `r36-08-reauthorized-dark.png` / `r36-09-revoked-light.png`）：
  - 已授权状态下左下角仍显示创客次元头像、昵称「创客小星」与「账号已授权 / 取消授权」菜单项；
  - 点击「取消授权」后：清理 `sky-agent-account-grant-v1`，但保留编辑器 `skyeditor:accounts:v1` 中的创客次元登录态与 token；左下角改为默认用户图标（无 `<img>`）+「默认用户」，title / aria-label 同步；整个 `.sag-root` 内不出现「创客小星」「creator_star」及创客次元头像，且不会自动再次弹出授权确认；
  - 取消授权后的账号菜单显示「授权使用账号」，隐藏「账号已授权 / 取消授权」；首页欢迎语为「晚上好！欢迎回来，默认用户！」，折叠 Rail 账号区 title 为「默认用户」且为默认图标；
  - 设置账号卡片显示默认图标 +「默认用户」+「尚未授权 Agent 使用账号资料」+「授权使用账号」按钮，无取消授权按钮；
  - 点击「授权使用账号」仍弹出授权确认并展示真实创客次元头像与名称供用户确认；点击「允许授权」后恢复真实头像 / 名称与「已授权 Agent 使用账号资料」，授权记录绑定 `u-audit`；再次取消授权并切换浅色主题后仍为默认头像与「默认用户」；无未捕获运行时异常（宿主 Scratch 原有 React Intl / propType warning 不计入）。
- 说明：旧 R8.3 验收脚本 `audit-account.mjs` 中「取消授权后左下角仍显示编辑器当前账号与头像」的断言与 R36 新需求相反，已由本轮的 R36 验收脚本取代；授权写入 / 取消授权清理 grant / 保留编辑器登录态 / 菜单分支等其余行为仍一致。
- 回归：R32（首页信息流 / 新建会话 / 默认启动页）22 PASS、R35（对话模式位于工作区右侧）17 PASS，日志 `audit-r32-home-feed.r36reg.log` / `audit-r35-mode-top.r36reg.log`。

## R37：恢复 Agent 右侧工具侧栏非线性展开 / 折叠动效（可中途打断）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 右侧栏宽度动画状态 | `ui/v4/RightPanel.jsx` | 新增 `entered` 状态：面板打开后经两帧 `requestAnimationFrame` 加 `.is-open`，确保首次挂载从 0 宽度开始过渡；关闭时由父级保持挂载并以 `.is-leaving` 驱动收起；`open=false` 时重置 `entered`；`<aside>` 内新增 `.sag-right-inner` 包裹全部内容，使外层宽度变化期间内层保持完整目标宽度，内容不被挤压重排；保留子页 / 工具列表逻辑不变 |
| 收起卸载时序与打断 | `ui/v4/AgentApp.jsx` | `toggleAttPanel` 收起后的卸载延迟由 190ms 调整为 300ms，与 CSS 收起时长 260ms 对齐并留余量；关闭途中再次点击可取消收起并平滑反向展开 |
| 非线性展开 / 折叠样式 | `ui/v4/theme.css` | `.sag-right.sag-right--tools` 外层宽度在 `0 ↔ clamp(348px, 31vw, 415px)` 间过渡：展开 320ms `cubic-bezier(0.22, 1, 0.36, 1)`（ease-out-quint 风格），收起 260ms `cubic-bezier(0.4, 0, 0.2, 1)`（ease-in-out）；外层保留主题背景与 `border-left-color`（`border-left-width: 0` 不占位），`overflow: hidden`、`animation: none` 覆盖旧入场动画；`.sag-right-inner` 固定宽度 `var(--sag-right-w)`、保留背景与 1px 左边框（暗色 `#232325`），内层 opacity `0→1`（200ms ease）+ `translateX(14px)→0`（320ms 同曲线），收起时 opacity→0（160ms）+ `translateX(10px)`（200ms）；保留 `prefers-reduced-motion` 全局降级；旧 `.sag-right` 规则仍供 legacy V3ChatPage 复用，未受影响 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 144/144 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2653290 B（sha256 前缀 `9c4c5948de0ec8dc…`，buildId `2653290-1797764942325`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R37_备份_20261220-190057`（修改前的 `RightPanel.jsx`、`AgentApp.jsx`、`theme.css`、`README.md`、`skyeditor-agent.js`）。日志：`r37-unit.log`（43/43）、`r37-v3-unit.log`（144/144）、`r37-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r37-right-panel-anim.mjs`（日志 `audit-r37-right-panel-anim.log`，**ALL PASS / 12 PASS**；截图 `r37-panel-open-dark.png` / `r37-panel-opening-mid-dark.png` / `r37-panel-closing-mid-dark.png` / `r37-panel-open-light.png`）：
  - 1440 viewport 下右侧栏目标宽度 415px；展开 320ms 曲线实测 1/4 时间进度 0.781、1/2 时间进度 0.967，收起 260ms 曲线实测 1/4 时间进度 0.121、1/2 时间进度 0.702，确认非线性缓动生效；动画期间 `.sag-right-inner` 宽度恒为 415px（内容不挤压），主区域宽度 885 → 470 同步变化；
  - 收起完成（`is-leaving`）后外层宽 0、约 300ms 后卸载；展开中途（92.88px）点击收起直接反向到 0，收起中途（约 310px）点击取消平滑回到 415px，确认可中途打断 / 反向；
  - 浅色主题背景 `rgb(247, 247, 245)`、深色背景 `rgb(21, 21, 23)`，纯色无渐变；无未捕获运行时异常。
- 回归：R33（右侧工具侧栏四卡片 / 工具子页 / 深浅色）重新运行 **ALL PASS**，日志 `audit-r33-right-tools.r37reg.log`；R37 仅改动右侧栏动效相关文件，未改动账号授权、首页信息流与对话模式逻辑。

## R38：当前模型未启用推理等级时，输入框右下角不显示推理等级功能

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 推理等级显示条件 | `ui/v4/Composer.jsx` | `reasoningDisplay` 仅在 `hasReasoningLevels`（当前默认模型 `reasoning.enabled === true` 且解析出有效档位）时计算；模型未配置 `reasoning` 或 `reasoning.enabled === false` 时不再回退显示 `Off / High`（由旧 `deepThink` 状态推导的假档位已移除） |
| 输入框按钮徽标 | `ui/v4/Composer.jsx` | 模型配置按钮 `sag-model-chip` 内的 `.sag-model-effort`（`sag-model-reasoning-badge`）改为条件渲染：仅启用推理等级时显示 `Low / High / Off` 档位；未启用时按钮只显示模型名与下拉箭头 |
| 模型菜单与子面板 | `ui/v4/Composer.jsx` | 主面板「推理等级」行 `sag-model-row-reasoning` 仅在启用推理等级时渲染（未启用时主菜单只保留「模型」「智能搜索」两行）；推理等级子面板只包含已配置档位与 `Off`，移除旧 `deepThink` 的 `Off / High` 回退分支；新增 effect：当模型切换为未启用推理等级时，若菜单停留在 `reasoning` 视图则自动回到 `root`；切换模型 / 发送请求的推理等级解析逻辑（`reasoningPrefs.js`、`useV3Sessions.js`）未改动 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 144/144 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2652386 B（sha256 前缀 `98cd5b46812e5eca…`，buildId `2652386-1797765157455`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R38_备份_20261220-191134`（修改前的 `Composer.jsx`、`README.md`、`skyeditor-agent.js`）。日志：`r38-unit.log`（43/43）、`r38-v3-unit.log`（144/144）、`r38-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r38-reasoning-visibility.mjs`（日志 `audit-r38-reasoning-visibility.log`，**ALL PASS / 10 PASS**；截图 `r38-newchat-free-menu-dark.png` / `r38-enabled-model-menu-dark.png` / `r38-free-after-switch-dark.png` / `r38-chat-free-menu-light.png` / `r38-chat-enabled-light.png`）：
  - 新建会话页默认免费模型（未配置 `reasoning`）：模型按钮文本仅 `DeepSeek-Free`，无 `sag-model-reasoning-badge` 节点、无 `Off / High / Low`；展开主菜单仅「模型」「智能搜索」两行，无「推理等级」行且菜单内不出现推理档位文案；
  - 切换到显式关闭推理等级（`reasoning: {enabled:false, levels:[low,high]}`）的模型：同样无徽标、无推理等级菜单项；
  - 切换到已启用推理等级的模型：按钮恢复 `DeepSeek-V3 High` 徽标，主菜单恢复三行且「推理等级」显示 `High`，子面板 `Low / High(选中) / Off` 完整；选择 `Low` 后徽标与 `data-reasoning-level` 同步为 `low`；
  - 从已启用模型切回免费模型：徽标立即消失、`data-reasoning-level` 回到 `off`，主菜单恢复两行且无「推理等级」；
  - 对话页（非 hero 输入框）与浅色主题下同样不显示推理等级功能；对话页切回已启用模型时恢复该模型记忆的 `Low` 徽标与三行菜单；无未捕获运行时异常 / Agent 相关 console error。
- 回归：R35（对话模式位于工作区右侧）**ALL PASS**，日志 `audit-r35-mode-top.r38reg.log`；R29（模型配置按钮 / 菜单 / 推理等级子面板 / 持久化）界面类 11 项全 PASS，仅「发送请求」1 项仍因 R32 起新建会话需先选择工作区项目而失败（旧脚本未选项目，属已知脚本过时，非本轮回归），日志 `audit-r29-model-config.r38reg.log`。

## R39：功能卡片宽度修复 / 「在 XXX 中打开」移至右下角 / 提示词单一目标 / 功能索引增强

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 卡片内容全宽 | `ui/v4/theme.css` | `.sag-feature-item--direct` 改为 `align-items: stretch; width: 100%`；`.sag-feature-control-wrap` / `.sag-feature-control-host` / `.sag-feature-control-slot` 全部 `display: flex; flex-direction: column; align-items: stretch; width: 100%; max-width: 100%; min-width: 0`，让真实控件（语言下拉、主题预设卡、主题色下拉）撑满卡片内宽；`window-shell / window-settings` 不再被压缩；新增/修正旧 `.sag-skycard-item--direct .sag-feature-control-wrap` 规则保持兼容 |
| 打开入口移到右下角 | `ui/v4/theme.css` | `.sag-feature-openin-row` 改为 `justify-content: flex-end; align-self: flex-end; width: 100%; align-items: center; margin-top: 4px`；`.sag-feature-unsupported` 改纵向 flex，其 `.sag-feature-openin` 同样 `align-self: flex-end`；卡片「在 设置 / 菜单栏 中打开」统一位于控件右下角（右对齐且在控件下方），不再在左下角 |
| 间接按钮文案 | `ui/v4/FeatureCard.jsx` | `IndirectFeatureItem` 按钮文本由固定「执行」改为 `busy ? '执行中…' : ((meta && meta.actionLabel) || '执行')`；新增设置快捷入口 `actionLabel: '打开'` 正确显示「打开」 |
| 系统提示词单一目标 | `v3/context/systemPrompt.js` | `DEFAULT_SKYCARD_RULES` 增加「单一目标默认原则」：除非用户明确要求多个，`features` 必须且只能包含 1 个最匹配 action id；禁止为覆盖不确定性输出多个候选 / 相似 / 备选按钮，禁止一条回答输出多张卡片或同功能重复；`query` 只填 1–3 个核心名词，结果按相关度取最匹配 1 条；`total === 0` 最多换一个更短同义词重查一次，仍无结果或无法判断主次时只用简短文字说明/追问，不输出猜测性 skycard；保留旧单测依赖的「在 设置 / 菜单栏 中打开」、`不要传 title/description/label/options/value/style`、JSON 示例等字符串 |
| 编辑器能力描述 | `v3/editor/capabilities/editor.js` | 更新 `editor.listActions` 与 `editor.openSettings` 的工具描述：查询词 1–3 核心名词、按相关度优先单条；列出设置全部可用 tab（account / about / advanced / desktop / language / keyboard / theme / layout / wallpaper / font / loading / sky-appearance / advanced-features / cloud-server）与 anchor 示例（theme-accent / layout-startup-page / layout-window-buttons） |
| 功能索引增强（宿主） | `scratch-gui/src/lib/sky-editor-api.js` | 搜索归一化 + 口语停用词 + 原始词优先 / 清理词重试 + 中文二元组兜底 + 相关度评分；修复「设置窗口」清理时被二次拆成「入口」导致误命中全部功能入口的问题（占位符保护）；同名标题优先（如「主题色 / 字体 / 快捷键」只返回同名动作）与强命中裁剪弱模糊候选；`toSnapshot` 增加 `settings.label` 与 `actionLabel`；新增 15 个设置页 / 设置项快捷入口：`settings.page.theme`、`settings.page.layout`、`settings.layout.startupPage`、`settings.layout.windowButtonStyle`、`settings.theme.wallpaper`、`settings.theme.font`、`settings.theme.loading`、`settings.theme.skyAppearance`、`settings.general.advanced`、`settings.desktop`、`settings.keyboard`、`settings.account`、`settings.about`、`settings.cloudServer`、`settings.advancedFeatures.page`；这些动作 `actionLabel: '打开'`，调用派发 `sky-open-settings` 的 `{tab, anchor}` 并返回已打开提示；扩充既有动作 keywords（中文口语 / 同义词 / 英文） |
| 设置定位锚点 | `scratch-gui/src/Theme/sky-editor/components/settings-window/layout-tab.jsx` | 默认启动页 SectionHeader 加 `data-settings-anchor="layout-startup-page"`；窗口按钮样式 SectionHeader 加 `data-settings-anchor="layout-window-buttons"`，供新索引动作打开设置后精准滚动高亮 |
| 测试 | `tests/v3/editor.test.mjs`、`tests/v3/ui.test.mjs` | 追加 R39 提示词断言（单一目标默认原则、只能 1 个 action id、禁止多候选猜测等） |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 144/144 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2,655,808 B（sha256 前缀 `6c6b78350aba9a28…`，buildId `2655808-1797765911108`）；宿主 `sky-editor-api.js` / `layout-tab.jsx` 经用户本地 webpack-dev-server 实时编译并完成无头验收 |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R39_备份_20261220-192104`（修改前的 `theme.css`、`FeatureCard.jsx`、`systemPrompt.js`、`editor.js`、`layout-tab.jsx`、`sky-editor-api.js`、`README.md`、`skyeditor-agent.js`）。日志：`r39-unit.log`（43/43）、`r39-v3-unit.log`（144/144）、`r39-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r39-cards-index.mjs`（日志 `audit-r39-cards-index.log`，**ALL PASS / 11 PASS**；截图 `r39-cards-dark.png` / `r39-theme-card-dark.png` / `r39-theme-card-light.png` / `r39-cards-light.png`）：
  - 语言卡片：card 内宽 754px；item / wrap / slot / 真实控件 / language-dropdown / dropdown-button / section header 全部 754px，section divider 669.7px 填满剩余宽度（对比修复前用户截图的窄条下拉）；「在 设置 中打开」按钮右边缘 = wrap 右边缘 1245.5px，且位于控件下方（右下角，非左下角）；
  - 界面主题预设卡片：4 张主题卡等宽 181px（4×181 + 间距 = 754px），行宽 = 行 `scrollWidth` = 行 `clientWidth` = 754px，无溢出 / 不挤压；主题色下拉控件与下拉按钮同样 754px 全宽；三张卡片的「在 设置 中打开」均在右下角；
  - 新增设置快捷入口「默认启动页」以间接按钮渲染，按钮文案为「打开」（非「执行」）；点击后派发 `sky-open-settings {tab:'layout', anchor:'layout-startup-page'}`，设置窗口内 `[data-settings-anchor="layout-startup-page"]` 可见（宽 684px）；点击语言卡片「在 设置 中打开」派发 `{tab:'language', anchor:'language'}` 且语言锚点可见；
  - 功能索引 20 个口语化 / 同义词 / 精确查询全部命中唯一预期目标（如「语言设置在哪里」→ `settings.language.locale`、「默认启动页在哪设置」→ `settings.layout.startupPage`、「深色模式」→ `settings.theme.guiMode`、「主题色」→ `settings.theme.accent`、「打开设置 / 设置 / 设置窗口怎么打开」→ `editor.openSettings`、「如何让窗口按钮变成 Mac 风格」→ `settings.layout.windowButtonStyle`、「怎么关闭菜单栏主题色」→ `settings.theme.menuBar`、「打开主题设置」→ `settings.page.theme`、「版本号」→ `settings.about` 等）；动作总数 35，分类「设置」匹配 29 个 `settings.*`，分类「外观」匹配 19 个（主题 / 布局）并带 `actionLabel: '打开'`、`settings.tab / label / anchor` 元数据；
  - 无 Agent 未捕获异常 / Agent 相关 console error（宿主 Scratch 既有 warning 不计入）。
- 说明：ESLint 全量规则对该项目既有文件本就不通过（`layout-tab.jsx`、`sky-editor-api.js` 存在大量历史缩进 / 行宽 / JSDoc 规则报错），本轮以 webpack-dev-server 实时编译成功 + 无头浏览器验收 + Agent 单测为准；未做范围外格式重构。用户本地 `http://localhost:8601/editor.html?fps=60` 服务（PID 20620）全程未终止 / 重启。

## R40：Agent 深度思考 UI 重构 / 消除空思考框 / 卡片即终态

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 思考展示分组 | `ui/v4/thinkingView.js`、`ui/v4/ChatThread.jsx` | 新增纯函数 `assignThinkModes` / `hasReasoningText` / `formatDeepThinkTitle`：每条用户请求（两条 user 消息之间）只在顶部首个有内容的思考分配唯一 `deep`「深度思考」；同轮后续步骤的思考分配 `inline`，统一只显示「思考」且不带时间；无实际内容（空串 / 纯空白 / 仅 thinkingActive 尚无 delta）的 reasoning 不渲染任何思考框（修复空深度思考框） |
| 顶部深度思考 UI | `ui/v4/ChatThread.jsx`、`ui/v4/theme.css` | `ThinkingFold` 改为扁平标题 + 分割线（无外框背景，中性纯色）：进行中「深度思考 已思考 X时X分X秒」+ 转圈、默认展开并 250ms 实时计时；完成后折叠为「已完成 用时 X时X分X秒」，默认折叠，点击整行展开/收起；`InlineThought` 显示正文中的「思考」行 + 细分割线，无时间，完成后默认折叠可点击展开 |
| 历史与持久化 | `v3/storage/sessionStore.js`、`v3/runtime/agentRuntime.js`、`ui/v4/useV3Sessions.js` | 运行时记录每步思考耗时 `thinkMs` 并随 assistant 消息持久化；`sessionToChatView` 保留仅含 reasoning 的工具调用步骤（不再因 content 为空丢失思考片段）；会话恢复/分支转换保留 reasoning 与 thinkMs，历史恢复后顶部仍显示「已完成 用时 X秒」 |
| 卡片即终态（运行时） | `v3/ui/skyCardSyntax.js`、`v3/runtime/agentRuntime.js` | 新增 `findSkyCardTerminalIndex` / `hasCompleteSkyCard` / `trimTextAfterSkyCard` / `clipSkyCardSegments`；流式文本出现完整闭合 skycard 后：截断同一分片内卡片后的尾随文本、不再读取后续分片或执行同流工具调用、直接结束本轮；`ui.render` 输出 `feature-card` 后同样停止后续步骤；普通文本与未闭合卡片不受影响 |
| 卡片终态（渲染层） | `ui/v4/ChatThread.jsx` | `AssistantMessage` 用 `clipSkyCardSegments` 只渲染到最后一张完整卡片，忽略卡片后的尾随文本段；复制/操作栏文本同样只取卡片前可见文本；卡片前简短说明保留 |
| 提示词与工具描述 | `v3/context/systemPrompt.js`、`v3/editor/capabilities/editor.js` | `DEFAULT_OUTPUT` 增加精简要求（不写“我找到了”“还有其他需要吗”等客套话/追问，输出功能卡片后立即停止）；`DEFAULT_SKYCARD_RULES` 增加「卡片即最终回答」：卡片前最多 1 句极简说明，skycard 结束后禁止追加任何文字/总结/追问/思考或继续调用工具；`editor.listActions` 描述同步强化终态停止；保留 R39 单一目标、禁止多候选猜测等全部规则与断言 |
| 测试 | `tests/v3/editor.test.mjs`、`tests/v3/ui.test.mjs`、`tests/v3/tool-loop.test.mjs`、`tests/v3/session.test.mjs` | 新增 R40 断言：提示词精简/卡片终态、skycard 截断与未闭合兼容、思考模式分配与标题格式、runtime 尾随截断/不再请求/不执行卡片后工具、thinkMs 持久化、仅 reasoning 步骤历史恢复；v3 测试由 144 增至 151 项，基础测试 43 项保持通过 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 151/151 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2,661,130 B（sha256 前缀 `d94226e31d280a37…`，buildId `2661130-1797767468476`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R40_备份_20261220-194459`（修改前的 `systemPrompt.js`、`agentRuntime.js`、`skyCardSyntax.js`、`editor.js`、`sessionStore.js`、`ChatThread.jsx`、`useV3Sessions.js`、`theme.css`、`README.md`、对应单测、`skyeditor-agent.js`，共 14 个文件）。日志：`r40-unit.log`（43/43）、`r40-v3-unit.log`（151/151）、`r40-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r40-thinking-cards.mjs`（日志 `audit-r40-thinking-cards.log`，**ALL PASS / 11 PASS**；截图 `r40-history-dark.png` / `r40-live-running-dark.png` / `r40-live-expanded-top-dark.png` / `r40-live-done-dark.png` / `r40-live-done-light.png`）：
  - 历史会话：两轮各自只在顶部出现一个「已完成 用时 2秒 / 5秒」深度思考，默认折叠、扁平无外框、带 1px 实线分割线；正文内多段思考只渲染一个「思考」行（无时间、默认折叠、带细分割线）；普通无思考回复不出现思考框；卡片后“我已找到/如果还有其他需要”尾随文本被丢弃，卡片前说明与 2 张功能卡片正常渲染；
  - 实时流式：发送后首段 reasoning 到达前 0 个思考框（无空框）；思考中顶部唯一「深度思考 已思考 X秒」+ 转圈 + 分割线，默认展开实时正文；模型第二步输出 skycard 并在同一分片附带“我已找到/还有什么需要”时，最终仅 1 个顶部「已完成 用时 2秒」+ 1 个「思考」+ 1 张卡片，卡片后无思考/尾随文本，`liveReq === 2`（不再发第三次请求、不执行卡片后工具）；
  - 点击顶部已完成行展开/收起顶部思考正文；点击「思考」行展开对应步骤思考正文（不显示时间）；深色与浅色主题均无未捕获运行时异常 / Agent 相关 console error。
- 说明：本轮仅修改 `skyeditor-agent` 内部文件并同步 `scratch-gui/static/skyeditor-agent.js`，未改动宿主其它文件、未破坏 Scratch 基础功能；用户本地服务 PID 20620 全程未终止 / 重启。

## R41：发送后立即显示顶部深度思考 / 流式输出速度优化

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 发送即显示顶部思考 | `ui/v4/thinkingView.js` | 新增 `isPendingThinking`：本轮首条 assistant 处于 `pending + thinkingActive + !reasoningDone` 且尚无 reasoning 文本时视为等待态；`assignThinkModes` 将其分配为 `deep`（顶部深度思考），后续步骤等待态不重复占顶部；本轮已有真实思考后仍按 R40 规则（首段 deep、后续 inline、空内容 none），无 reasoning 直接回答/结束时不保留空的完成思考框 |
| 顶部等待占位 UI | `ui/v4/ChatThread.jsx`、`ui/v4/theme.css` | `ThinkingFold` 支持 `active` 等待态：用户发送后立即显示「深度思考 已思考 X秒」+ 转圈 + 1px 分割线，正文区域显示轻量纯文本「正在思考…」（`data-waiting="true"`，`data-testid="sag-think-waiting"`），首段 reasoning 到达后替换为真实思考正文；等待态保持扁平无外框中性色风格；`AssistantMessage` 透传 `active={thinkingActive}` |
| 流式更新合帧 | `ui/v4/useV3Sessions.js` | 订阅 `sessionRunRegistry` 时将 `update` 事件同步 UI 的操作合并到 `requestAnimationFrame`（每帧最多一次，切会话/结束/卸载时清理），结束事件仍立即刷新最终态；`setRunningIds` 仅在 `start/end` 时更新，避免每个 token 触发整页重渲染拖慢输出；快速重分片流式内容不丢字 |
| 旧消息渲染隔离 | `ui/v4/ChatThread.jsx` | `AssistantMessage` 使用 `React.memo`，流式期间仅当前助手消息随内容更新重渲染，历史消息 / 已有卡片 / Markdown 不随每个分片重复渲染 |
| 逐字动画提速 | `ui/v4/primitives.jsx`、`ui/v4/theme.css` | `StreamMarkdown` 新字符入场延迟由 `14ms × 最多 220ms` 降为 `4ms × 最多 72ms`；`.sag-char--new` 动画由 `0.55s + blur(2px)` 改为纯透明度 `0.18s`，降低逐字渐显造成的视觉滞后与模糊滤镜重绘开销 |
| 测试 | `tests/v3/ui.test.mjs` | 新增 R41 单测：等待态判定、首条等待态分配 `deep`、后续等待态不重复、已有思考后 inline、无 reasoning 结束回归 `none`；v3 测试由 151 增至 152 项 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 152/152 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2,661,877 B（sha256 前缀 `b07b0924b14bd2a6…`，buildId `2661877-1797769042644`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R41_备份_20261220-201550`（修改前的 `thinkingView.js`、`ChatThread.jsx`、`theme.css`、`primitives.jsx`、`useV3Sessions.js`、`README.md`、`ui.test.mjs`、`skyeditor-agent.js`，共 8 个文件）。日志：`r41-unit.log`（43/43）、`r41-v3-unit.log`（152/152）、`r41-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r41-immediate-thinking-speed.mjs`（日志 `audit-r41-immediate-thinking-speed.log`，**ALL PASS / 14 PASS**；截图 `r41-live-waiting-dark.png` / `r41-live-reasoning-dark.png` / `r41-live-expanded-top-dark.png` / `r41-live-done-dark.png` / `r41-live-done-light.png` / `r41-no-reasoning-waiting-dark.png` / `r41-second-turn-done-dark.png`）：
  - 发送后 58ms 内即出现顶部 `sag-think[data-waiting="true"]`：标题「深度思考 已思考 0秒」+ 转圈 + 1px 实线分割线 + 透明背景 + 正文「正在思考…」，此时 `liveReq === 1` 且 mock 首段 reasoning 尚未到达（故意延迟 1700ms）；
  - 首段 reasoning 到达后切换为真实思考正文（`data-waiting="false"`、`title` 为「深度思考 已思考 1秒」）；完成后仍为顶部唯一「已完成 用时 3秒」折叠 + 正文「思考」折叠 + 1 张卡片，卡片后无尾随文本，`liveReq === 2`（不发第三次请求）；
  - 无 reasoning 模型：发送后同样立即显示等待态（延迟 77ms 内），首个正文分片到达后等待态消失且不留下空完成思考框；180+ 个高速分片（每 3ms 两字符）完成后正文 10/10 段 + `END` 完整、无第四次请求，`.sag-char--new` 动画时长为 `0.18s`、最大延迟 `≤72ms`；
  - R40 历史会话回归（顶部深度思考 / 正文「思考」无时间 / 卡片后尾随清理）与展开收起交互全部通过；无未捕获运行时异常 / Agent 相关 console error；
  - R39 卡片布局与功能索引回归 `ALL PASS`（日志 `audit-r39-cards-index.r41reg.log`）。
- 说明：流式验收使用 mock SSE 验证时序、合帧与渲染表现，不改变模型服务端本身生成速度；本轮未修改宿主其它文件、未破坏 Scratch 基础功能，用户本地服务 PID 20620 全程未终止 / 重启。

## R42：正文穿插「思考」与工具调用行同等待遇

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 穿插思考状态化 | `ui/v4/ChatThread.jsx` | `InlineThought` 容器增加 `data-state="running\|done"`；标题行从左到右为状态图标区（进行中 `sag-spin` 转圈，完成 `sag-thought-check` 勾选 + 标题「思考」+ 状态文字「思考中…」/「完成」）+ 右侧 `chevronRight` 展开图标，整行按钮 `aria-expanded` 控制展开/折叠；保留运行中默认展开、完成后默认折叠及正文无时间规则 |
| 样式对齐工具行 | `ui/v4/theme.css` | 重写 `.sag-thought*`：去掉底部细分隔线，标题行字号 12.5px、padding 4px 0、字重 500、状态图标 14×14、状态文字 11.5px、箭头与工具行一致的尺寸/颜色/位置；展开正文改为与工具详情一致的左侧 2px 竖线缩进（`margin: 2px 0 8px 20px; padding-left: 10px`），正文 12px；未改动 `.sag-tool*` 及 ToolCard |
| 测试 / 构建 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 152/152；`npm run build:sync` 生成 `skyeditor-agent.js` 2,663,276 B（sha256 前缀 `ca044d837c20d6ca…`，buildId `2663276-1797769322476`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R42_备份_20261220-202107`（修改前的 `ChatThread.jsx`、`theme.css`、`README.md`、`tests/v3/ui.test.mjs`、`skyeditor-agent.js`，共 5 个文件）。日志：`r42-unit.log`（43/43）、`r42-v3-unit.log`（152/152）、`r42-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r42-inline-thought.mjs`（日志 `audit-r42-inline-thought.log`，**ALL PASS / 16 PASS**；截图 `r42-inline-running-dark.png` / `r42-inline-done-dark.png` / `r42-inline-done-light.png`）：
  - 历史会话穿插「思考」：完成后左侧勾选 + 标题「思考」+ 状态文字「完成」+ 右侧展开箭头，默认折叠、无底部分割线（0px）、不显示时间；展开后显示该步骤思考正文，左侧 2px 竖线与 20px/10px 缩进与工具详情一致，箭头旋转；
  - 实时流式：第二段思考运行中左侧转圈、无勾选、有展开箭头、状态文字「思考中…」、无底部分割线，默认展开；完成后切换为勾选 +「完成」+ 箭头并默认折叠；穿插思考行与工具调用行的字号（12.5px）、padding（4px 0px）、底边框（0px）、标题字重（500）、状态图标尺寸（14×14）、状态文字字号（11.5px）与状态颜色完全一致；
  - R40/R41 回归：顶部唯一「已完成 用时 3秒」计时折叠、发送后 58ms 等待态、点击顶部展开/折叠、无 reasoning 模型立即等待态且无空思考框、高速分片正文完整（10/10 段 + END）、卡片终态后无思考/尾随文本且 `liveReq === 2` 均通过；无未捕获运行时异常 / Agent 相关 console error。
- 说明：本轮仅修改 `skyeditor-agent` 内部文件并同步 `scratch-gui/static/skyeditor-agent.js`，未改动宿主其它文件、未破坏 Scratch 基础功能；用户本地服务 PID 20620 全程未终止 / 重启。

## R43：回答操作行「用量」按钮默认不高亮 / 悬停高亮 / 点击展开详情 / 文字居中

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 点击展开与关闭逻辑 | `ui/v4/primitives.jsx` | `AnswerActions` 新增 `usageOpen` 状态：按钮 `aria-haspopup` / `aria-expanded` 同步展开态并添加 `.is-open`；仅点击按钮切换展开，点击外部（`pointerdown` 捕获）或按 `Esc` 关闭；`onMouseEnter` 仅保留浮层上下方向预判，不再触发展开 |
| 按钮默认/悬停/展开样式 | `ui/v4/theme.css` | 将回答操作行的 `.sag-usage-pill` 规则限定到 `.sag-answer-actions .sag-usage-pill`，修复与 R15 用量详情页筛选控件 `.sag-usage-pill` 的类名冲突（此前被后置规则覆盖为 34px 高、`padding: 0 4px 0 12px`，导致按钮偏高且文字位置偏移）；默认背景/边框透明、与操作行图标同色 26px 高，悬停时 `--sag-bg-hover` 高亮并变 `--sag-fg-2`，展开时 `--sag-bg-active` + `--sag-line` 边框；左右内边距对称 10px、文字与图标垂直居中；移除深色硬编码按钮背景 |
| 详情浮层仅点击显示 | `ui/v4/theme.css` | `.sag-usage-pop` 默认 `visibility: hidden; opacity: 0; pointer-events: none`；仅 `.sag-usage-wrap.is-open .sag-usage-pop` 显示并可交互；移除 `:hover` / `:focus-within` 自动展开规则，保留上方空间不足时 `is-down` 向下展开 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 152/152 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2,663,976 B（sha256 前缀 `5bf25dc9448c8c81…`，buildId `2663976-1797770315535`） |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R43_备份_20261220-203739`（修改前的 `primitives.jsx`、`theme.css`、`README.md`、`dist/skyeditor-agent.js`、`scratch-gui/static/skyeditor-agent.js`）。日志：`r43-unit.log`（43/43）、`r43-v3-unit.log`（152/152）、`r43-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r43-usage-button.mjs`（日志 `audit-r43-usage-button.log`，**ALL PASS / 12 PASS**；截图 `r43-usage-default-dark.png` / `r43-usage-hover-dark.png` / `r43-usage-open-dark.png` / `r43-usage-default-light.png` / `r43-usage-hover-light.png` / `r43-usage-open-light.png`）：
  - 深色与浅色默认态：用量按钮背景/边框透明（`rgba(0,0,0,0)`）、26px 高、左右 padding 10px、圆角 8px、12px 字号，详情浮层 `visibility: hidden` / `opacity: 0` / `pointer-events: none`；图标/文字中心与按钮中心的偏差均为 0px，左右留白差 0px，与操作行图标按钮垂直中心偏差 0px；
  - 悬停态：按钮高亮为 `--sag-bg-hover`（深色 `rgb(36,36,36)` / 浅色 `rgb(238,236,232)`），文字变 `--sag-fg-2`，详情浮层仍保持隐藏；
  - 点击态：展开 340px 宽详情浮层并显示「本轮用量 9,400 tok / 提供方 模型 comp/deepseek-v3 / 缓存命中 11.1% / 未缓存输入 8,000 tok / 缓存读取 1,000 tok / 输出 400 tok」，浮层完整位于视口内；再次点击、点击外部或按 Esc 均可关闭；深色/浅色均无 Agent 自身未捕获异常或相关 console error。
- 说明：本轮仅修改 `skyeditor-agent` 内部文件并同步 `scratch-gui/static/skyeditor-agent.js`，未改动宿主其它文件、未破坏 Scratch 基础功能；用户本地服务 PID 20620 全程未终止 / 重启。

## R44：会话底部三段式状态栏（轮/步·tok/s ｜ 总 tok·缓存命中% ｜ 上下文%）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 会话统计内核 | `v3/shared/sessionStats.js`（新增）、`v3/runtime/agentRuntime.js` | 新增会话级统计结构与规范化（`modelMs` / `toolMs` / `ttftMsTotal` / `ttftCount` / `genMs` / `genTokens` / `context`）；runtime 每步模型流记录模型耗时、首个输出分片（TTFT）与首尾输出间隔，工具执行记录工具耗时；`stepUsage.inputTokens` 到达后按 system / tools / messages 估算比例校正上下文构成与已用 token；`session.stats` 随会话持久化，`done` 事件附带 `stats` |
| 持久化兼容 | `v3/storage/sessionStore.js` | `serializeSession` / `normalizeStoredSession` / `toKernelSession` 保留 `stats`（仅存在有效统计时写入，旧会话不产生空字段）；`session.usage` 等既有字段保持不变 |
| 会话层与实时同步 | `ui/v4/sessionRunRegistry.js`、`ui/v4/useV3Sessions.js` | run 注册表携带 `stats`；`useV3Sessions` 新增 `sessionStats` 状态并在打开 / 新建 / 删除 / 清空会话时同步重置；`done` 事件与收尾阶段从 run / kernel session 读取最新 `stats`；`modelInfo` 补充 `contextWindow`（来自当前模型配置，用于上下文分母） |
| 状态栏数据计算 | `ui/v4/sessionStats.js`（新增） | 纯函数 `buildSessionStatus`：轮 = user 消息数、步 = assistant 消息数；输出速度 `genTokens / genMs`；格式化 `74.7M` / `245K` / `1.8K` / `8.9K`、`391分1秒` / `52分49秒`、`8.2秒`、`34 tok/s`、`~245K / 1M`；旧会话缺 stats 时对消息做估算兜底（system / tools 显示 `—`），不报错 |
| 三段式状态栏与浮层 | `ui/v4/SessionStatusBar.jsx`（新增）、`ui/v4/AgentApp.jsx`、`ui/v4/primitives.jsx` | `AgentApp` 移除旧 `.sag-chat-status`，在 `Composer` 下方渲染 `SessionStatusBar`；三段默认弱化（透明背景 / 无边框 / `--sag-fg-3`）、悬停 `--sag-bg-hover` + `--sag-fg` 高亮、点击 `--sag-bg-active` + `--sag-line` 展开对应浮层；同一时间只开一个，点击同一段 / 外部 / Esc 关闭，向上展开；①「会话统计」显示轮步、模型用时、工具调用用时、首 token 平均（TTFT）、输出速度（TPS），多窗口时附注；②「Token 用量」显示总 token、缓存命中、未缓存输入、缓存读取、输出；③「上下文已用」显示百分比、`~已用 / 上限`、三段构成进度条与图例（系统提示词 / 工具定义 / 对话消息）；`primitives.jsx` 新增 `gauge` 图标 |
| 样式 | `ui/v4/theme.css` | 新增 `.sag-session-status` / `.sag-sstat*` 规则：中性纯色、26px 高、8px 圆角、12px 字号、浮层 268px / 上下文 296px、向上弹出、视口内自适应；上下文构成使用低饱和灰点、紫点与克制强调色 `#4083fb` 进度弧 / 段，未改动 R40–R43 已确认的思考、卡片与用量按钮样式 |
| 测试 | `tests/v3/ui.test.mjs`、`tests/v3/session.test.mjs`、`tests/v3/tool-loop.test.mjs` | 新增 R44 断言：状态栏数据计算 / 格式化 / 缓存封顶 / 旧会话回退、stats 序列化与恢复、runtime 上下文构成与 `done.stats` 持久化；v3 测试由 152 增至 156 项，基础测试 43 项保持通过 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | 基础测试 43/43、v3 测试 156/156 通过；`npm run build:sync` 生成 `skyeditor-agent.js` 2,685,245 B（sha256 前缀 `60532aa08bdc9d95…`，buildId `2685245-1797771311810`），宿主静态 bundle 已同步校验一致 |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R44_备份_20261220-204941`（修改前文件共 13 个：`agentRuntime.js`、`sessionStore.js`、`useV3Sessions.js`、`sessionRunRegistry.js`、`AgentApp.jsx`、`primitives.jsx`、`theme.css`、`README.md`、`tool-loop.test.mjs`、`session.test.mjs`、`ui.test.mjs`、`dist/skyeditor-agent.js`、`scratch-gui/static/skyeditor-agent.js`）。日志：`r44-unit.log`（43/43）、`r44-v3-unit.log`（156/156）、`r44-build.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r44-session-status.mjs`（日志 `audit-r44-session-status.log`，**ALL PASS / 24 PASS**；截图 `r44-status-default-dark.png` / `r44-status-hover-dark.png` / `r44-status-session-dark.png` / `r44-status-token-dark.png` / `r44-status-context-dark.png` 及对应 `-light` 版本）：
  - 位置与文案：状态栏位于 Composer 下方（输入框下沿到状态栏 10px），旧状态行已移除；三段为 `17 轮 196 步 · 34 tok/s`、`74.7M tok · 缓存命中 95%`、`23%`；三段按钮 26px 高 / 8px 圆角 / 12px 字号；
  - 默认与悬停：默认透明背景、无边框、弱化文字（深色 `rgb(150,150,150)` / 浅色 `rgb(119,117,110)`），所有浮层隐藏；悬停任一段高亮背景与文字但不展开浮层（深色 `rgb(36,36,36)` / 浅色 `rgb(238,236,232)`），点击展开态 `rgb(45,45,45)` / `rgb(231,229,224)`；
  - 会话统计浮层：点击第一段向上展开 268px 浮层，显示「17 轮 196 步 / 模型用时 391分1秒 / 工具调用用时 52分49秒 / 首 token 平均（TTFT） 8.2秒 / 输出速度（TPS） 34 tok/s」，位于视口内且左缘对齐按钮；点击第二段切换为 Token 用量，第一段自动收起；
  - Token 用量浮层：显示「74,708,662 tok / 缓存命中 95% / 未缓存输入 3,337,323 tok / 缓存读取 70,630,976 tok / 输出 740,363 tok」；点击第三段切换为上下文已用，前两个浮层自动收起；
  - 上下文浮层：显示「上下文已用 23% / ~245K / 1M」、296px 宽、三段构成进度条填充比例 0.234、3 段构成与图例「系统提示词 ~1.8K / 工具定义 ~8.9K / 对话消息 ~194K」；Esc、再次点击同一段、点击外部均可关闭；
  - 旧会话（无 stats / usage）安全回退：显示 `1 轮 1 步 · — tok/s`、`0 tok · 缓存命中 0%`、`0%`，会话统计占位 `—`、上下文系统/工具 `—` 与消息估算值；切回历史会话后 stats 从持久化恢复（17 轮 196 步 · 34 tok/s / 23%）；
  - 深色与浅色均无 Agent 自身未捕获异常或相关 console error；R43 单条消息用量按钮行为保持未动。
- 说明：本轮仅修改 `skyeditor-agent` 内部文件并同步 `scratch-gui/static/skyeditor-agent.js`，未改动宿主其它文件、未破坏 Scratch 基础功能；用户本地服务 PID 20620 全程未终止 / 重启。

## R45：Agent 插件页重构（内置插件配置 + 添加插件弹窗 + 已安装清单）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 插件设置与清单 | `ui/v4/pluginSettings.js`（新增） | `sky-agent-plugin-settings-v1` 持久化 `loopMaxSteps`（默认 64，1–256）、`toolRepeatLimit`（默认 2，1–10）、`autoNameSessions`（默认 true）；`sky-agent-installed-plugins-v1` 规范化并持久化第三方插件清单与 `enabled` 状态；`validatePluginInstallInput` 识别 npm 包名 / GitHub 仓库 / 本地目录并校验自定义安装源 |
| 插件页与弹窗 | `ui/v4/PluginsPage.jsx`（新增）、`ui/v4/Screens.jsx`、`ui/v4/AgentApp.jsx` | `Screens.jsx` 移除旧插件页，`AgentApp` 改为导入新 `PluginsPage`；页头「刷新」重读本地配置与清单并显示 toast，「+ 添加插件」分裂按钮下拉「安装第三方插件」「让 Agent 创建插件」（切创造模式 + 新建会话 + 预填输入）；内置 5 项配置（工作区文件 / 新建终端派发宿主事件、Agent 循环与重复调用保护弹窗校验保存、会话自动命名真实开关）；安装弹窗含输入识别、折叠安装引导与示例填入、安装源下拉（中国大陆镜像源 / 自定义地址）、风险提示与「当前版本仅完成安装界面」提示；表单使用 `noValidate` 避免自定义安装源 `type="url"` 触发浏览器原生校验而绕过自定义错误提示；安装弹窗与配置弹窗通过 `createPortal` 挂到 `.sag-root`，遮罩覆盖整个 Agent 窗口并支持点击遮罩关闭 |
| 配置生效 | `ui/v4/useV3Sessions.js`、`v3/runtime/agentRuntime.js` | `useV3Sessions` 读取插件设置：`autoName` 遵守 `autoNameSessions`，`runtime.chat` 传入 `maxSteps=loopMaxSteps` 与 `maxToolRepeat=toolRepeatLimit`；`agentRuntime` 支持 `maxToolRepeat` 并在重复调用达到上限时中止并提示改用其它方式 |
| 样式 | `ui/v4/theme.css`、`ui/v4/primitives.jsx` | 新增 `download` 图标与 `.sag-plugins-*` / `.sag-addplug-*` / `.sag-plugin-cfg*` 规则：中性黑白灰纯色、暗色添加按钮白底黑字 / 浅色黑底白字、行 hover 高亮、已安装空态虚线框、配置弹窗 430px、安装弹窗紧凑化并允许溢出滚动；未改动 R40–R44 已确认的思考、用量按钮与会话状态栏 UI |
| 测试 | `tests/v3/ui.test.mjs`、`tests/v3/tool-loop.test.mjs` | 新增 R45 测试：插件设置归一化与持久化、安装输入类型识别与校验、已安装清单启停读写、`maxToolRepeat` 重复调用限制；基础测试 43/43、v3 测试 160/160 通过 |
| 构建与测试 | `scratch-gui/static/skyeditor-agent.js` | `npm run build:sync` 生成 `skyeditor-agent.js` 2,733,522 B（sha256 前缀 `6b41ec12ef6692e9…`，buildId `2733522-1797772760990`），`dist` 与宿主静态 bundle 校验一致 |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R45_备份_20261220-210735`（修改前文件 11 个，按项目相对路径保存：`Screens.jsx`、`AgentApp.jsx`、`primitives.jsx`、`theme.css`、`useV3Sessions.js`、`agentRuntime.js`、`README.md`、`tests/v3/ui.test.mjs`、`tests/v3/tool-loop.test.mjs`、`dist/skyeditor-agent.js`、`scratch-gui/static/skyeditor-agent.js`）。日志：`r45-unit.log`（43/43）、`r45-v3-unit.log`（160/160）、`r45-build.log`、`audit-r45-plugins.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r45-plugins.mjs`（1440×1000 视口，日志 `audit-r45-plugins.log`，**ALL PASS / 40 PASS**；截图 `r45-plugins-default-dark.png` / `r45-plugins-addmenu-dark.png` / `r45-addplug-default-dark.png` / `r45-addplug-notice-dark.png` / `r45-addplug-source-custom-dark.png` / `r45-plugin-loop-config-dark.png` / `r45-plugins-installed-dark.png` / `r45-plugins-default-light.png` / `r45-addplug-default-light.png` / `r45-create-plugin-newchat-light.png`）：
  - 页面结构：页头「插件 / 安装、启用和配置插件」、刷新描边按钮、白底黑字「+ 添加插件」分裂按钮；内置 5 项标题、描述、图标、右侧值（`64 步` / `2 次`）与开关（`#4083fb`）正确，列表行 hover 高亮；默认页无滚动、空态虚线框完整位于窗口内；
  - 交互与持久化：关闭「会话自动命名」写入设置并切换开关外观，再次点击恢复开启；Agent 循环弹窗校验并保存 128 步，重复调用保护弹窗校验并保存 3 次，刷新后回读一致；刷新按钮旋转并 toast「插件列表已刷新」；「工作区文件」「新建终端」仍派发宿主面板事件；
  - 添加插件菜单与弹窗：菜单 304px、右缘对齐分裂按钮、Esc / 外部点击关闭；安装弹窗默认态占位符 / 折叠引导 / 安装源「中国大陆镜像源」/ 风险提示 / 安装按钮禁用正确；填入示例 `dsh-plugin-whale-pet` 后识别为 npm 包名并启用白底黑字安装按钮；提交后提示「已识别：npm 包名。安装执行尚未接入…未下载或运行任何外部代码。」且不写入已安装清单；输入 `npm:react` 识别为 npm 包名、`https://github.com/owner/repo` 识别为 GitHub 仓库、`./local-plugin` 识别为本地目录、`bad input` 显示格式错误；安装源切「自定义地址」并输入 `npm.example.com` 时显示「请输入以 http:// 或 https:// 开头的自定义安装源地址」，安装源菜单与自定义输入布局正常；
  - 已安装插件与创建插件：注入本地清单后显示数量徽标、标题 / 版本 / 描述 / 开关，点击开关真实写入 `enabled` 并更新外观，刷新不丢失；「让 Agent 创建插件」切到创造模式、新建会话并预填 `帮我创建一个 SKYEditor 插件：`；
  - 浅色主题：添加按钮切为黑底白字，已安装清单与持久化配置（128 步 / 3 次 / 自动命名开）保留；弹窗遮罩覆盖整个 Agent 窗口（含侧栏）并支持点击遮罩关闭；深色 / 浅色均无 Agent 自身未捕获异常或相关 console error。
- 说明：本轮仅修改 `skyeditor-agent` 内部文件并同步 `scratch-gui/static/skyeditor-agent.js`，未改动宿主其它文件、未破坏 Scratch 基础功能；第三方插件下载 / 解压 / 运行（DSH Cordis 兼容层）尚未接入，安装弹窗仅做输入校验与明确提示；用户本地服务 PID 20620 全程未终止 / 重启。

## R46：插件宿主与 DSH Cordis 兼容层（真实安装 / 加载 / 启停 / 移除 / 工具接入 Agent）

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 插件宿主（主进程） | `desktop/src-main/plugin-manager.js`（新增） | 真实安装与运行时宿主：支持 npm 包（`pkg` / `pkg@version` / `@scope/pkg`，拉取 registry 元数据与 tarball 后解包）、GitHub 仓库（`owner/repo`、`github:owner/repo#ref`、`https://github.com/owner/repo`，`git clone --depth 1 --no-tags [--branch ref]`）与本地目录（`copyDirectoryTree` 复制，跳过 `.git` / `.github`）；数据目录为 `app.getPath('userData')/sky-agent-plugins`（`plugins/`、`tmp/`、`installed.json`、`npm-cache/`）；安装时按 `dependencies` 调 `npm install --omit=dev --ignore-scripts --no-audit --no-fund --no-package-lock`（默认镜像 `https://registry.npmmirror.com`），失败自动回滚 staging；创建 DSH 兼容 `ctx`（`tools` / `skills` / `logger` / `config` / `commands` / `slots`、`on` 事件钩子、`hooks` 已接回实例使 `tools/pre-execute` 生效）；支持 ESM / CJS 入口、`cordis.patch.yml` 简版解析；模块级 `export const inject` 若声明未支持必需服务（如 `webServer` / `connection`）则跳过入口并记录兼容提示；提供 `list / install / setEnabled / remove / invokeTool / disposeAll / getLogs` |
| 主进程 IPC | `desktop/src-main/agent-host.js` | 通过 preload 通用 `window.skyAgentHost.invoke` 开放 5 个通道：`plugin:list`（返回 `{ok:true,plugins,desktop:true}`）、`plugin:install`（`{input,registry?}`）、`plugin:set-enabled`（`{name,enabled}`）、`plugin:remove`（`{name}`）、`plugin:invoke`（`{name,tool,args,sessionId,toolCallId}`）；失败统一 `{ok:false,error}` |
| 渲染进程宿主桥 | `skyeditor-agent/src/ui/v4/pluginHost.js`（新增） | `listHostPlugins` 在无桌面宿主时返回本地缓存并标注 `hostAvailable:false`，安装 / 启停 / 移除返回明确 `E_PLUGIN_HOST_UNAVAILABLE` 错误（不伪造成功）；`syncPluginCapabilities` 串行同步启用插件的工具为 `plugin.<slug>` 能力（模型工具名 `plugin__<slug>`，`domain:'plugin'`、`risk:'read'`、`requiresConfirm:false`，handler 调 `plugin:invoke`），停用 / 卸载 / 加载出错时 `registry.unregister` 注销；先 `plugin:list` 成功再替换旧能力，失败保留旧工具 |
| 插件页与 Agent 接入 | `ui/v4/PluginsPage.jsx`、`ui/v4/AgentApp.jsx`、`ui/v4/theme.css` | 安装弹窗接入真实 `installHostPlugin`：安装中禁用提交 / 关闭并显示「正在安装并加载插件，请稍候…」，失败留在弹窗展示宿主错误并可重试，成功更新清单并 toast（含工具数量 / 加载错误 / 同步失败提示）；已安装行改为 wrapper + `role="switch"` 开关 + 右侧 28×28 移除按钮，刷新 / 安装 / 启停 / 移除均与宿主同步，浏览器回退仍可本地展示与操作缓存清单；`AgentApp` 挂载时调用 `syncPluginCapabilities()`；新增已安装行、移除按钮（悬停错误色）、工具徽标、错误（`--sag-err`）与兼容提示（`--sag-warn`）单行省略样式，保持中性纯色 |
| 权限与能力域 | `v3/shared/types.js`、`v3/shared/permissions.js`、`v3/editor/registry.js`、`ui/v4/pluginSettings.js` | 能力域新增 `plugin`（`plugin` 域不参与项目修订号），`plugin.*` 与 `utility.*` 一样在任意权限模式下无需绑定 Scratch 项目即可调用；`registry` 新增 `unregister(id)`；本地清单扩展工具 / 技能 / 错误 / warnings / 来源 / 更新时间字段，支持 `pkg@version` 并拒绝尾部空 `@` |
| 测试 | `desktop/test/plugin-manager.test.cjs`（新增）、`tests/v3/ui.test.mjs` | 宿主 Node 集成测试 6 项全过：来源解析 / schema / slug / YAML；tar 解包与越界拒绝；本地 ESM 插件端到端（配置、技能、权限钩子、slug 定位、启停、重启恢复、移除、嵌套二进制、`.git` 排除）；CJS 与未支持 `inject`；npm tarball 安装与失败回滚；GitHub 克隆参数 / `.git` 清理 / 运行依赖安装与失败回滚。v3 测试追加 3 项（清单字段与版本校验、无宿主桥接明确报错、模拟宿主工具同步注册 / 停用注销 / 安装启停移除通道） |
| 构建与测试 | `skyeditor-agent/dist/skyeditor-agent.js`、`scratch-gui/static/skyeditor-agent.js` | `npm run build:sync` 生成 `skyeditor-agent.js` 2,756,096 B（sha256 前缀 `1a3480c08c5e14d2…`，buildId `2756096-1797778159944`），`dist` 与宿主静态 bundle 校验一致；基础测试 43/43、v3 测试 163/163 通过 |

### 测试 / 验收

- 备份：`E:\豆包下载\SKYEditor_R46_备份_20261220-224047`（修改前文件 13 个，不含新增的 `plugin-manager.js` / `pluginHost.js` / `desktop/test/plugin-manager.test.cjs`）。
- 日志与构建：`r46-plugin-manager-test.log`（6/6）、`r46-unit.log`（43/43）、`r46-v3-unit.log`（163/163）、`r46-build.log`、`r46-whale-check.log`、`audit-r46-plugins.log`。
- 无头 Edge CDP 验收 `E:\豆包下载\_agent_ui_audit\audit-r46-plugins.mjs`（端口 9418，日志 `audit-r46-plugins.log`，**ALL PASS / 25 PASS**）：
  - 浏览器无桌面宿主：安装报错提示不伪造成功；本地缓存清单可展示工具数量 / 加载错误 / warnings 并移除；
  - 注入 mock `skyAgentHost`：安装中禁用与文案、安装成功 toast 与工具同步、真实 Kernel `registry.invoke` 调用 `plugin.echo_a1b2c3` 触发 `plugin:invoke`、停用注销 / 启用恢复、启用失败错误展示与恢复、兼容提示、浅色主题、移除失败 / 成功、安装失败、刷新失败；无 Agent 自身异常或 console error；
  - 截图：`r46-addplug-no-host-dark.png`、`r46-addplug-installing-dark.png`、`r46-installed-host-dark.png`、`r46-installed-error-dark.png`、`r46-addplug-error-dark.png`、`r46-installed-host-light.png`。
- 真实 DSH 包验证：将 `dsh-3d-whale-pet@0.7.27` 副本（去掉 `ws` 依赖）通过 `manager.install({input: 本地目录})` 安装成功，version 0.7.27、tools 0、error 空、warnings `["跳过依赖未支持服务（webServer, connection）的插件入口"]`，`.git` 被排除；验证中发现 Windows Node v22 上 `fs.cpSync` 复制该包会原生崩溃（退出码 `-1073740791`），已用自实现 `copyDirectoryTree` 完全替代 `fs.cpSync`。
- 兼容边界：不实现 DSH 完整宿主服务（`webServer` / `connection` / `sessions` / `agents` / `subagents`）与浏览器 UI slot 渲染，仅覆盖常用工具 / 技能 / 命令 / 配置与日志能力；浏览器环境无桌面宿主时只展示本地缓存清单并明确报错；`desktop/src-main` 改动需重启桌面版后生效（本轮未启动 / 重启任何桌面进程或用户服务）。
- 说明：本轮修改 `desktop/src-main` 与 `skyeditor-agent` 相关文件并同步 `scratch-gui/static/skyeditor-agent.js`，未改动范围外文件、未破坏 Scratch 基础功能；用户本地服务 PID 20620 全程未终止 / 重启。