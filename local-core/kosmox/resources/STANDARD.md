# KosmoX 本地项目约定 · 第 1 版

从项目根目录的 `KOSMOX.md` 开始。项目身份和所采用的指引摘要保存在 `.kosmox/project.json`。指引的本地副本分别为 `.kosmox/guides/STANDARD.md` 和 `.kosmox/guides/SKILL.md`。在能运行 KosmoX 的 Python 环境执行 `python -m kosmox guide PROJECT`，即可核验项目固定的指引，从返回的 JSON 中读取 `standard` 和 `skill` 两段正文。将下表中的大写参数替换成实际值。目录或标题含空格时，请用引号括起。

| 研究者要做的事 | 命令 | 留给下次工作的材料 |
| --- | --- | --- |
| 将一个本地目录初始化为项目 | `python -m kosmox init PROJECT` | 项目身份 `project_id` 和人可读的项目入口 |
| 围绕一个问题建立工作 | `python -m kosmox work PROJECT TITLE` | 此项目中的 `work_id` |
| 换一个会话后列出已有工作 | `python -m kosmox works PROJECT` | 项目中各项工作的标题、创建时间和 `work_id` |
| 登记一份 Floquet 归档目录 | `python -m kosmox register PROJECT ARCHIVE` | `artifact_id`、固定的 `revision` 及其 `representation` |
| 对选定的正一阶边带计算方向性 | `python -m kosmox run PROJECT WORK_ID ARTIFACT_ID REVISION --harmonic 1` | 此次 `run_id`、发起 Work、实际输入与选区、方法修订、结果和输出修订 |
| 回到一项工作，查找它的运行 | `python -m kosmox show PROJECT WORK_ID` | 该 Work 已记录的运行 ID |
| 核对某次运行的具体所得 | `python -m kosmox show PROJECT WORK_ID RUN_ID` | 可与上一份交接记录比对的运行和输出 |

**研究归属。** 打开同名项目、重排数据或切换会话后，继续使用交接时记录的项目、Work、成果 ID 和修订。固定的选区由所用数据表示及其科学坐标共同解释。重算会产生一次新的 Run。回看旧结果时使用原 Run ID。

**科学解释。** 本例读取端口谱的指定谐波，分别汇总上侧和下侧的出射偏振通道。两侧读数是入射功率分数，方向性是两侧之差除以两侧之和。交接科学判断时，列出使用的输入修订、谐波、单位、运行和适用范围。科学执行失败时，从错误中的 `run_id` 查回失败记录。若请求被判为项目归属不符，先核对项目与已有引用。成功运行仅证明取得了相应计算结果。
