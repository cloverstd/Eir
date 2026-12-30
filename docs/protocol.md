# Eir MQTT 协议（主题 v1，消息协议 v2）

所有主题位于 `eir/v1/collectors/{collector_id}/`。采集端 ID 是 `eir-` 加出厂 Wi-Fi MAC 的小写十六进制；设备 ID 是 Eir 分配的 UUID，与接收端和蓝牙内存地址无关。普通上报与命令 QoS 1；config/status retained，measurements/acks/commands/events 不 retained。broker PUBACK 不代表数据已落库。

## 上报与确认

```json
{"version":1,"message_id":"32位小写十六进制记录消息ID","collector_id":"eir-001122334455","device_id":"设备UUID","profile":"omron-hem-7374t1","user_slot":1,"raw_hex":"16字节原始记录的32位十六进制"}
```

`record_sequence`、`device_time` 可附带，但服务器使用原始记录独立解析。按设备配置时区转换；无效时间保留原始文本，measured_at为空并进入待归属，不用接收时间伪装测量时间。解析器版本 `hem7374-v1`。未验证状态位只存储，不作诊断解释。

`acks` 在 PostgreSQL 提交后发送：

```json
{"version":1,"message_id":"原消息ID","status":"stored","measurement_id":"记录UUID"}
```

`status: rejected` 带 `error`；当前有效关联的格式错误保存拒绝诊断。未知设备、已撤销关联或旧代次消息在原文落库前拒绝，不再保存旧健康原文。采集端只回收匹配当前消息及作用域的确认。DB错误时没有应用确认；采集端重发。同消息ID不同内容拒绝；不同消息ID同原始记录成功确认但不增加测量。指纹为 SHA256(`device_id/user_slot/record_sequence/raw_hex`)；不依赖采集端、接收时间或内存槽位。

## 配置与指令

`config` 为单调递增版本的完整设备列表，低版本和同版本不写NVS：

```json
{"version":2,"devices":[{"id":"设备UUID","address":"AA:BB:CC:DD:EE:FF","address_type":0,"model":"HEM-7374T1","profile":"omron-hem-7374t1"}]}
```

`commands`：`{id,type,expires_at,device_id?}`，expires_at 必须为 UTC RFC3339 `Z`。类型为 scan、pair、read、backfill、ota。除scan外的蓝牙命令指定已分配设备。pair需要血压计进入配对模式；普通采集不会进行注册写入。ID在端上持久化去重。命令默认120秒过期；后台在pending期间每10秒重发，收到running/结果后停止。

OTA额外字段：`url,sha256,size,version,chip:"esp32c3",partition_layout:"eir-c3-v1"`。只下载应用镜像，不更换分区表或擦除NVS。单镜像上限0x180000；服务端验证C3镜像头、分段长度、校验和、SHA256及分区ABI标记。

## 事件与状态

`events`: `{command_id?,type,status,data,error?}`。命令状态包括running/succeeded/failed，OTA还有downloading/rebooting/rolled_back。scan的data为`{devices:[{address,address_type,name,rssi}]}`。device_info的data为`{device_id,serial_number}`。

`status`: `{online,collector_id,firmware,ip,rssi,free_heap,uptime,queue_depth,error,last_command}`。last_command携带最近一次持久化命令事件，服务器通过心跳恢复丢失结果。遗嘱只发送`{online:false}`，服务器合并状态，保留最后版本和IP。90秒无新心跳视为离线。

固件 0.3.14 增加可选诊断字段 `largest_free_block`（当前最大可分配连续堆块，字节）和 `task_stack_min_free:{main,http?}`（本次启动后各任务的历史最小剩余栈，字节；HTTP 首次处理请求后才出现）。这些只是资源余量，不代表称重采集或入库确认。

## 信号遥测（固件 0.3.9 起）

`status` 增加每次启动随机的 32 位十六进制 `boot_id` 和 `capabilities.signals:true`。旧 `rssi` 字段仍表示 Wi-Fi dBm；接入点读取失败时为 `null`。心跳继续每 10 秒发送。

新增 `signals` 主题，QoS 1、**不 retained**，每 5 秒至多一批。示例：

```json
{"protocol_version":2,"instance_id":"实例UUID","binding_id":"关联UUID","data_epoch":"代次UUID","boot_id":"0123456789abcdef0123456789abcdef","sequence":1,"uptime_ms":100000,"sent_at":"2026-10-18T00:00:00.123Z","samples":[{"kind":"wifi","source":"wifi","rssi":-55,"connected":true,"age_ms":0},{"kind":"ble","device_id":"设备UUID","source":"advertisement","rssi":-72,"connected":false,"age_ms":200}]}
```

`sequence` 为本次启动递增批次号，`uptime_ms` 为本次启动至打包时的单调时钟毫秒数；`age_ms` 为打包时样本的单调时钟年龄（0–15000）。校时后携带 `sent_at`；未校时省略，利用同一启动心跳的 `uptime` 和服务器收到心跳的时间锚点推算采样时间，再减 `age_ms`；缺少锚点或推算已超过 15 秒的批次丢弃，防止网络恢复后将旧队列信号当作实时值。`source` 为 `wifi`、`advertisement` 或 `connection`；RSSI 不可用时为 `null`，不能用 0 代表失败。

BLE 广播缓存逐次更新，每批只发送各关联设备最新、尚未发送的真实观测；连接期间每 5 秒读 RSSI，短连接建立后也读取一次。停止广播或断开连接后不重复产生旧样本。Omron 沿用广播地址及地址类型匹配，AFU 沿用硬件身份匹配。所有信号缓存均有界且仅存在于 RAM，不写 Flash，也不使用健康测量 ACK 或重传队列。最多一个信号批次等待 broker PUBACK，断网或拥塞时丢弃中间遥测，恢复后历史保持缺口。

服务端只接受当前已绑定采集端的 `instance_id/binding_id/data_epoch` 和最近有效心跳已宣布的 `boot_id`；BLE 还必须属于该采集端且为 active。重复批次不重复落库，乱序旧样本不能覆盖最新信号。校时时钟偏差超过未来 5 秒或过去 15 秒的批次丢弃。信号历史独立保存 7 天，启动及每小时清理；删除设备／采集端级联清理其信号。重新关联先清除最新指针，旧作用域信号不参与当前查询。

HTTP `GET /api/v1/signals/latest` 可按 `collector_id,kind,device_id` 筛选；`GET /api/v1/signals/history` 必须选择采集端和类型，BLE 必须指定设备。`range=15m|1h|24h|7d` 对应 5 秒／5 秒／1 分钟／5 分钟桶；返回 `items[{time,mean,min,max,count}]`，缺测值为 null。SSE `/api/v1/events/stream` 的 `signals` 事件只更新信号区域，`change` 保留原有语义。

## REST

ESP32 固件 0.3.11 新增独立的本机诊断页 `GET /radio`、状态 `GET /radio/status` 和测试控制 `POST /radio/scan`，不属于 Eir REST API。控制请求为 `{"seconds":180}`，整数范围 0–300；0 停止并保留结果，正数清空诊断缓存后开始新一轮，最长五分钟。错误请求返回 400，维护中开始测试返回 409，跨源写入沿用设备本机的 Origin 检查。状态和页面禁用缓存，GET 不启动测试。详细数据结构见 [`firmware/openapi.json`](../firmware/openapi.json)，操作及缓存边界见 [固件说明](firmware.md#本机蓝牙--wi-fi-摆放测试0311)。

新接口返回本机运行时间、测试会话和截止时间、实际扫描状态、Wi-Fi 信息及附近 BLE 列表。广播与连接分别提供 `rssi/min/max/mean/count/age_ms/at_ms`，无样本时为 null；时间均为本次启动的单调毫秒数。`active` 表示是否记录诊断样本，`scanning` 表示物理扫描状态，停止测试后正常采集仍可能扫描。`connected` 是响应时实际连接状态，不能由旧连接 RSSI 推断当前连接。附近设备和广播详情不进入 MQTT、Eir OpenAPI 或健康数据队列，原有 `/scan` 和 MQTT scan 的支持设备筛选保持兼容。

完整请求、响应及筛选定义由 `/api/v1/openapi.json` 提供。API和前端同源，拒绝跨源写入；不设置用户登录。CSV采用UTF-8 BOM，保护名字/备注的公式前缀。原始记录不可通过PATCH改写；仅归属和备注可改，保留修改审计。


## 0.2.0 生命周期协议

主题前缀保持 `eir/v1`。`version:2` 测量以及配置、指令、事件、确认贯穿三个 UUID 字段：`instance_id`（服务实例）、`binding_id`（采集端关联代次）、`data_epoch`（健康数据代次）。服务端先验证作用域，再处理原文和幂等确认；旧代次不能重新创建采集端或恢复已删除数据。

新刷采集端持久化生成 `enrollment_nonce`，通过 `protocol_version:2,bound:false` 状态进入发现列表。只有页面添加后下发的 `claim:true` 配置且 nonce 一致，才能建立关联。配置同时包含上述作用域、单调版本和 `devices` 完整列表；设备项的 `enabled:false` 表示基线尚未完成，不可自动采集。既有固件升级使用 `preserve_legacy:true` 接管，保留旧进度和队列，不重新建立基线。

生命周期命令携带 `id,type,phase,expires_at` 与作用域。操作日志持久化，服务端重发仍使用同一个操作 ID；终态回执持久化后才报告成功。清理与 BLE、OTA、上传互斥。操作类型：

- `device_bind`：prepare 完成配对及基线；服务端确认基线完整后发送同 ID 的 commit，之后才启用。
- `prepare_data_reset`：准备所有已分配设备的基线；全部完成后数据库清空健康数据并切换代次，发送 `commit_data_reset` 和 `next_data_epoch`。准备失败发送 `abort_data_reset`，不删除健康数据。
- `collector_unbind`、`device_unbind`：停止对应采集，待队列确认后清理指定范围。
- `collector_reset`、`factory_reset`：清理本机数据；后者另清除网络并等待重新配网核实。重连状态的 `reset_receipt` 用于恢复丢失终态。
- `revoke`：已删除关联的撤销通知，不能恢复管理关联。

基线以 `type:baseline_chunk` 事件分块发送，`data` 包含 `device_id,chunk_index,total_chunks,records`；records 为 `{user_slot,hash}` 数组，欧姆龙 hash 为原始 16 字节记录的 SHA-256，智航使用序号与基准时间的 SHA-256。每块最多 32 条，最多 23 块。空数组是有效空基线，缺失 records 非法。收到 `kind:baseline` 且操作、设备、分块和作用域均匹配的 stored 确认后才能报告 prepared。服务端核实所有分块完整后提交；普通补采也必须排除基线记录。

出厂重置的 `awaiting_provisioning` 不是已完成。新入网后核实持久化回执，页面才显示完成。在线删除响应里的 `device_cleanup_confirmed:false` 明确表示仅服务端撤销，不能推断设备本地已清理。旧协议既有设备可以继续采集，但不开放新远程生命周期操作；新设备不能通过心跳或测量自动成为已绑定采集端。

REST 生命周期接口及确认参数见 OpenAPI，操作说明见 [设备生命周期管理](lifecycle.md)。


## 0.3.0 阿福体脂秤扩展

主题及 `version:2` 作用域保持不变。status.capabilities 包含 `profiles:["omron-hem-7374t1","afu-wl-tz-a1"],max_scales:2,max_connections:3`。设备配置增加 `hardware_id` 与 `adc_index`；前者是 AFU 广播携带的稳定硬件身份，后者只在服务器选择估算通道。

体脂秤上报示例（作用域 UUID 和消息 ID 与其他 v2 消息相同）：

```json
{"version":2,"message_id":"每个阶段独立的32位十六进制ID","collector_id":"采集端ID","device_id":"设备UUID","profile":"afu-wl-tz-a1","user_slot":0,"measurement_session_id":"上秤周期32位十六进制ID","captured_at":"2026-10-17T10:00:00Z","raw_hex":"ac298069117002000540000a000000000029d51b","impedance_raw_hex":"ac29020001f401c20180691170000000000029d60f"}
```

以上包为合成协议示例，不对应个人测量。稳定体重阶段不带 `impedance_raw_hex`，ADC 补全阶段带两种原始包。每阶段消息 ID 不同；相同 session 只能补全匹配体重和采集时间的 ADC，不能改写原始体重或已有 ADC。晚到的体重阶段不清除已经补全的 ADC。同一设备另一个 session 即使原始体重相同也保存为新测量。应用确认仍在事务提交后发出，重试沿用原消息 ID 和内容。

`captured_at` 是首次稳定体重的采集端 UTC 时间；未校时时为空，measured_at=NULL，不能按当前成员或接收时间强行归属。服务端按 profile 分派解析，体脂秤不使用欧姆龙记录序号、设备时间或原始内容指纹。

AFU 绑定验证 FFB0／FFB2 后准备一个空基线块，其他生命周期两阶段握手不变；D8 历史未验证，不支持 `read`／`backfill`。OTA 和重置统一停止所有连接。设备扫描结果增加 `profile,hardware_id`，status.devices 的秤条目增加 `connected`。

REST 查询 `kind=body_composition` 返回体重和估算值及其状态；未指定 kind 时兼容旧客户端，默认血压。`PATCH /api/v1/devices/{id}` 接受 `adc_index:0|1`，仅影响新记录。个人资料及 `body_fat_pct=0` 缺测约定详见 [体脂秤说明](body-scale.md)。

稳定 D5 需同时满足 `raw[2]&0x80` 和 `raw[6]==2`；未锁定通知拒收。解析版本 `afu-tz-a1-v2`。测量响应增加 `weight_valid`；旧调试原文可见但不进入统计，体脂估算显示同样受有效性约束。

## Web 测量查询与实时更新

`GET /api/v1/measurements/latest` 按成员及指标分别选取最近有效设备测量，返回 `items`，每项包含 `member_id`、`member_name`、`device_id`、`metric`、`record_id`、`measured_at`、`value`、`value_secondary`、`unit`。`metric` 为 `blood_pressure`、`pulse`、`weight` 或 `body_fat`；血压的副值是舒张压，其他指标副值为空。支持 `member_id`、`device_id`、`kind` 和 `unassigned`；不指定 kind 时同时查询血压与称重，忽略时间窗口。未校时、未锁定体重及非 estimated 体脂不作为最新有效值；体脂可以来自较早记录，必须保留其自身时间。

`GET /api/v1/measurements/series` 沿用测量列表的成员、设备、类型及 `[from,to)` 时间筛选，每批返回最多 1000 个原始点与 `next_cursor`。按 `measured_at,id` 升序读取，后续请求保持筛选不变并传回游标，直到游标为空；首次查询的接收时间上界随游标保留。响应只包含图表字段，不含蓝牙原文。未校时记录仅在原记录表中显示；未锁定体重保留 `weight_valid=false`，前端将它绘为缺测断点，缺失体脂也不能把存储用 0 当作测量值。

趋势点的 `bmi` 来自锁定称重记录中已保存的正数 BMI（kg/m²），无有效值时为 `null`。体脂趋势共用原始测量时间，左轴显示估算体脂率（%），右轴显示 BMI。

Web 全站共用 `/api/v1/events/stream` 一条 SSE 连接。`change` 合并触发当前页面重新查询，`signals` 只使信号数据失效，`heartbeat` 每 20 秒报告连接活性；连接恢复和页面重新可见时补读。断线及超过 45 秒无活动的代理连接采用有界退避重连，断线期间每 30 秒兜底读取，保留上次成功结果。查询支持取消与旧响应隔离，自动更新保留未保存表单、分页、图例、缩放及设备展开状态。

页面 URL 的 `zoom_from`、`zoom_to` 使用 RFC3339 毫秒时间。图表仍保留完整基础数据范围，记录表和 CSV 将当前视野转为 API 的半开时间区间；末端毫秒包含在所选范围内。原有日期筛选、列表分页和统计接口继续兼容。设备列表另提供可空的 `last_measured_at` 用于摘要显示，不用添加时间冒充最近测量时间。

`GET /devices`、设备详情与新增设备响应增加可空的只读字段 `scale_number`（整数）。schema 6 自动为体脂秤分配并持久化编号，UI 使用 `S` 前缀及至少三位数字；创建请求不能指定编号，血压计为空。该字段独立于 BLE 身份及 MQTT 生命周期作用域。

Web URL 的 `period` 支持 `7`（最近 7 天）、`week`（本周）、`month`（本月）、`30`、`90`、`180`（最近半年）和 `365`（最近一年）。`week` 从上海时间本周一零点起算，`month` 从上海时间当月 1 日零点起算；`7`／`30`／`90` 为滚动天数窗口，`180`／`365` 分别按上海时间的 6／12 个自然月计算。这些快捷范围通过 API 的 `from` 下界筛选。日历自定义范围仍保存 `period=custom&from=YYYY-MM-DD&to=YYYY-MM-DD`，现有 HTTP 时间边界与日期表单字段格式保持兼容。

## 按成员 MCP 与私有 ChatGPT Tunnel

`/mcp` 继续使用无状态 Streamable HTTP，工具保持只读。健康数据、统计和文档工具必须提供 `member_id`，不能通过空筛选查询全员；`find_member` 仅以必填完整姓名精确查找 ID/姓名，不返回资料。移除 `list_members`、`get_device_status`，`get_member_profile` 的参数由 `id` 改为 `member_id`。文件读取额外校验 `id` 的成员归属。REST 的全员查询和设备管理语义不变，没有数据库迁移。

`compose.tunnel.yaml` 可选接入官方 Secure MCP Tunnel，通过出站 HTTPS 转发到本机 `/mcp`；不开放公网端口，不放宽 Origin 校验。页面响应原始图片合计限制为 6 MiB，以满足 tunnel 编码后的信封限制。配置和工具调用示例见 [MCP 接入](mcp.md)。

家庭概览“全员”按指标合并成员曲线，原始测量仍按 member_id 隔离，未归属数据不混入家庭曲线。全员不请求/显示最新值卡片；选择成员后显示个人最新值和适用参考范围，时间范围、URL 和自动刷新语义保留。

### AI 分享图

首页将当前选择的上海时间窗口（含图表缩放）作为 `[from,to)` 传给 `POST /api/v1/ai/analysis`。服务端从健康观察视图读取指定成员和指标的完整记录，向分析服务提供测量时间、指标、数值、单位和所选风格。心率采用血压计脉搏，缺测值保留为空。输入不含姓名、成员 ID、设备或备注。模型返回积极观察、需关注观察和插画提示。前端得到最近读数和随机草稿 ID。

`POST /api/v1/ai/image` 通过草稿 ID 使用同一批记录和插画提示调用生图服务。草稿在进程内保留 15 分钟，服务重启或生图地址更改后需重新分析。浏览器合成 PNG 供预览，用户可点击分享或下载。配置及接口字段见 `/api/v1/openapi.json`。

两套服务可独立设置 `extra_prompt`，分析服务还支持 `reasoning_effort`、`temperature` 和 `top_p`。未设置的推理或采样参数由服务商决定。有成员资料时，分析模型先结合最新读数、性别和最近一次所选测量时的周岁选择关注指标。仅有出生月份时标注约数。服务端仅接受本次有读数的指标标识符进入后续分析，出生日期和资料分析的自由文本不进入生图请求或海报。进度条按分析、插画、排版三个已完成阶段更新。

## 手动血糖记录

`POST /api/v1/members/{member}/observations` 和 `PUT /api/v1/members/{member}/observations/{id}` 沿用 `blood_glucose` 和 mmol/L。例如，早餐后 2 小时的记录可以这样提交。

```json
{
  "kind": "blood_glucose",
  "value": 7.8,
  "measured_at": "2026-01-02T09:30:00+08:00",
  "glucose_timing": "after_2h",
  "meal": "breakfast"
}
```

- `glucose_timing` 为 `fasting`（空腹）、`before_meal`（餐前）、`after_meal`（餐后，间隔未知）、`after_1h`、`after_2h` 或 `after_3h`。餐前和餐后可选 `meal`，取值为 `breakfast`、`lunch`、`dinner`。空腹不得指定餐次。其他指标不能携带非空血糖字段。
- 新表单要求选择时段。为兼容旧客户端，两个字段均缺失或为空值（`null`）时，新增血糖标为未标注，编辑已有血糖保留原标注。指定时段并省略餐次或传入 `null` 可清空餐次。改为其他指标时清空两个字段。
- 每次新增独立保存。写入响应、`GET /api/v1/health/observations` 和离线快照的 `observations` 返回两个可空字段。血糖图读取逐次记录，`health/statistics` 保留原汇总语义。手动录入不发送 MQTT 消息。

## 编辑与删除血糖仪记录

对 `source=device` 且 `kind=blood_glucose` 的记录，使用 `/api/v1/members/{member}/device-glucose/{id}`，其中 `id` 取自 `source_record_id`。仅允许操作当前属于该成员的有效血糖仪记录，其他记录返回 404。

- `PUT` 使用上方血糖请求格式，完整替换展示值、时间、时段、餐次和备注。时段与餐次均省略或传 `null` 时清除标注。返回统一指标记录，来源仍为设备。
- `DELETE` 返回 204。记录从指标查询、统计及后续离线快照移除。数据库保留原始读数、设备时间、指纹和审计信息。同一设备重传原记录时仍确认接收，不覆盖修正或恢复已删除记录。
- 数据库版本 9 新增可空字段。版本 10 放宽手动记录和血糖仪记录的时段约束，允许标注餐前。版本 11 新增间隔未知的餐后时段，保留已有标注。已有血糖无需重新导入。成员绑定仍使用原测量时间，编辑和删除均不向血糖仪发送指令。

## 自动备份 API

备份只由服务端执行，无新增 MQTT 主题、采集端指令或固件依赖。使用 `POST /api/v1/backups/unlock` 解锁后，将短时令牌放入 `Authorization: Bearer <token>`。除解锁外，所有备份请求均需令牌，使用 `POST /api/v1/backups/lock` 注销。该接口组不进入离线快照、IndexedDB 或 MCP。

`key` 返回一次性恢复文件，客户端通过 `activate` 仅回传文件摘要。`targets` 接受 WebDAV 或 S3 配置，`run` 只负责排队，完成状态从 `status` 和 `targets/{id}/history` 查询。`targets/{id}/verify` 可回读密文，或验证 CLI 回执。具体字段见 OpenAPI，存储布局见[自动加密备份与恢复](backup.md)。

## 罗氏智航自动采集

- 创建测量设备使用 `profile=roche-accu-chek-guide`、`model=Accu-Chek Guide`，指定广播地址与地址类型。服务端检查采集端的 profiles 声明。单人设备固定使用 `user_slot=1`，由成员绑定的有效期决定历史归属。
- `import_history` 仅在新增智航时可用。API 省略默认为 false，页面默认勾选。选择导入时首次 device_bind prepare 发送空基线，首次成功 commit 后清除此选择。其他绑定和数据重置必须得到完整快照才能准备基线。采集端本地 `POST /guide-pin` 从 0.3.16 起仅在显式智航配对期间接受一次六位数字，暂存于内存，待匹配连接请求输入后提交。断开、超时或结束即清除。GET 返回配对进度及事件状态码，不包含配对码。格式错误返回 400，无任务或重复提交返回 409，详见 [本机 OpenAPI](../firmware/openapi.json)。
- 蓝牙使用 [Glucose Service](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/GLS_v1.0.1/out/en/index-en.html)。先枚举主服务，限定特征和描述符搜索范围为唯一的 0x1808，不使用私有服务下同编号的控制点。启用测量 2A18、可选上下文 2A34 通知和 2A52 指示。RACP 发送 `04 01` 查询总数，非空时发送 `01 01` 请求全部读数。最多 720 条。仅完整响应计数一致时替换待上传快照。首次推送与历史返回按序号和基准时间合并。采集器不写仪器时钟，不请求删除历史。
- 复用 MQTT v2 measurements、acks 和现有实例、绑定、数据代次。raw_hex 是原始 2A18 小端字节，服务端按设备时区解析基准时间与有符号分钟偏移、SFLOAT 和浓度单位，统一保存 mmol/L。拒绝质控液、特殊值、无效日期及故障读数。原始测量和去重指纹不包含上下文。
- 固件 0.3.20 起，采集器按序号匹配声明带上下文的 2A18 与 2A34，仅把 [Meal 字段](https://btprodspecificationrefs.blob.core.windows.net/gatt-specification-supplement/GATT_Specification_Supplement.pdf#page=115) 的已知值放入 MQTT v2 可选整数 `glucose_meal_code`。1 对应 `before_meal`，2 对应 `after_meal`，3 对应 `fasting`。缺失、异常或无法匹配时省略，读数照常上传。带标记的消息 ID 包含标记以区分不同报文。服务端仅在首次插入智航读数且上下文标志有效时设置时段，不推断早午晚餐或具体小时数，不补写旧记录或覆盖用户编辑。
- 完整快照分批进入持久队列，队列已有 48 条时暂停追加智航数据，为其他设备留出空间。重启时可重放待上传文件。已排队进度与服务端 ACK 分离。补采清除已排队快照，保留基线及服务端历史。服务端按设备 UUID、原始序号和基准时间（raw[1:10]）计算唯一指纹，跨消息 ID 和上下文标志变化去重。对应健康指标为 `blood_glucose`、`source=device`，复用健康查询和离线快照。
