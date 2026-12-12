/**
 * 工具注册表：每个工具 = OpenAI function-calling schema + 执行函数(bridge, args)。
 * 全部为真实实现，直接调用 EditorBridge。
 */

/**
 * askUser 专用异常：executeTool 遇到 askUser 工具时抛出，
 * ChatSession 捕获后经 onAskUser 回调渲染对话内选择框，用户提交后结果交还 LLM。
 */
export class AskUserError extends Error {
  constructor(question, options = []) {
    super(`需要用户输入: ${question}`);
    this.name = 'AskUserError';
    this.question = question;
    this.options = Array.isArray(options) ? options : [];
  }
}

const TOOLS = {
  captureProjectContent: {
    schema: {
      type: 'function',
      function: {
        name: 'captureProjectContent',
        description: '【工作流第一步·必须最先调用】获取当前项目摘要并刷新项目缓存：返回角色清单（id/名称/脚本数/积木数/坐标）、全局变量与列表、广播、扩展与规模统计（约 1–3KB）。完整积木字典只存入内存缓存、不进入上下文，需要细节时用 getTargetScripts / getVariables / getCostumes / getSounds 按需读取。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.captureProjectContent()
  },

  getBlockDefinition: {
    schema: {
      type: 'function',
      function: {
        name: 'getBlockDefinition',
        description: '查询单个积木的完整定义：中文名、分类、输入名、字段名/类型/下拉选项、mutation 提示。写积木前用它确认 opcode 与字段名，避免拼错；未找到时返回相似 opcode 建议。',
        parameters: {
          type: 'object',
          properties: {
            opcode: { type: 'string', description: '积木 opcode，如 motion_movesteps、looks_sayforsecs' }
          },
          required: ['opcode'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.getBlockDefinition(args.opcode)
  },

  searchBlocks: {
    schema: {
      type: 'function',
      function: {
        name: 'searchBlocks',
        description: '按关键词搜索可用积木，匹配 opcode 与中文名（支持“移动”“克隆”“广播”等中文）。返回 opcode/中文名/分类，最多 30 条。不确定 opcode 时先搜再查定义。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '搜索关键词，中英文均可' },
            limit: { type: 'number', description: '返回条数，默认 10，最大 30' }
          },
          required: ['keyword'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.searchBlocks(args.keyword, args.limit)
  },

  getProjectOverview: {
    schema: {
      type: 'function',
      function: {
        name: 'getProjectOverview',
        description: '获取当前 Scratch 项目的完整概览：舞台与全部角色、每个角色的脚本数、变量、列表、造型、声音资源清单。用于了解项目全局结构。项目内容已捕获时直接读取缓存。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.getProjectOverview()
  },

  getProjectStats: {
    schema: {
      type: 'function',
      function: {
        name: 'getProjectStats',
        description: '获取项目规模统计：角色数、脚本数、积木数、变量数、造型数、声音数、已加载扩展。不返回积木细节，用于快速判断项目体量与工作量。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.getProjectStats()
  },

  getTargetScripts: {
    schema: {
      type: 'function',
      function: {
        name: 'getTargetScripts',
        description: '读取指定角色(id)的积木脚本。mode=overview 只返回每个脚本的根积木与积木数量（节省token）；mode=full 返回完整积木树（含 opcode/fields/inputs/嵌套结构）。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（来自 getProjectOverview 的 id 字段）' },
            mode: { type: 'string', enum: ['overview', 'full'], description: 'overview=概要, full=完整' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.getTargetScripts(args.targetId, args.mode || 'overview')
  },

  getVariables: {
    schema: {
      type: 'function',
      function: {
        name: 'getVariables',
        description: '读取指定角色(id)的所有变量与列表及其当前值。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.getVariables(args.targetId)
  },

  getCostumes: {
    schema: {
      type: 'function',
      function: {
        name: 'getCostumes',
        description: '读取指定角色(id)的造型清单（名称/格式/中心点等）。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.getCostumes(args.targetId)
  },

  getSounds: {
    schema: {
      type: 'function',
      function: {
        name: 'getSounds',
        description: '读取指定角色(id)的声音资源清单（名称/格式/采样率等）。配合 getProjectOverview 的声音清单使用，可完整查看项目内所有音频资源。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.getSounds(args.targetId)
  },

  captureStage: {
    schema: {
      type: 'function',
      function: {
        name: 'captureStage',
        description: '截取舞台当前画面，返回 PNG dataURL。用于观察运行效果。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.captureStage()
  },

  createSnapshot: {
    schema: {
      type: 'function',
      function: {
        name: 'createSnapshot',
        description: '创建当前项目的完整快照（可回滚）。修改前调用以保证可恢复。返回 snapshotId 与元信息（不含项目数据），回滚时只传 snapshotId。',
        parameters: {
          type: 'object',
          properties: {
            label: { type: 'string', description: '可选，快照名称（建议写明动作，如“添加跳跃脚本前”）' }
          },
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.createSnapshot(args.label)
  },

  restoreSnapshot: {
    schema: {
      type: 'function',
      function: {
        name: 'restoreSnapshot',
        description: '将项目回滚到指定快照。snapshotId 来自 createSnapshot 或 listSnapshots；找不到时工具会报错并列出可用快照数量。',
        parameters: {
          type: 'object',
          properties: {
            snapshotId: { type: 'string', description: '快照 id，如 snap-xxxx' }
          },
          required: ['snapshotId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.restoreSnapshot(args.snapshotId)
  },

  listSnapshots: {
    schema: {
      type: 'function',
      function: {
        name: 'listSnapshots',
        description: '列出当前可用的项目快照（id/名称/大小/时间/项目统计）。用于回滚前确认目标快照。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.listSnapshots()
  },

  deleteSnapshot: {
    schema: {
      type: 'function',
      function: {
        name: 'deleteSnapshot',
        description: '删除指定快照（仅删快照记录，不影响当前项目）。',
        parameters: {
          type: 'object',
          properties: {
            snapshotId: { type: 'string', description: '要删除的快照 id' }
          },
          required: ['snapshotId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.deleteSnapshot(args.snapshotId)
  },

  exportSnapshot: {
    schema: {
      type: 'function',
      function: {
        name: 'exportSnapshot',
        description: '获取快照导出信息（文件名/大小）。真正下载由用户在快照列表中操作，本工具不会触发浏览器下载。',
        parameters: {
          type: 'object',
          properties: {
            snapshotId: { type: 'string', description: '要导出的快照 id' }
          },
          required: ['snapshotId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.exportSnapshot(args.snapshotId)
  },

  exportSb3: {
    schema: {
      type: 'function',
      function: {
        name: 'exportSb3',
        description: '把当前项目导出为 .sb3 并触发浏览器下载。fileName 可选（缺省 sky-project，自动补 .sb3）。返回文件名与字节数。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '可选，导出文件名（不带或带 .sb3 均可）' }
          },
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.exportSb3(args.fileName)
  },

  // ============ M1-B：运行验证闭环（绿旗 / 停止 / 等待 / 错误 / 断言） ============

  startProject: {
    schema: {
      type: 'function',
      function: {
        name: 'startProject',
        description: '启动项目（等同点击绿旗），触发所有“当绿旗被点击”脚本。启动后建议先用 waitRuntime 等待，再用 getRuntimeErrors / assertVariable 验证结果。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.startProject()
  },

  stopProject: {
    schema: {
      type: 'function',
      function: {
        name: 'stopProject',
        description: '停止项目全部脚本（等同停止按钮）。不会重置角色位置与变量值。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.stopProject()
  },

  waitRuntime: {
    schema: {
      type: 'function',
      function: {
        name: 'waitRuntime',
        description: '等待运行指定毫秒（默认 1000，最大 10000）。untilIdle=true 时等到没有活跃线程或超时。返回等待时长、剩余线程数、是否仍在运行。',
        parameters: {
          type: 'object',
          properties: {
            ms: { type: 'number', description: '等待毫秒数，默认 1000，最大 10000' },
            untilIdle: { type: 'boolean', description: '是否等待到没有活跃线程（默认 false）' }
          },
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.waitRuntime(args.ms, { untilIdle: args.untilIdle })
  },

  getRuntimeErrors: {
    schema: {
      type: 'function',
      function: {
        name: 'getRuntimeErrors',
        description: '读取最近的运行时错误（编译错误/线程异常，最多 10 条），含错误信息、出错角色与时间。用于验证脚本运行是否报错。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.getRuntimeErrors()
  },

  assertVariable: {
    schema: {
      type: 'function',
      function: {
        name: 'assertVariable',
        description: '断言变量/列表的实时值。op 支持 ==、!=、>、<、>=、<=、contains、length==；返回 pass 与 actual。用于验证运行结果，如“分数 = 10”。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '变量所属角色 id（舞台变量用舞台 id，均来自 getProjectOverview）' },
            name: { type: 'string', description: '变量或列表名' },
            op: { type: 'string', enum: ['==', '!=', '>', '<', '>=', '<=', 'contains', 'length=='], description: '比较符，默认 ==' },
            expected: { description: '期望值（数字、字符串；length== 时为数字）' }
          },
          required: ['targetId', 'name', 'op', 'expected'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.assertVariable(args.targetId, args.name, args.op, args.expected)
  },

  // ============ M2：完整底层能力（写积木 / 自定义积木 / 造型 / 变量 / 舞台 / 扩展） ============

  getStageState: {
    schema: {
      type: 'function',
      function: {
        name: 'getStageState',
        description: '获取舞台与全部角色的实时状态：变量与列表的当前值、角色坐标/方向/大小/可见性、当前造型、tickCount 等。用于真正"识别舞台"。舞台画面截图请另调 captureStage。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.getStageState()
  },

  setBlockField: {
    schema: {
      type: 'function',
      function: {
        name: 'setBlockField',
        description: '修改指定积木的字段值（如"说 Hello"的 TEXT、"将 x 设为 10"的 VALUE、下拉菜单选项等）。fieldId 可选，修改变量/列表/广播类字段时建议同时传对应 id（可用 getStageState 查到）。修改后工作区自动刷新。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' },
            blockId: { type: 'string', description: '积木 id（来自 getTargetScripts mode=full）' },
            fieldName: { type: 'string', description: '字段名，如 TEXT / VALUE / COSTUME / VARIABLE' },
            value: { description: '新值（字符串或数字）' },
            fieldId: { type: 'string', description: '可选：变量/列表/广播的引用 id' }
          },
          required: ['targetId', 'blockId', 'fieldName', 'value'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.setBlockField(args.targetId, args.blockId, args.fieldName, args.value, args.fieldId)
  },

  setBlockMutation: {
    schema: {
      type: 'function',
      function: {
        name: 'setBlockMutation',
        description: '修改积木的 mutation（自定义积木定义/调用块的 proccode、argumentids、argumentnames、argumentdefaults、warp、returnType 等）。patch 为要合并的键值对象。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' },
            blockId: { type: 'string', description: '积木 id' },
            patch: { type: 'object', description: '要合并进 mutation 的键值，如 {"warp":"true"} 或 {"proccode":"新名称 %s"}' }
          },
          required: ['targetId', 'blockId', 'patch'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.setBlockMutation(args.targetId, args.blockId, args.patch)
  },

  addBlocks: {
    schema: {
      type: 'function',
      function: {
        name: 'addBlocks',
        description: '添加普通积木/脚本时使用本工具（默认积木写入入口：用户说「添加/创建/加一个积木」「给角色加脚本」「加当绿旗被点击」等普通积木请求一律优先用本工具，只有用户明确要求创建自定义积木时才改用 addCustomBlock）。【参数铁律】targetId 应使用 getProjectOverview 返回的角色 id 字段，调用前先 getProjectOverview 确认真实 id，禁止臆造、猜测或沿用旧会话 id；targetId 可省略，省略时作用于当前选中角色（含舞台）。【位置控制】position 控制新脚本生成位置：new=生成单独脚本（默认）；after=生成在 anchor 指定积木之后（锚定 anchor 块的 next）；before=生成在 anchor 指定积木之前（锚定 anchor 块的 parent 前插入，anchor 必须是某脚本的根积木）。anchor 为角色内已有积木 id（来自 getTargetScripts）。blocks 中 parent/next/inputs.block/inputs.shadow 只能是积木 id 字符串（本批自定义 id 或角色已有积木 id），禁止传对象/数组/引用值，无需串联时省略该字段（即使误传数组也会自动提取数组第一个 id，但请务必直接传单个 id 字符串）。支持任意扩展 opcode 即插即用。支持一次传入一整串长脚本（10-50 块积木，用 parent/next/inputs 串联），也支持同时传入多个 topLevel=true 的独立脚本——复杂任务应一次构建完整脚本链，而不是零散地一次加一两块。blocks 数组中每块字段：id(可省略，省略时自动生成唯一 id；提供则必须在本批内唯一，建议用 opcode 加序号如 say1/say2，禁止同批重复), opcode, topLevel?, shadow?, parent?, next?, inputs?{名称:{name,block,shadow}}, fields?{字段名:{name,value}}, mutation?。topLevel 为 true 时自动成为独立脚本；父块与子块用 id 互相引用即可。文本/数值内容槽写法：优先用 inputs 挂 shadow 引用块，也可直接写进 fields（如 looks_say 说"你好"可写 fields:{"MESSAGE":"你好"}，looks_movesteps 可写 fields:{"STEPS":10}，写入时自动提升为 shadow 输入）；若误用通用名 TEXT（如 fields:{"TEXT":"你好"}），单输入槽积木会自动识别并挂入对应输入槽。写入前会做真实校验：opcode 必须存在于当前 VM 已加载的积木定义，inputs/fields 名称必须与块定义匹配，变量/列表/广播/造型/角色/按键等引用必须真实存在，mutation 结构必须完整；任一校验失败会抛出中文错误说明具体积木与字段，不会静默写入。【失败转述】本工具返回错误即代表写入未生效，必须在最终回答中如实转述错误原因，严禁声称成功。修改后工作区自动刷新。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '可选，角色 id（来自 getProjectOverview）；省略时作用于当前选中角色（含舞台）' },
            blocks: { type: 'array', description: '要创建的积木数组（可一次传入一整串 10-50 块长脚本，或多个 topLevel=true 独立脚本）' },
            position: { type: 'string', enum: ['new', 'after', 'before'], description: '可选，生成位置：new=单独脚本（默认）/ after=生成在 anchor 积木之后 / before=生成在 anchor 积木之前' },
            anchor: { type: 'string', description: '可选，锚点积木 id（position=after/before 时必填；必须是角色内已有积木的 id）' }
          },
          required: ['blocks'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.addBlocks(args.targetId, args.blocks, args.position || 'new', args.anchor)
  },

  addCustomBlock: {
    schema: {
      type: 'function',
      function: {
        name: 'addCustomBlock',
        description: '仅当用户明确要求「创建/新建/定义自定义积木（自制积木/procedures/带参数的积木）」时才使用本工具；其他所有「添加/创建/搭建积木」请求一律改用 addBlocks，切勿把普通添加积木误判为创建自定义积木。spec: {proccode(含 %s 占位), args?[{name,defaultValue?}], warp?(true=运行时无刷新), returnType?(void|BOOLEAN|NUMBER|TEXT), body?(定义体内积木数组, 同 addBlocks 格式)}。自动构造 definition/call/prototype/参数 reporter 全套结构。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' },
            spec: { type: 'object', description: '自定义积木规格' }
          },
          required: ['targetId', 'spec'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.addCustomBlock(args.targetId, args.spec)
  },

  deleteBlocks: {
    schema: {
      type: 'function',
      function: {
        name: 'deleteBlocks',
        description: '删除积木（递归删除子树；非顶层块自动清理父块引用）。传脚本根积木 id 即可连带删除整串积木。修改后工作区自动刷新。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' },
            blockIds: { type: 'array', description: '要删除的积木 id 列表', items: { type: 'string' } }
          },
          required: ['targetId', 'blockIds'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.deleteBlocks(args.targetId, args.blockIds)
  },

  duplicateBlocks: {
    schema: {
      type: 'function',
      function: {
        name: 'duplicateBlocks',
        description: '深拷贝积木子树为同角色内的独立脚本：自动重生成所有积木 id，保留 inputs/fields/mutation/shadow。返回新脚本根积木 id。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（来自 getProjectOverview）' },
            blockIds: { type: 'array', description: '要复制的根积木 id 列表', items: { type: 'string' } },
            offset: { type: 'number', description: '新脚本相对原位置的偏移像素，默认 40' }
          },
          required: ['targetId', 'blockIds'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.duplicateBlocks(args.targetId, args.blockIds, { offset: args.offset })
  },

  moveBlocks: {
    schema: {
      type: 'function',
      function: {
        name: 'moveBlocks',
        description: '跨角色移动脚本：把源角色的积木子树复制到目标角色并删除源块。脚本引用源角色局部变量且目标没有同名变量时会拒绝，需先把变量设为全局。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '源角色 id（来自 getProjectOverview）' },
            blockIds: { type: 'array', description: '要移动的根积木 id 列表', items: { type: 'string' } },
            toTargetId: { type: 'string', description: '目标角色 id（来自 getProjectOverview）' }
          },
          required: ['targetId', 'blockIds', 'toTargetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.moveBlocks(args.targetId, args.blockIds, args.toTargetId)
  },

  getWorkspaceLayout: {
    schema: {
      type: 'function',
      function: {
        name: 'getWorkspaceLayout',
        description: '读取角色工作区布局：每个顶层脚本的根积木 id、opcode、坐标 x/y、积木数与注释。用于判断脚本是否堆叠、向用户描述改动位置。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（来自 getProjectOverview）' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.getWorkspaceLayout(args.targetId)
  },

  scrollToBlock: {
    schema: {
      type: 'function',
      function: {
        name: 'scrollToBlock',
        description: '滚动工作区并选中指定积木，让用户直接看到 AI 改动的位置。积木不在当前编辑角色时先 switchTarget。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id' },
            blockId: { type: 'string', description: '要定位的积木 id' }
          },
          required: ['targetId', 'blockId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.scrollToBlock(args.targetId, args.blockId)
  },

  getCustomBlocks: {
    schema: {
      type: 'function',
      function: {
        name: 'getCustomBlocks',
        description: '列出角色内已定义的自定义积木。mode=overview 返回名称/参数/warp/返回类型摘要；mode=full 额外返回 definition/prototype 完整 block JSON 供参考复制。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' },
            mode: { type: 'string', enum: ['overview', 'full'], description: 'overview=概要, full=完整' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.getCustomBlocks(args.targetId, args.mode || 'overview')
  },

  setVariableValue: {
    schema: {
      type: 'function',
      function: {
        name: 'setVariableValue',
        description: '修改指定角色的变量或列表值。variableName 按名称匹配；变量传标量值，列表传数组值。修改后监视器与变量区自动刷新。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' },
            variableName: { type: 'string', description: '变量/列表名称' },
            value: { description: '新值：变量为数字或字符串，列表为字符串数组' }
          },
          required: ['targetId', 'variableName', 'value'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.setVariableValue(args.targetId, args.variableName, args.value)
  },

  addCostumeFromSvg: {
    schema: {
      type: 'function',
      function: {
        name: 'addCostumeFromSvg',
        description: '新增一个 SVG 造型到指定角色。svg 为完整 SVG 字符串，name 为造型名，rotationCenterX/Y 可选（默认 0,0）。用于 AI 自主设计/生成造型。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' },
            svg: { type: 'string', description: '完整 SVG 字符串' },
            name: { type: 'string', description: '造型名称' },
            rotationCenterX: { type: 'number', description: '可选，旋转中心 X' },
            rotationCenterY: { type: 'number', description: '可选，旋转中心 Y' }
          },
          required: ['targetId', 'svg', 'name'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.addCostumeFromSvg(args.targetId, args.svg, args.name, args.rotationCenterX, args.rotationCenterY)
  },

  updateCostumeSvg: {
    schema: {
      type: 'function',
      function: {
        name: 'updateCostumeSvg',
        description: '更新指定角色第 costumeIndex 个造型的 SVG 内容（从 0 开始，顺序同 getCostumes）。用于 AI 修改已有造型。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段，禁止臆造/沿用旧 id）' },
            costumeIndex: { type: 'number', description: '造型序号（0 起）' },
            svg: { type: 'string', description: '新的完整 SVG 字符串' },
            rotationCenterX: { type: 'number', description: '可选，旋转中心 X' },
            rotationCenterY: { type: 'number', description: '可选，旋转中心 Y' }
          },
          required: ['targetId', 'costumeIndex', 'svg'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.updateCostumeSvg(args.targetId, args.costumeIndex, args.svg, args.rotationCenterX, args.rotationCenterY)
  },

  listExtensions: {
    schema: {
      type: 'function',
      function: {
        name: 'listExtensions',
        description: '列出已加载的内置扩展与可加载的内置扩展清单。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.listExtensions()
  },

  loadExtension: {
    schema: {
      type: 'function',
      function: {
        name: 'loadExtension',
        description: '加载指定内置扩展（真实调用 extensionManager.loadExtensionIdSync）。扩展 id 见 listExtensions 的 builtin 列表，如 music、pen、videoSensing、text2speech 等。',
        parameters: {
          type: 'object',
          properties: {
            extensionId: { type: 'string', description: '扩展 id' }
          },
          required: ['extensionId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.loadExtension(args.extensionId)
  },

  createSprite: {
    schema: {
      type: 'function',
      function: {
        name: 'createSprite',
        description: '创建新角色（sprite）。name 为角色名；x/y 可选初始坐标（默认 0,0）；costumes 可选初始造型 SVG 数组。创建后可从 getProjectOverview 拿到新角色 id。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '角色名称（建议用中文或角色用途描述）' },
            x: { type: 'number', description: '可选，初始 X 坐标，默认 0' },
            y: { type: 'number', description: '可选，初始 Y 坐标，默认 0' },
            costumes: { type: 'array', items: { type: 'object', properties: { svg: { type: 'string' }, name: { type: 'string' } } }, description: '可选，初始造型列表（每项含完整 SVG 字符串与名称）' }
          },
          required: ['name'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.createSprite(args.name, args.x, args.y, args.costumes)
  },

  deleteSprite: {
    schema: {
      type: 'function',
      function: {
        name: 'deleteSprite',
        description: '删除指定角色（sprite）及其全部脚本/造型/变量。targetId 必须来自 getProjectOverview 返回的 id 字段，禁止删除舞台（Stage）。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段）' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.deleteSprite(args.targetId)
  },

  createVariable: {
    schema: {
      type: 'function',
      function: {
        name: 'createVariable',
        description: '创建变量（variable）或列表（list，isList=true）到指定角色。变量创建后可在积木字段/输入槽中引用（变量 id 由 VM 分配，后续通过变量名匹配使用）。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段）' },
            variableName: { type: 'string', description: '变量/列表名称' },
            isList: { type: 'boolean', description: '可选，true=创建列表，false/缺省=创建变量' }
          },
          required: ['targetId', 'variableName'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.createVariable(args.targetId, args.variableName, !!args.isList)
  },

  createList: {
    schema: {
      type: 'function',
      function: {
        name: 'createList',
        description: '创建列表到指定角色（createVariable 的 isList=true 便捷入口）。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段）' },
            listName: { type: 'string', description: '列表名称' }
          },
          required: ['targetId', 'listName'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.createVariable(args.targetId, args.listName, true)
  },

  renameVariable: {
    schema: {
      type: 'function',
      function: {
        name: 'renameVariable',
        description: '重命名变量/列表。变量 id 不变，所有引用积木自动跟随新名称，无需逐块改字段。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '变量所属角色 id（舞台变量用舞台 id）' },
            variableName: { type: 'string', description: '当前变量/列表名' },
            newName: { type: 'string', description: '新名称' }
          },
          required: ['targetId', 'variableName', 'newName'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.renameVariable(args.targetId, args.variableName, args.newName)
  },

  makeVariableGlobal: {
    schema: {
      type: 'function',
      function: {
        name: 'makeVariableGlobal',
        description: '把角色的局部变量/列表转为全局（移到舞台）。引用积木按 id 继续有效；舞台已有同名变量时拒绝。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '变量当前所属角色 id' },
            variableName: { type: 'string', description: '变量/列表名' }
          },
          required: ['targetId', 'variableName'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.makeVariableGlobal(args.targetId, args.variableName)
  },

  listBroadcasts: {
    schema: {
      type: 'function',
      function: {
        name: 'listBroadcasts',
        description: '列出项目中全部广播（id/名称）。发消息/当接收到消息类积木的广播字段必须引用这里返回的真实广播。',
        parameters: { type: 'object', properties: {}, additionalProperties: false }
      }
    },
    run: (bridge) => bridge.listBroadcasts()
  },

  createBroadcast: {
    schema: {
      type: 'function',
      function: {
        name: 'createBroadcast',
        description: '新建广播消息。创建后可在广播积木字段中按名称/id 引用。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '广播名称' }
          },
          required: ['name'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.createBroadcast(args.name)
  },

  renameBroadcast: {
    schema: {
      type: 'function',
      function: {
        name: 'renameBroadcast',
        description: '重命名广播。广播 id 不变，所有“发消息/当接收到消息”积木自动跟随。',
        parameters: {
          type: 'object',
          properties: {
            oldName: { type: 'string', description: '当前广播名' },
            newName: { type: 'string', description: '新广播名' }
          },
          required: ['oldName', 'newName'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.renameBroadcast(args.oldName, args.newName)
  },

  deleteBroadcast: {
    schema: {
      type: 'function',
      function: {
        name: 'deleteBroadcast',
        description: '删除广播，并清空所有积木里对该广播的引用，避免悬空 id。返回清空的引用数量。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '要删除的广播名' }
          },
          required: ['name'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.deleteBroadcast(args.name)
  },

  listAddItem: {
    schema: {
      type: 'function',
      function: {
        name: 'listAddItem',
        description: '向列表插入一项（字符串）。index 为 1 起插入位置，省略则追加到末尾。返回插入后的完整列表。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '列表所属角色 id' },
            listName: { type: 'string', description: '列表名' },
            item: { description: '要插入的值（会转成字符串）' },
            index: { type: 'number', description: '可选，1 起插入位置' }
          },
          required: ['targetId', 'listName', 'item'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.listAddItem(args.targetId, args.listName, args.item, args.index)
  },

  listDeleteItem: {
    schema: {
      type: 'function',
      function: {
        name: 'listDeleteItem',
        description: '删除列表第 index 项（1 起）。返回被删除的值与剩余长度。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '列表所属角色 id' },
            listName: { type: 'string', description: '列表名' },
            index: { type: 'number', description: '要删除的位置（1 起）' }
          },
          required: ['targetId', 'listName', 'index'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.listDeleteItem(args.targetId, args.listName, args.index)
  },

  listReplaceItem: {
    schema: {
      type: 'function',
      function: {
        name: 'listReplaceItem',
        description: '替换列表第 index 项（1 起）。返回替换前后的值。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '列表所属角色 id' },
            listName: { type: 'string', description: '列表名' },
            index: { type: 'number', description: '要替换的位置（1 起）' },
            item: { description: '新值（会转成字符串）' }
          },
          required: ['targetId', 'listName', 'index', 'item'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.listReplaceItem(args.targetId, args.listName, args.index, args.item)
  },

  listClear: {
    schema: {
      type: 'function',
      function: {
        name: 'listClear',
        description: '清空列表全部内容，返回清空的项数。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '列表所属角色 id' },
            listName: { type: 'string', description: '列表名' }
          },
          required: ['targetId', 'listName'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.listClear(args.targetId, args.listName)
  },

  deleteVariable: {
    schema: {
      type: 'function',
      function: {
        name: 'deleteVariable',
        description: '删除指定角色的变量。variableName 按名称匹配删除（含其引用积木字段同步清空）。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段）' },
            variableName: { type: 'string', description: '变量名称' }
          },
          required: ['targetId', 'variableName'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.deleteVariable(args.targetId, args.variableName, false)
  },

  deleteList: {
    schema: {
      type: 'function',
      function: {
        name: 'deleteList',
        description: '删除指定角色的列表。listName 按名称匹配删除（含其引用积木字段同步清空）。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段）' },
            listName: { type: 'string', description: '列表名称' }
          },
          required: ['targetId', 'listName'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.deleteVariable(args.targetId, args.listName, true)
  },

  deleteCostume: {
    schema: {
      type: 'function',
      function: {
        name: 'deleteCostume',
        description: '删除指定角色的第 costumeIndex 个造型（0 起，顺序同 getCostumes）。未传 costumeIndex 时删除当前选中造型。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段）' },
            costumeIndex: { type: 'number', description: '可选，造型序号（0 起）' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.deleteCostume(args.targetId, args.costumeIndex)
  },

  deleteCustomBlock: {
    schema: {
      type: 'function',
      function: {
        name: 'deleteCustomBlock',
        description: '删除自定义积木（proccode 匹配）。连带删除其 definition 定义块、prototype 原型块、调用块与参数 reporter，并清理相关脚本引用。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段）' },
            proccode: { type: 'string', description: '要删除的自定义积木的 proccode（如 "跳跃 %s"）' }
          },
          required: ['targetId', 'proccode'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.deleteCustomBlock(args.targetId, args.proccode)
  },

  setBlockInput: {
    schema: {
      type: 'function',
      function: {
        name: 'setBlockInput',
        description: '修改指定积木的输入槽（input）内部内容，用于"再次编辑带字段/布尔积木的内部内容"。支持：①value 为标量（数字/字符串）时自动创建 math_number/text 的 shadow 子块并挂入输入槽；②value 为对象 {blocks:[...]} 时整体替换输入槽内嵌子块（含 shadow/block 与变量 reporter，如把数值槽换成 operator_gt 布尔积木、把变量槽换成自定义积木胶囊 reporter）。修改后工作区自动刷新。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（必须来自 getProjectOverview 返回的 id 字段）' },
            blockId: { type: 'string', description: '积木 id（来自 getTargetScripts mode=full）' },
            inputName: { type: 'string', description: '输入槽名称（如 SUBSTACK / CONDITION / OPERAND1 / ITEM / 数字输入槽名）' },
            value: { description: '标量值（数字/字符串）或 {blocks:[...]} 内嵌积木数组' }
          },
          required: ['targetId', 'blockId', 'inputName', 'value'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.setBlockInput(args.targetId, args.blockId, args.inputName, args.value)
  },

  cleanUpBlocks: {
    schema: {
      type: 'function',
      function: {
        name: 'cleanUpBlocks',
        description: '整理（重新排布）指定角色工作区的积木布局，对齐 Scratch 的"整理积木"行为（cleanUpBlocks）。targetId 缺省时整理当前选中角色。新建独立脚本后建议调用一次。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '可选，角色 id；缺省整理当前选中角色' }
          },
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.cleanUpBlocks(args.targetId)
  },

  switchTarget: {
    schema: {
      type: 'function',
      function: {
        name: 'switchTarget',
        description: '切换当前编辑角色（含舞台）。切换后所有 targetId 可省略的工具自动作用于新选中角色；支持在多个角色之间切换分别读取/修改脚本（多角色编辑）。targetId 必须来自 getProjectOverview 返回的 id 字段。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '要切换到的角色 id（必须来自 getProjectOverview 返回的 id 字段）' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.switchTarget(args.targetId)
  },

  setSpriteProps: {
    schema: {
      type: 'function',
      function: {
        name: 'setSpriteProps',
        description: '批量设置角色属性：x/y、direction、size、visible、rotationStyle、draggable、layerOrder（front/back/forward/backward）。只传需要改的字段，改完舞台与属性面板同步。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id（来自 getProjectOverview）' },
            x: { type: 'number', description: '可选，x 坐标' },
            y: { type: 'number', description: '可选，y 坐标' },
            direction: { type: 'number', description: '可选，方向（90=右）' },
            size: { type: 'number', description: '可选，大小百分比（>0）' },
            visible: { type: 'boolean', description: '可选，是否显示' },
            rotationStyle: { type: 'string', enum: ['all around', 'left-right', "don't rotate"], description: '可选，旋转方式' },
            draggable: { type: 'boolean', description: '可选，是否可拖动' },
            layerOrder: { type: 'string', enum: ['front', 'back', 'forward', 'backward'], description: '可选，层级调整' }
          },
          required: ['targetId'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => {
      const { targetId, ...props } = args;
      return bridge.setSpriteProps(targetId, props);
    }
  },

  renameSprite: {
    schema: {
      type: 'function',
      function: {
        name: 'renameSprite',
        description: '重命名角色（不能改舞台）。会自动检查重名并刷新角色列表与相关显示。',
        parameters: {
          type: 'object',
          properties: {
            targetId: { type: 'string', description: '角色 id' },
            newName: { type: 'string', description: '新角色名' }
          },
          required: ['targetId', 'newName'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => bridge.renameSprite(args.targetId, args.newName)
  },

  askUser: {
    schema: {
      type: 'function',
      function: {
        name: 'askUser',
        description: '当对用户需求理解不明确、需要用户选择或补充信息时调用本工具。调用后对话流内会渲染一个选择框（问题文本 + 选项按钮 + 提交 + 自定义输入框），用户完成选择或输入并提交后，结果会作为本工具的返回值继续你的工作。可在对话中多次调用。question 为要向用户提出的问题；options 为可选项列表（可选，用户也可直接自定义输入）。',
        parameters: {
          type: 'object',
          properties: {
            question: { type: 'string', description: '向用户提出的问题，应具体、明确、一次只问一件事' },
            options: { type: 'array', items: { type: 'string' }, description: '可选项列表（可选）。提供时用户可一键选择，也可忽略选项自定义输入' }
          },
          required: ['question'],
          additionalProperties: false
        }
      }
    },
    run: (bridge, args) => {
      throw new AskUserError(args.question, args.options || []);
    }
  }
};

/**
 * 检索类工具集合（只读查询：项目结构 / 脚本 / 变量 / 造型 / 声音 / 舞台 / 扩展清单）。
 * 用于「智能搜索」开关的真实生效：关闭时这些工具既不进入发给模型的 tools 数组，
 * 也不会被 executeTool 执行（双重拦截，杜绝模型凭记忆调用）。
 * 注意：createSnapshot / restoreSnapshot 属于写入侧的备份能力，不计入检索类。
 */
export const SEARCH_TOOL_NAMES = new Set([
  'captureProjectContent',
  'getProjectOverview',
  'getProjectStats',
  'getTargetScripts',
  'getVariables',
  'getCostumes',
  'getSounds',
  'captureStage',
  'getStageState',
  'getWorkspaceLayout',
  'listBroadcasts',
  'getCustomBlocks',
  'listExtensions'
]);

/**
 * 构建工具 schema 列表。
 * @param {object} [options]
 *   searchEnabled: 智能搜索开关（默认 true）。为 false 时剔除 SEARCH_TOOL_NAMES 中的检索类工具。
 */
export function buildToolSchemas(options = {}) {
  const searchEnabled = options.searchEnabled !== false;
  return Object.keys(TOOLS)
    .filter(name => searchEnabled || !SEARCH_TOOL_NAMES.has(name))
    .map(name => TOOLS[name].schema);
}

/**
 * 执行工具。
 * @param {object} [options]
 *   searchEnabled: 智能搜索开关（默认 true）。为 false 时拒绝执行检索类工具，
 *   返回明确错误交回模型（模型据此改走非检索路径或向用户说明）。
 */
export function executeTool(bridge, name, args = {}, options = {}) {
  if (options.searchEnabled === false && SEARCH_TOOL_NAMES.has(name)) {
    throw new Error(`智能搜索已关闭：检索类工具 ${name} 本轮不可用，请勿再尝试读取项目内容；如需读取请提示用户开启「智能搜索」`);
  }
  const tool = TOOLS[name];
  if (!tool) throw new Error(`未知工具: ${name}`);
  return tool.run(bridge, args);
}

export function getToolNames() {
  return Object.keys(TOOLS);
}

/**
 * 项目活动工具集合：调用其中任一工具即代表 Agent 正在读取/操作项目内容，
 * 用于驱动 UI 接管横幅显示（ChatSession._projectActive → onProjectActivity → 横条 visible）。
 * 排除纯对话通用工具 askUser，其余均涉及项目读写/查看/快照管理。
 */
export const PROJECT_TOOL_NAMES = new Set([
  'captureProjectContent',
  'getProjectOverview',
  'getProjectStats',
  'getBlockDefinition',
  'searchBlocks',
  'getTargetScripts',
  'getVariables',
  'getCostumes',
  'getSounds',
  'captureStage',
  'getWorkspaceLayout',
  'scrollToBlock',
  'startProject',
  'stopProject',
  'waitRuntime',
  'getRuntimeErrors',
  'assertVariable',
  'createSnapshot',
  'restoreSnapshot',
  'listSnapshots',
  'deleteSnapshot',
  'exportSnapshot',
  'exportSb3',
  'getStageState',
  'setBlockField',
  'setBlockMutation',
  'addBlocks',
  'addCustomBlock',
  'deleteBlocks',
  'duplicateBlocks',
  'moveBlocks',
  'getCustomBlocks',
  'setVariableValue',
  'addCostumeFromSvg',
  'updateCostumeSvg',
  'listExtensions',
  'loadExtension',
  'createSprite',
  'deleteSprite',
  'createVariable',
  'createList',
  'renameVariable',
  'makeVariableGlobal',
  'listBroadcasts',
  'createBroadcast',
  'renameBroadcast',
  'deleteBroadcast',
  'listAddItem',
  'listDeleteItem',
  'listReplaceItem',
  'listClear',
  'deleteVariable',
  'deleteList',
  'deleteCostume',
  'deleteCustomBlock',
  'setBlockInput',
  'cleanUpBlocks',
  'switchTarget',
  'setSpriteProps',
  'renameSprite'
]);
