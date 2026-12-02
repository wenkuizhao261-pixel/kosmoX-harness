# 工作区后端的本机调用

这些命令使用 KosmoX 的项目注册范围、安装的 0.1.4 科研服务和本地文件。启动桌面时会配置科研解释器。直接使用命令行时，可将 `KOSMOX_PYTHON` 设为该解释器的绝对路径。

```text
osd work-exchange <action> --project <宿主项目 ID> --work <Work ID> --state-dir <桌面 state> --resources <桌面资源目录>
```

参数对象从标准输入读取，结果使用 JSON。写操作带 `requestId`，同一请求重试返回原收据。跨 Work 操作使用 `from: { projectId, workId }`，源项目与目标项目都须在本机注册。Work 的 `exchange.sqlite3` 保存固定版本、资格记录、发布记录、采用历史和离线包。

| 操作 | 主要参数 | 结果 |
| --- | --- | --- |
| resources | 空对象 | 当前随包 Skill、专家、科研能力、已配置的 SSH/Slurm 机器及本 Work 的采用关系。保存的机器显示上次配置，实时可达性由机器探测提供。 |
| candidate | capability、path、purpose，可选 runId | 固定工作区源文件，返回候选摘要。 |
| qualify | candidate、checks、applicability、limitations | 检查须引用本 Work 的真实通过记录。checks 每项含 stepId、checkId、case，分别选择独立样例 independent 和负例 negative。此操作由评审者确认所选证据适用于该版实现。 |
| release | qualification、version | 发行记录固定实现、候选及资格证据。 |
| adopt | from、release | 接收 Work 保存该版实现和证据，自己的后续使用可精确指回该版本。 |
| implementation | release | 返回所采用实现的版本摘要和 base64 文件字节。 |
| seal | steps、threshold、exports | 已结束步骤积累到指定数量后封包。exports 是本次调用提供的原生会话导出，各项含 runtime、nativeId、complete、turns。该批未关联的讨论被跳过。工作点、环境、文件和共用会话均按内容摘要核验并去重。 |
| receive | from、batch | 离线核验复制到另一 Work，生成内容回执。相同请求可以重放，损坏或不足的材料会给出错误。 |
| read、history、batch-member | kind 与 revision，或 batch、member、offset | 读取指定记录、枚举本 Work 历史、分页取回某批的确切成员。 |

数据交付在本机完成，实际远程传输、账户级接收授权和供应商原生导出器另由部署接入。这次运行没有联系生产服务器。[本地 CLI 验收](kosmox-work-exchange-acceptance.json)

## 将 Agent 结果发回一页画布

OpenCode 使用宿主插件的 `kosmox_canvas_publish`，提供 workId、pageId、objectId、sequence 和相对文件路径，可附已知的 SHA-256。原生会话 ID 由插件补入。工具可在没有窗口时发布。第一阶段序号为 1，同一张图沿用对象 ID，后面每次加 1。结果在文件字节已经保存后发布。相同版本的重复请求会返回同一收据。

```text
osd canvas-results --project <宿主项目 ID> --work <Work ID> --page <页 ID> --state-dir <桌面 state>
```

该查询返回本页各候选的最新已提交修订，以及可打开的新页。桌面当前页定期读取新收据、从固定版本恢复字节、显示对应对象。切页时其它页的结果继续保存在原 Work。原生会话、插件与本机测试模型的回放可见[发布验收](kosmox-canvas-publication-acceptance.json)。
