# Windows 工作台

日常使用双击 [Start-Workbench.cmd](Start-Workbench.cmd)。它启动独立的 Windows Tauri 应用 [ai4s-workbench.exe](../../target/kosmox-steps-v1/debug/ai4s-workbench.exe)。工作台使用自己的应用标识 com.kosmox.ai4s.desktop，默认将项目与配置保存在 %LOCALAPPDATA%/KosmoX-Desktop 中。原生窗口通过 Tauri 命令创建、导入和打开项目。

进入一项 Work 后，在中央工具栏打开「端口谱」。选择已登记的谱，或填写本项目内含 request.json、result.json、arrays.npz、material.npz 的归档目录。曲线与表格按同一数据修订并排打开；点选任一谐波后，两侧按相同出射偏振显示读数。可把固定选区加入对话草稿，也可从工作台提交方向性计算并查看运行收据。

本机第一次构建或恢复桌面可执行文件时，在仓库根目录运行脚本。桌面需要 Windows WebView2 Runtime。构建工具与资源位置可通过脚本参数提供。

```powershell
.\scripts\kosmox\Build-Desktop.ps1
.\scripts\kosmox\Start-Workbench.cmd
```

桌面与同目录的运行资源共同使用。复制到其他机器时需要准备完整的应用资源和 Python 环境。

## Gateway 网页版

双击 [Start-Web-Workbench.cmd](Start-Web-Workbench.cmd) 可启动本地 Gateway 和专用浏览器窗口。网页模式默认地址为 `http://127.0.0.1:46172`。在启动控制台按 Ctrl+C 可关闭本次 Gateway 和它启动的 OpenCode。

首次启动会检查科研 Python 环境，需要时调用 [Install-Core.ps1](Install-Core.ps1) 校验并安装随仓 wheel。当前版本使用 `runtime/kosmox/.venv-0.1.10/Scripts/python.exe`。在 Gateway 中新建项目时使用的运行时资源来自当前工作树，科研工具的子进程继承 `KOSMOX_PYTHON`。

项目保存在 `%LOCALAPPDATA%/KosmoX-AI4S/projects`；独立配置、模型登录和浏览器数据位于同一目录下相应的子目录。首次使用模型时，在此工作台的独立配置中设置提供方。创建项目与浏览本地页面无需商业模型。

要运行第二个独立实例，可从仓库根目录指定另一组端口与应用目录。用于自动化时可以省略浏览器窗口。

```powershell
.\scripts\kosmox\Start-Workbench.ps1 -Profile 'D:\KosmoX-Research' -Port 46180 -NoBrowser
```

## 从当前源码构建 Gateway 与上游前端

本机使用 Node.js 24、pnpm 9.4.0、Rust 1.100.0、Visual Studio 2022 x64 C++ Build Tools 和 OpenCode 2.2.5。在仓库根目录执行下列命令，替换 OpenCode 可执行文件的位置。

```powershell
.\scripts\kosmox\Build-Workbench.ps1 -OpenCodeExe 'D:\Tools\OpenCode-2.2.5\opencode.exe'
.\scripts\kosmox\Start-Workbench.ps1
```

构建脚本先按 `pnpm-lock.yaml` 安装依赖并生成 `apps/desktop/dist`，再按 `Cargo.lock` 编译 `target/debug/osd.exe`。OSD 将当次页面和资源嵌入可执行文件。[上游构建实现](../../crates/osd-cli/build.rs)

启动时按上游资源名称挂接本仓源码中的插件、Agent 定义、Skill 和研究指引。已经拉取的外部 Skill 包会一起挂接。重复启动相同端口和应用目录时，会打开同一运行实例。[资源映射](Prepare-Resources.ps1)
