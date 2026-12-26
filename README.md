# 协调看板（中文版）· Coordinator Board for Orca

> 本项目是 [hseunghwan/orca-coordinator-board](https://github.com/hseunghwan/orca-coordinator-board) `v0.13.3` 的**简体中文二开版**（MIT 许可）。
> 保留原项目的全部功能与权限模型，界面与内置提示词改为简体中文，并默认使用中文；仍可在看板设置中切换 English。

按项目归集 Orca 中的智能体会话，把正在等你处理的**提问、权限请求、可合并的 PR** 放进同一个决策队列；可以在右侧栏或全屏看板中直接回复，而不用逐个翻标签页。

## 功能

- **统一决策队列**：权限请求、提问、以确认请求结束的会话、可评审/合并的 PR，按紧急程度和等待时间排序。
- **原地回复**：卡片显示会话最近输出与协调者建议；选项按钮只填入回复，你审阅、修改后发送（⌘/Ctrl+Enter）。
- **三种视图**：**收件箱 Inbox**（列表与详情）、**专注 Focus**（一次一条，`J` / `K` / `S` 快捷键）、**矩阵 Matrix**（项目 × 会话状态）。
- **右侧栏面板**：不离开编辑器即可回复；状态栏显示等待处理的数量。
- **协调者智能体（可选）**：启动/指定协调者会话，生成摘要、推荐答复并分派 Worker。
- **决策记录**：单选题、多选题、依据与历史；忙碌会话的回复会排队，回合结束后发送一次。
- **PR 合并**：确认目标分支、已评审 HEAD 和检查状态后，可在看板直接合并；也可转为 draft 或关闭。
- **任务跟踪**：记录协调者分配的任务、完成标准、验证与退回（`verify`）。
- **图片**：回复、提问与协调者请求最多附带 4 张图片。
- **中文界面**：右侧栏、全屏看板、状态栏与内置提示词均已中文化；设置中可切换中文/English。

## 安装

需要 Orca `1.4.259` 及以上版本，且已开启插件系统。

从 GitHub 安装：

```sh
orca plugin install yaowanli/orca-coordinator-board-zh
```

Orca 会先列出插件所需的权限与指纹；确认仓库和访问范围后，使用 Orca 打印的 `--approve` 命令重新执行即可。

也可以从本地目录开发/安装：

```sh
git clone https://github.com/yaowanli/orca-coordinator-board-zh.git
cd orca-coordinator-board-zh
npm ci
npm run build
orca plugin install .
```

## 使用

1. 安装并批准插件后，打开右侧栏的 **协调看板**，或点击状态栏的 **看板**。
2. 首次使用点击 **打开看板**，在设置中选择要管理的项目并返回看板。
3. 在看板设置中可以随时切换界面语言（中文 / English）。
4. 协调者、PR 合并与任务跟踪等完整用法与原项目一致，见原项目 [README](https://github.com/hseunghwan/orca-coordinator-board)。

## 中文二开说明

- 将原 `v0.13.3` 的界面文案与内置提示词由韩文/英文双语本地化为中文/英文双语，默认语言改为中文。
- 面板 `translator` 与看板语言设置均支持 `zh` / `en`；看板语言默认 `zh`。
- 智能体提问检测与决策摘要正则补充了中文表达。
- 原有权限申请（`trusted-worker`、工作区、终端、会话等）保持不变。
- 已知限制：上游自带的单元测试仍按韩文文案断言，尚未全部迁移为中文断言；插件构建与运行不受影响。

## 开发

```sh
npm ci
npm run typecheck
npm run build
orca plugin validate .
orca plugin check .
```

## 许可与致谢

- 原作者：[hseunghwan](https://github.com/hseunghwan)，原项目：[orca-coordinator-board](https://github.com/hseunghwan/orca-coordinator-board)（MIT）。
- 本二开版同样以 [MIT](./LICENSE) 许可发布；原始版权与第三方声明见 [LICENSE](./LICENSE)、[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
