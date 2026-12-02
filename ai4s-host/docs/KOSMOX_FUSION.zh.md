# KosmoX Windows 融合版

新版[画布桌面](../scripts/kosmox/Open-Canvas-Desktop.cmd)从研究首页进入项目，再从项目的 Work 接续会话。首页与项目总览在 Dim0 画布上按固定区块排列，长列表可展开。宽屏默认显示左侧浮动导航，收起后为工作区留出更多空间。进入 Work 后，材料可自由摆放，科研 Agent 浮在右侧。设置入口打开十一项原有分区。要构建此 Windows 版本，运行 `Build-Desktop.ps1 -CanvasDesktop`。

已有项目中若保存了无法匹配到原生会话的轨迹，打开时会显示历史不可用，并提供“返回画布”。需要重试的加载提示仅用于恢复历史。研究摘录来自实际消息或工具记录。

双击[启动科研桌面](../scripts/kosmox/Open-Fusion-Workbench.cmd)，在首页进入「Optical transmission」试用 Work。启动器优先打开本机验收使用的独立项目配置。`--empty` 可以进入另一份预览配置。画板的入口、标签页标题和图标使用 KosmoX 与深研科技的现有标识；原版绘图工具、文档文件名和第三方许可随包提供。

## 数据在哪里

- 项目文件夹保存研究者的源文件。每个 Work 的 `collaboration.sqlite` 保存页修订、行级变动、材料修订、用户选定的引用块和 Agent 发布收据。图件和其在各页上的摆放可分别定位。在对话里引用时会绑定当时选中的版本和锚点。
- 打开旧试用页时，宿主识别原存档格式。写入新版本时导入原版作为历史基线。也可用 `osd canvas-storage migrate --project ID --work ID --state-dir STATE` 提前逐页导入。重复执行会核对相同基线。用 `canvas-storage export-legacy` 加 `--output` 指向新的绝对目录，可导出活动页面和恢复清单。旧版暂不认识的能力采用、作业和引用块仍以新版记录为准。
- 首页近期查询读取实际步骤事件和科研收据，再对 Work 排序。命令 `osd recent-works --state-dir STATE --limit 30` 支持跨项目分页。普通文件目录与管理目录可分开。profile 中的近期记录索引可重建。
- 科研核心 0.1.4 兼容原 0.1.3 记录，在受理请求时可指定步骤和约定修订。受管计算的所有者随桌面维持，与页的切换独立；无法确认的终态标为未知。原生会话继续由各 Harness 管理。能力采用、离线批次、成员核验和重复接收的命令见[本机调用说明](KOSMOX_WORK_EXCHANGE.zh.md)。

## 验证范围

Windows 桌面验收使用临时合成项目。界面内已跑通绑定约定的计算、同一候选原位更新、固定单元格加入已有草稿、PDF 与 PowerPoint 的指定页，以及在同一 Python 内核执行两个 Notebook 单元。PDF 渲染需要 Poppler，Notebook 本轮核实的是本机 Python 和文本结果。画板和 Mini-app 的标题、图标、许可和离线装载检查可用[打包说明](../runtime/canvas/README.md)复跑。桌面和 CLI 使用同一份锁定的画板资源。

三个旧格式的真实试用页在临时项目中完成了历史读取、重复迁移和导出。两个 Windows 进程从同一页修订写入时，只有一方能提交。另以 128 项合成 Work 分页查询，检查排序与唯一性；大图六处摆放及挪动使用去重存储，整页 JSON 的传输和序列化时间仍会随页大小增长。[性能记录](kosmox-performance-after.json)

无界面绘图发布已用真实 OpenCode 进程和本机固定测试模型核对。共享和交付走本机两个 Work 的离线链路，原生轨迹由调用方提供导出文件；生产服务器接收和传输需要单独联调。资源库目录覆盖已接入的提供方。首页和资源抽屉的整体视觉调整属于后续界面工作。[绘图收据](kosmox-canvas-publication-acceptance.json) · [36 次交付调用](kosmox-work-exchange-acceptance.json)
