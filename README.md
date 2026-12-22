# dsh-schedule-session-target

给 DSH 官方 `@deepseek-ai/dsh-schedule` 的定时任务增加一个选择：**到点后，这条任务在哪个会话里执行**。

- **关联会话**：不重定向，沿用官方任务的投递目标（默认）。
- **新会话**：每次触发都新建一个会话承载提醒，不继承原会话上下文，标题写成 `[定时] <任务名>`。

另外，控制条里的每条任务都可以 **立即执行**：不等定时、按当前设置立刻跑一次，但不会改动定时计划。

## 功能

### 执行会话

打开「自动化任务」看板后，页面底部会出现「执行会话」胶囊；展开后逐条列出任务，可切换「关联会话 / 新会话」：

| 任务状态 | 是否显示 | 说明 |
|---|---|---|
| `active` | 显示 | 正常参与下次触发 |
| `paused` | 显示，标注「已暂停」 | 任务未结束，恢复后沿用原有设置 |
| `ended` / 旧版 `inactive` | 不显示 | 已结束任务不会再触发，不应滞留在控制条里 |

每条任务还会显示任务名、重复规则、下次触发时间，以及「上次执行 → 会话」入口（点击可打开该会话）。

### 立即执行

- 鼠标点一下进入确认态，再点一次触发，避免误操作。
- 只投递一次提醒，不改计划：不推进下次触发、不改官方任务状态、不写官方运行记录。
- 按该任务当前的执行会话设置选择落点：
  - 关联会话：投递到任务绑定的目标会话；
  - 新会话：新建一个会话并投递进去。
- 手动执行的记录保存在插件自己的运行记录里，并标注「（手动）」。

## 界面示例

看板底部的「执行会话」控制条；下图为选择「新会话」并立即执行成功的状态：

![执行会话控制条与立即执行结果](docs/images/execution-session-bar.png)

点击「立即执行」后会先进入二次确认态，再点一次才真正触发：

![立即执行的二次确认态](docs/images/manual-run-confirm.png)

## 安装与卸载

### 安装

本包是标准的 DSH 组合包（`dsh.bundle`），运行环境需 Node.js 20 及以上（`engines.node >= 20`）。纯 JavaScript，无构建步骤。

```sh
# 从 GitHub 安装
dsh plugin --profile web add github:patentleather/dsh-schedule-session-target

# 或从本地 checkout 安装为 link
dsh plugin --profile web add ./schedule-session-target
```

也可以在官方「插件」选项卡点击「添加插件」，填入：

```text
github:patentleather/dsh-schedule-session-target
```

`dsh` 会把本包加入 profile 的 `dsh.profile.bundles`，并应用包内自带的 `cordis.patch.yml`。profile 不是 `web` 时换成实际名称。

### 更新

通过 `dsh plugin add` 或官方「插件」页安装后，可在终端更新：

```powershell
dsh plugin --profile web update dsh-schedule-session-target
```

更新后建议重启 DSH，否则可能不会加载新的宿主代码。

官方「插件」页的一键更新只支持 npm 注册表包，或固定到完整 commit 的 Git 包；本项目的 `github:patentleather/dsh-schedule-session-target` 跟踪默认分支，不会显示可更新，请用上面的命令更新（或卸载后重新添加）。

本地 checkout 的 link 安装直接在该目录 `git pull`，然后同样重启 DSH。

### 卸载

```powershell
dsh plugin --profile web remove dsh-schedule-session-target
```

> 本地 link 安装后，修改 `lib/`（宿主半区）需要重启 DSH 才会加载新代码；只改 `client/` 时刷新页面即可。控制条的设置保存在 `%DSH_HOME%\storages\schedule_session_target.json`（未设置 `DSH_HOME` 时为 `~/.dsh/storages/…`），与官方 `schedule.json` 同级。

## 工作方式

插件不修改任何官方文件，只在宿主启动时包装 `sessionController.resolveAgent`：

```text
官方 ScheduleRuntime 到点
  → sessionController.resolveAgent(会话 id)   ← 插件只包这一层
  → 提醒投递 / sessions.flush() / 回执 / 推进下次触发
```

当且仅当某个会话存在「新会话」模式且任务此刻到点时，插件新建一个会话，并把新会话的 agent 交回官方运行时；其余情况直接调用原方法。若新建会话失败，会自动退回关联会话投递，提醒不丢。官方任务目录、定时器、运行记录和看板仍由官方维护。

## 兼容与行为说明

- 适配官方当前任务目录：会话身份读取 `target.sessionId`（`kind: "session"` 或首次投递前的 `new_once`），同时兼容旧版顶层 `sessionId`。
- 同一会话下同一时刻到点的多条周期性任务，官方会合并成一批投递；插件遵循这一分批语义。
- 新会话不携带原会话的对话上下文；新建时会尽量继承目标会话的 `cwd` 与 `agentPreset`，取不到时由宿主使用默认值。
- 关闭或卸载插件即回到官方行为。重定向依赖 `sessionController.resolveAgent` 这个非公开接缝；官方若改动投递实现，可能退回不重定向的官方行为。

## License

MIT
