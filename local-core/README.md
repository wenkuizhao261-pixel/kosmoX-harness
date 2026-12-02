# KosmoX 本地科研工作台

Windows 上双击 [Start-KosmoX.cmd](Start-KosmoX.cmd) 启动桌面。首次准备环境使用 uv、Python 3.12 和 Node.js 22.12 或更高版本。启动进入研究总览，左侧按项目展开工作与原生会话，右侧列出最近打开的项目和研究进展。首次使用可点“研究样例”。点击已有会话后，中间显示研究工作和科学视图，右侧打开所选会话。可在“图谱”“运行与记录”和“材料”间切换。

当前本地桌面可选择 OpenCode 或 Codex。正式对话沿用本机各自的模型配置。桌面通过版本化本地接口读取项目与研究记录，适配器通过绑定当前 Work 的 MCP 工具读写科研材料。工作台、会话适配器和计算服务可分别验收。

这是一份可独立运行的命令行程序。研究者或有项目访问权的 Agent 可以创建 Work，登记本地端口谱，按固定材料和谐波做方向性分析，从原 Work 查回运行依据。开发和验收环境为 Windows x64、CPython 3.12.14 和 NumPy 2.2.6。

## 运行演示

在本目录打开 PowerShell，使用 uv 从锁定依赖建立环境并运行。

```powershell
uv sync --locked --python 3.12
uv run --locked python demo.py
```

首次准备环境需要能取得 Python 和依赖。演示会在新的临时目录生成两个项目、工作和结果，最后打印 `RESULT.md` 的位置。要指定保存位置，请传入尚不存在的目录，例如 `uv run --locked python demo.py --out demo-output`。读数来自两份已保存的归档，程序按端口标签选择谐波，取原始复振幅计算两侧功率和方向性。归档来源和八份原始文件的 SHA-256 见 [输入清单](fixtures/manifest.json)。

## 用自己的项目操作

下面的命令产生正常产品记录，每一行都可以在新进程中执行。

```powershell
$projectDir = Join-Path $env:TEMP ("kosmox-study-" + [guid]::NewGuid().ToString("N"))
uv run --locked kosmox init $projectDir
$work = uv run --locked kosmox work $projectDir '侧带分析' | ConvertFrom-Json
$spectrum = uv run --locked kosmox register $projectDir fixtures/uniform_tensor | ConvertFrom-Json
$run = uv run --locked kosmox run $projectDir $work.work_id $spectrum.artifact_id $spectrum.revision --harmonic 1 | ConvertFrom-Json
uv run --locked kosmox show $projectDir $work.work_id $run.run_id
```

接手项目的人或 Harness 从项目根的 `KOSMOX.md` 进入。执行 `kosmox guide PROJECT` 读取项目固定的 Standard 和 Skill，`kosmox works PROJECT` 列出已有工作，`kosmox show PROJECT WORK_ID` 列出该工作的 Run。成功命令向 stdout 返回 JSON。请求失败返回非零退出码和 JSON 诊断；已经受理的计算遇错还会返回 run_id，可用 show 读取原记录。

## 实际保存的内容

| 位置 | 记录 |
| --- | --- |
| `.kosmox/project.json`、`.kosmox/guides/` | 项目和本地工作副本的身份、项目采用的 Standard 和 Skill 正文及其摘要 |
| `.kosmox/inputs/<artifact>/<revision>/` | 按本次输入四个成员的字节固定快照及摘要。同一源目录登记新版后，两版均可读取 |
| `.kosmox/works/<work>/work.json` | 工作的稳定身份、项目归属、标题和创建时间 |
| `.kosmox/works/<work>/runs/<run>/` | 请求文件记录发起的工作、输入、选区、方法源码摘要和环境。完成后写入结果文件及最终收据，失败时记录诊断。受理后异常终止且无最终收据时，查回状态为 unknown |

每次主动运行生成独立 Run。查看历史只读取现有收据，并校验成功产物的摘要。本版的材料身份按项目与注册时的源目录建立，同一目录重新登记会保留旧修订。方法固定到本发行物内的领域适配器，输入是已保存的有限均匀薄板端口谱。

运行环境面向可信的本机项目目录。桌面和 MCP 使用带版本的服务接口，同主体、同参数和同请求键重投可查回原 Run。API 管理的本机异步任务随宿主退出停止。目录复制后的身份重新绑定和多用户系统级隔离需另行验证。

## 验证

```powershell
uv run --locked python -m unittest discover -s tests -v
```

领域测试覆盖真实参考读数、偏振分量、输入损坏、缺通道及零分母。命令行测试用新进程检查同名工作、输入覆盖后按旧版重算、失败记录，以及项目固定的指导文件。源码归属与 MIT 许可见 [领域读取器](kosmox/floquet.py)。

可选的 [OpenCode 接手验证](verification/opencode-handoff.cjs) 使用 Windows OpenCode CLI 2.2.5、独立的会话配置和本机测试回复服务。先运行演示，再执行 `node verification/opencode-handoff.cjs "演示输出目录/A"`。脚本校验四次原生读取所返回的 Standard、Skill、Run 收据及输出正文。其他安装位置可通过 KOSMOX_OPENCODE 指定 CLI 的绝对路径。这个验收测量原生工具和项目记录的对接。
