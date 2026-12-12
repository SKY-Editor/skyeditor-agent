// 常用积木参考手册（由官方 scratch-blocks 定义自动提取，勿手改；重生成见提取脚本）
export const BLOCKS_MANUAL = `
## 常用积木参考手册（从官方 scratch-blocks 定义提取，addBlocks 写积木时按此使用准确的 opcode 与 inputs/fields 名称）

### addBlocks 积木 JSON 格式
[ { opcode, id?, topLevel?, shadow?, parent?, next?, inputs?, fields?, mutation? }, ... ]
  - id 可自定义，积木间用 parent/next/inputs 引用；topLevel=true 的块成为独立脚本
  - inputs: { 输入名: { name: 输入名, block: <块id或null>, shadow: <块id或null> } }
  - fields: { 字段名: 值 }，字段名/输入名以下表为准

### 事件积木

| opcode | 类型 | 中文含义 | inputs 输入槽 | fields 字段 |
|--------|------|----------|---------------|-------------|
| event_broadcast | command | 广播消息 | BROADCAST_INPUT | - |
| event_broadcastandwait | command | 广播消息并等待 | BROADCAST_INPUT | - |
| event_whenbackdropswitchesto | hat | 当背景换成 | - | BACKDROP |
| event_whenbroadcastreceived | hat | 当接收到消息 | - | BROADCAST_OPTION |
| event_whenflagclicked | hat | 当绿旗被点击 | - | - |
| event_whengreaterthan | hat | 当[响度]大于 | VALUE | WHENGREATERTHANMENU |
| event_whenkeypressed | hat | 当按下[空格]键 | - | KEY_OPTION |
| event_whenstageclicked | hat | 当舞台被点击 | - | - |
| event_whenthisspriteclicked | hat | 当角色被点击 | - | - |
| event_whentouchingobject | hat | 当碰到[角色] | TOUCHINGOBJECTMENU | - |

### 运动积木

| opcode | 类型 | 中文含义 | inputs 输入槽 | fields 字段 |
|--------|------|----------|---------------|-------------|
| motion_align_scene | command | align scene ? | - | ALIGNMENT |
| motion_changexby | command | 将x坐标增加 | DX | - |
| motion_changeyby | command | 将y坐标增加 | DY | - |
| motion_direction | reporter | 方向 | - | - |
| motion_glidesecstoxy | command | 在N秒内滑行到x:y: | SECS, X, Y | - |
| motion_glideto | command | 在N秒内滑行到[目标] | SECS, TO | - |
| motion_goto | command | 移到[随机位置] | TO | - |
| motion_gotoxy | command | 移到x:y: | X, Y | - |
| motion_ifonedgebounce | command | 碰到边缘就反弹 | - | - |
| motion_movesteps | command | 移动步数 | STEPS | - |
| motion_pointindirection | command | 面向方向 | DIRECTION | - |
| motion_pointtowards | command | 面向[鼠标指针] | TOWARDS | - |
| motion_scroll_right | command | scroll right ? | DISTANCE | - |
| motion_scroll_up | command | scroll up ? | DISTANCE | - |
| motion_setrotationstyle | command | 将旋转方式设为 | - | STYLE |
| motion_setx | command | 将x坐标设为 | X | - |
| motion_sety | command | 将y坐标设为 | Y | - |
| motion_turnleft | command | 左转 | DEGREES | - |
| motion_turnright | command | 右转 | DEGREES | - |
| motion_xposition | reporter | x坐标 | - | - |
| motion_xscroll | reporter | x scroll | - | - |
| motion_yposition | reporter | y坐标 | - | - |
| motion_yscroll | reporter | y scroll | - | - |

### 外观积木

| opcode | 类型 | 中文含义 | inputs 输入槽 | fields 字段 |
|--------|------|----------|---------------|-------------|
| looks_backdropnumbername | reporter | 背景编号/名称 | - | NUMBER_NAME |
| looks_changeeffectby | command | 将[颜色]特效增加 | CHANGE | EFFECT |
| looks_changesizeby | command | 将大小增加 | CHANGE | - |
| looks_changestretchby | command | change stretch by ? | CHANGE | - |
| looks_cleargraphiceffects | command | 清除图形特效 | - | - |
| looks_costumenumbername | reporter | 造型编号/名称 | - | NUMBER_NAME |
| looks_goforwardbackwardlayers | command | [向前]移动N层 | NUM | FORWARD_BACKWARD |
| looks_gotofrontback | command | 移到最[前面]层 | - | FRONT_BACK |
| looks_hide | command | 隐藏 | - | - |
| looks_hideallsprites | command | 隐藏所有角色 | - | - |
| looks_nextbackdrop | command | 下一个背景 | - | - |
| looks_nextcostume | command | 下一个造型 | - | - |
| looks_say | command | 说 | MESSAGE | - |
| looks_sayforsecs | command | 说N秒 | MESSAGE, SECS | - |
| looks_seteffectto | command | 将[颜色]特效设定为 | VALUE | EFFECT |
| looks_setsizeto | command | 将大小设为 | SIZE | - |
| looks_setstretchto | command | set stretch to ? % | STRETCH | - |
| looks_show | command | 显示 | - | - |
| looks_size | reporter | 大小 | - | - |
| looks_switchbackdropto | command | 换成[背景]背景 | BACKDROP | - |
| looks_switchbackdroptoandwait | command | 换成[背景]背景并等待 | BACKDROP | - |
| looks_switchcostumeto | command | 换成[造型]造型 | COSTUME | - |
| looks_think | command | 思考 | MESSAGE | - |
| looks_thinkforsecs | command | 思考N秒 | MESSAGE, SECS | - |

### 声音积木

| opcode | 类型 | 中文含义 | inputs 输入槽 | fields 字段 |
|--------|------|----------|---------------|-------------|
| sound_changeeffectby | command | change ? effect by ? | VALUE | EFFECT |
| sound_changevolumeby | command | 将音量增加 | VOLUME | - |
| sound_cleareffects | command | clear sound effects | - | - |
| sound_play | command | 播放声音 | SOUND_MENU | - |
| sound_playuntildone | command | 播放声音直到播放完毕 | SOUND_MENU | - |
| sound_seteffectto | command | set ? effect to ? | VALUE | EFFECT |
| sound_setvolumeto | command | 将音量设为 | VOLUME | - |
| sound_stopallsounds | command | 停止所有声音 | - | - |
| sound_volume | reporter | 音量 | - | - |

### 控制积木

| opcode | 类型 | 中文含义 | inputs 输入槽 | fields 字段 |
|--------|------|----------|---------------|-------------|
| control_all_at_once | command | all at once | - | - |
| control_clear_counter | command | clear counter | - | - |
| control_create_clone_of | command | 克隆[自己] | CLONE_OPTION | - |
| control_delete_this_clone | command | 删除此克隆体 | - | - |
| control_for_each | command | 循环[变量] | VALUE | VARIABLE |
| control_forever | command | 重复执行 | - | - |
| control_get_counter | reporter | counter | - | - |
| control_if | command | 如果...那么 | CONDITION | - |
| control_if_else | command | 如果...那么...否则 | CONDITION | - |
| control_incr_counter | command | increment counter | - | - |
| control_repeat | command | 重复执行N次 | TIMES | - |
| control_repeat_until | command | 重复执行直到 | CONDITION | - |
| control_start_as_clone | hat | 当作为克隆体启动时 | - | - |
| control_stop | command | 停止[全部] | - | - |
| control_wait | command | 等待N秒 | DURATION | - |
| control_wait_until | command | 等待直到 | CONDITION | - |
| control_while | command | 当[条件]成立时重复执行 | CONDITION | - |

### 侦测积木

| opcode | 类型 | 中文含义 | inputs 输入槽 | fields 字段 |
|--------|------|----------|---------------|-------------|
| sensing_answer | reporter | 回答 | - | - |
| sensing_askandwait | command | 询问并等待 | QUESTION | - |
| sensing_coloristouchingcolor | boolean | 颜色碰到颜色? | COLOR, COLOR2 | - |
| sensing_current | reporter | current ? | - | CURRENTMENU |
| sensing_dayssince2000 | reporter | days since 2000 | - | - |
| sensing_distanceto | reporter | 到[鼠标指针]的距离 | DISTANCETOMENU | - |
| sensing_keypressed | boolean | 按下[空格]键? | KEY_OPTION | - |
| sensing_loud | boolean | 响亮? | - | - |
| sensing_loudness | reporter | 响度 | - | - |
| sensing_mousedown | boolean | 按下鼠标? | - | - |
| sensing_mousex | reporter | 鼠标的x坐标 | - | - |
| sensing_mousey | reporter | 鼠标的y坐标 | - | - |
| sensing_of | command | ? of ? | OBJECT | PROPERTY |
| sensing_online | boolean | online? | - | - |
| sensing_resettimer | command | 计时器归零 | - | - |
| sensing_setdragmode | command | 将角色拖动模式设为 | - | DRAG_MODE |
| sensing_timer | reporter | 计时器 | - | - |
| sensing_touchingcolor | boolean | 碰到颜色? | COLOR | - |
| sensing_touchingobject | boolean | 碰到[鼠标指针]? | TOUCHINGOBJECTMENU | - |
| sensing_userid | reporter | user id | - | - |
| sensing_username | reporter | username | - | - |

### 运算积木

| opcode | 类型 | 中文含义 | inputs 输入槽 | fields 字段 |
|--------|------|----------|---------------|-------------|
| operator_add | reporter | 加 | NUM1, NUM2 | - |
| operator_and | boolean | 与 | OPERAND1, OPERAND2 | - |
| operator_contains | boolean | 包含 | STRING1, STRING2 | - |
| operator_divide | reporter | 除 | NUM1, NUM2 | - |
| operator_equals | boolean | 等于 | OPERAND1, OPERAND2 | - |
| operator_gt | boolean | ? > ? | OPERAND1, OPERAND2 | - |
| operator_join | reporter | 连接 | STRING1, STRING2 | - |
| operator_length | reporter | 的字符数 | STRING | - |
| operator_letter_of | reporter | 第N个字符 | LETTER, STRING | - |
| operator_lt | boolean | 小于 | OPERAND1, OPERAND2 | - |
| operator_mathop | reporter | 运算[绝对值] | NUM | OPERATOR |
| operator_mod | reporter | 除以的余数 | NUM1, NUM2 | - |
| operator_multiply | reporter | 乘 | NUM1, NUM2 | - |
| operator_not | boolean | 不成立 | OPERAND | - |
| operator_or | boolean | 或 | OPERAND1, OPERAND2 | - |
| operator_random | reporter | 在N和N之间取随机数 | FROM, TO | - |
| operator_round | reporter | 四舍五入 | NUM | - |
| operator_subtract | reporter | 减 | NUM1, NUM2 | - |

### 数据积木

| opcode | 类型 | 中文含义 | inputs 输入槽 | fields 字段 |
|--------|------|----------|---------------|-------------|
| data_addtolist | command | 将加入[列表] | ITEM | LIST |
| data_changevariableby | command | 将变量增加 | VALUE | VARIABLE | ⚠mutation |
| data_deletealloflist | command | 删除[列表]的全部项目 | - | LIST |
| data_deleteoflist | command | 删除[列表]的第N项 | INDEX | LIST |
| data_hidelist | command | hide list ? | - | LIST |
| data_hidevariable | command | 隐藏变量 | - | VARIABLE | ⚠mutation |
| data_insertatlist | command | 在[列表]的第N项前插入 | ITEM, INDEX | LIST |
| data_itemnumoflist | command | item # of ? in ? | ITEM | LIST |
| data_itemoflist | command | [列表]的第N项 | INDEX | LIST |
| data_lengthoflist | reporter | [列表]的项目数 | - | LIST |
| data_listcontainsitem | boolean | [列表]包含 | ITEM | LIST |
| data_listcontents | reporter | [列表]内容 | - | LIST | ⚠mutation |
| data_replaceitemoflist | command | 将[列表]的第N项替换为 | INDEX, ITEM | LIST |
| data_setvariableto | command | 将变量设为 | VALUE | VARIABLE |
| data_showlist | command | show list ? | - | LIST |
| data_showvariable | command | 显示变量 | - | VARIABLE | ⚠mutation |
| data_variable | reporter | 变量 | - | VARIABLE | ⚠mutation |

### 菜单/选项类积木（作为对应积木的输入 shadow 块使用，不单独作为脚本根）

| 菜单块 opcode | 用途 | 对应输入/字段 |
|--------------|------|--------------|
| event_touchingobjectmenu | 菜单[角色] | TOUCHINGOBJECTMENU |
| event_broadcast_menu | 菜单[消息] | BROADCAST_OPTION |
| motion_pointtowards_menu | 菜单[鼠标指针] | TOWARDS |
| motion_goto_menu | 菜单[随机位置] | TO |
| motion_glideto_menu | 菜单[随机位置/鼠标指针] | TO |
| looks_costume | 菜单[造型] | COSTUME |
| looks_backdrops | 菜单[背景] | BACKDROP |
| sound_sounds_menu | 菜单[声音] | SOUND_MENU |
| control_create_clone_of_menu | 菜单[自己] | CLONE_OPTION |
| sensing_touchingobjectmenu | 菜单[鼠标指针] | TOUCHINGOBJECTMENU |
| sensing_distancetomenu | 菜单[鼠标指针] | DISTANCETOMENU |
| sensing_keyoptions | 菜单[按键] | KEY_OPTION |
| sensing_of_object_menu | ? | OBJECT |
| data_listindexall | 菜单[全部] | INDEX |
| data_listindexrandom | 菜单[随机] | INDEX |

### mutation 特殊积木

- 变量/列表类（data_variable、data_changevariableby、data_showvariable、data_hidevariable、data_listcontents）：mutation 需携带 {"variableType":"","variableName":"<变量名>"}（列表 variableType 为 "list"）。
- 自制积木：addCustomBlock 会自动构造 procedures_definition / procedures_prototype / procedures_call 的完整 mutation，勿用 addBlocks 手写。
- 其他常用积木（事件/运动/外观/控制/运算等）无需 mutation，直接写 opcode + inputs + fields 即可。

### 常见误区

- 事件积木 event_whenflagclicked 无 inputs/fields；broadcast 的 event_broadcast 输入名是 BROADCAST_INPUT（需配 event_broadcast_menu shadow 块）。
- 下拉菜单输入（如 motion_pointtowards 的 TOWARDS、looks_switchcostumeto 的 COSTUME、control_create_clone_of 的 CLONE_OPTION）需要对应的 _menu/_options 菜单块作为 shadow 填入 inputs。
- 运算积木（operator_add 等）输入名通常为 NUM1/NUM2，boolean 积木（operator_lt/equals/and/or/not、sensing_*）输出六边形值，可嵌到任意需要条件的位置。
- control_if / control_if_else / control_repeat / control_forever / control_repeat_until / control_while 是 C 形块：条件或次数是 inputs，循环体是 next 链。
`;
