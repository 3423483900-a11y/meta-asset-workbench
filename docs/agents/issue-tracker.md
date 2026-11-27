# 本地任务追踪

每个功能使用一个 `.scratch/<feature>/` 目录。下文以 `.scratch/` 开头的路径均相对于项目根目录。

- 发布需求时，将规格写入 `.scratch/<feature>/spec.md`。首次发布时创建所需目录。
- 拆分实施任务时，每项任务单独写入 `.scratch/<feature>/issues/NN-<slug>.md`。每个功能内从 `01` 开始编号。
- 分诊时，在任务文件开头用一行 `Status: <标签>` 记录当前状态。标签见[分诊标签表](triage-labels.md)。
- 查找任务时，优先使用给定路径。按编号查找时，在对应功能的 `issues/` 目录内匹配。
- 讨论和补充信息按时间顺序追加到任务文件末尾的 `## Comments` 下。

## Wayfinder 探索任务

使用 `/wayfinder` 时，在 `.scratch/<feature>/map.md` 记录笔记、已有决定和待澄清问题。每个探索问题写入 `.scratch/<feature>/issues/NN-<slug>.md`，从 `01` 开始编号，正文写明要回答的问题。

- 用 `Type:` 记录类型，取值为 `research`、`prototype`、`grilling` 或 `task`。
- 在文件开头用 `Blocked by: 01, 02` 这样的行记录依赖。列出的任务全部为 `resolved` 后，依赖即已解除。
- 从尚未解决、无人领取且无阻塞的任务中选择编号最小的一项。先写入 `Status: claimed` 并保存，再开始工作。
- 完成后，把答案追加到 `## Answer` 下，设置 `Status: resolved`，并在 `map.md` 的已有决定中附上结论摘要和任务链接。
