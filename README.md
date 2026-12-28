# FlowCore

**FlowCore 是一款可在内网独立运行的多用户大纲笔记应用。** 把想法写成一行，按 Tab 拆出层级。需要跟进时，把这一行变成待办、放进看板，或给它安排日期。大纲、看板和日历读取同一份数据。

[直接试用](#直接试用) · [快速启动](#快速启动) · [Docker Hub](#docker-hub) · [使用示例](#使用示例) · [功能清单](#功能清单) · [搜索语法](#搜索语法) · [快捷键](#常用操作) · [技术架构](#技术架构) · [网络与数据维护](#网络与数据维护) · [开发与测试](#开发与测试) · [部署手册](DEPLOY.md)

![FlowCore 大纲。城市声音地图项目包含分层计划、勾选状态、标签、重复任务、备注、高亮和内部链接](docs/screenshots/outline.png)

## 项目背景

一条「去老码头录一段汽笛声」的任务，最初可能写在周计划里，后来要放进采集看板，还要能在当天的日历里查到。如果三个地方各维护一份文字，改期、补充备注或标记完成时，很容易漏掉其中一份。

FlowCore 借鉴 WorkFlowy 的大纲交互，让**节点**成为最小的组织单位。每个节点都有稳定的 ID，可以容纳正文、备注、子项和附件。点击圆点就能把一个节点当作整页使用。通过**镜像**，同一条任务可以同时出现在周计划和看板里，修改任意一处都会更新原节点。

项目面向需要在个人服务器、NAS 或企业内网保存笔记的用户。运行时只需一个服务进程和一个可写目录。浏览器从同一服务获取页面、脚本、样式和图标，数据由自托管实例保存。安装完成后，局域网内的使用无需访问外部 CDN、字体服务或云数据库。浏览器仍需要连接到这台服务器。

## 直接试用

在登录页点击 **直接试用**，系统会用预置的 `test` 账号打开大纲，无需注册或填写用户名和密码。点击标题旁的「共享试用」可查看账号或退出。

**所有试用访客共用一个工作区。** 笔记和附件会保留，其他访客也能查看、修改或删除。请使用示例数据，私人内容请登录个人账号后再记录。

<details>
<summary>查看手机登录页</summary>

![登录按钮下方的直接试用入口及共享提醒](docs/screenshots/trial-login.png)

</details>

管理员可在「用户管理」中点击「停用试用」，隐藏入口并使现有试用会话失效。重新启用后可继续使用原有试用数据。试用账号不能修改密码、获得管理员权限或打开要求登录的分享。若数据库中已有名为 `test` 的普通用户或管理员，系统会保留原账号并关闭免密入口。

## 快速启动

### Docker Hub

[自动构建与部署](docs/ci-cd.md) · [查看 GitHub Actions 运行记录](https://github.com/otrewyi191/flowcore/actions/workflows/flowcore.yml)

| 入口 | 用途 |
| --- | --- |
| [公开仓库 · otrewyi191/flowcore](https://hub.docker.com/r/otrewyi191/flowcore) | 查看镜像主页，可匿名拉取 |
| [Tags · 版本列表](https://hub.docker.com/r/otrewyi191/flowcore/tags) | 核对版本、平台和镜像摘要 |
| [General · 仓库管理](https://hub.docker.com/repository/docker/otrewyi191/flowcore/general) | 维护者登录有权限的 Docker Hub 账号后管理仓库信息 |

镜像支持 **Linux amd64 和 arm64**。部署主机只需能运行 Linux 容器的 Docker 环境。镜像内已包含前端、Rust 服务、SQLite 和中文搜索引擎。

> 新版默认开启[直接试用](#直接试用)。如果只供内部成员使用，请先在本机登录管理员账号，进入「用户管理」停用试用，再开放网络访问。

| 选择 | 用途 |
| --- | --- |
| `otrewyi191/flowcore:sha-c588b13` | 以下命令使用的版本，包含「直接试用」及管理员开关 |
| `otrewyi191/flowcore:latest` | 流水线完成线上健康检查后更新 |
| `otrewyi191/flowcore:sha-<完整提交号>` | 按提交定位流水线构建的镜像，线上部署使用对应的镜像摘要 |
| `otrewyi191/flowcore:p3.6` | 保留的上一版，不包含试用入口 |
| [离线归档与单文件程序](DEPLOY.md) | 在可联网机器上构建或导出，再传入隔离网络 |

<details>
<summary>按摘要固定包含试用入口的镜像</summary>

如需部署完全相同的镜像，可把下面的完整引用用于 `docker pull` 和两处 `docker run`。该摘要对应两个平台共用的镜像索引，构建时的 Git 提交为 `c588b13`。

```text
otrewyi191/flowcore@sha256:833e7ce4c82be8483c584caea0b4ec808446a921b3a7104c08ba93f11a80e576
```

</details>

### 首次创建管理员

以下命令在 Bash 中运行。示例使用一个新的命名卷 `flowcore-data`。已有数据卷并且已创建管理员时，直接进入下一节。初始密码至少 8 个字符，请单独保存。

```bash
docker pull otrewyi191/flowcore:sha-c588b13
docker volume create flowcore-data

export FLOWCORE_ADMIN_USER=admin
read -r -s -p '设置 FlowCore 管理员密码 ' FLOWCORE_ADMIN_PASS
echo
export FLOWCORE_ADMIN_PASS

docker run -d --rm --name flowcore-init --network none \
  -e FLOWCORE_ADMIN_USER -e FLOWCORE_ADMIN_PASS \
  -v flowcore-data:/data otrewyi191/flowcore:sha-c588b13

unset FLOWCORE_ADMIN_USER FLOWCORE_ADMIN_PASS
```

稍等几秒，运行下面的命令。检查返回 `ok` 后，临时容器会停止并自动移除，管理员记录保留在数据卷中。若刚启动时连接失败，可稍后重试。初始化期间没有发布任何端口。

```bash
docker exec flowcore-init /flowcore healthcheck && docker stop flowcore-init
```

### 启动常驻服务

确认初始化容器已停止，再挂载同一个卷。常驻容器无需传入初始密码。

```bash
docker run -d --name flowcore --restart unless-stopped \
  -p 127.0.0.1:18080:8080 \
  -v flowcore-data:/data otrewyi191/flowcore:sha-c588b13
```

打开 [http://127.0.0.1:18080](http://127.0.0.1:18080)，使用 `admin` 和刚才设置的密码登录。点击右上角齿轮「设置与工具」，可修改密码、创建成员或导入笔记。

```bash
docker exec flowcore /flowcore healthcheck
docker logs --tail 30 flowcore
```

上面的端口映射只供宿主机访问。若反向代理与 Docker 在同一台机器，可将请求转到 `127.0.0.1:18080`。需要跨设备访问时，请先阅读[网络与数据维护](#网络与数据维护)。

## 使用示例

以下截图来自桌面和手机尺寸的浏览器，使用独立测试库中的示例项目「城市声音地图」。要使用每日大纲，请拉取发布后的 `latest` 或固定到对应提交的镜像。新账号的笔记区为空，可以用下面的文字创建一个精简版。

### 从文字生成大纲

在桌面点击搜索框旁的笔形按钮，手机上点右下角的笔形按钮，也可以按 `Ctrl / ⌘ + Shift + 空格`。将下列文本粘贴到「快速记录」，点击「存入收件箱」。点收件箱里第一项左侧的圆点，即可查看下级内容。

```markdown
城市声音地图
  # 本周采集计划
    - [x] 确认清晨轮渡的首班时间 #外采
    - [ ] 去老码头录一段汽笛声 #外采
      > 提前 20 分钟到场。先录远景，再到栈桥下补一段近景。
    - [ ] 整理茶馆采访的文字稿 @小林
  # 声音手记
    - 把早市的叫卖声留作开场 #剪辑
```

普通文本每行生成一个节点，空格或 Tab 决定深度，缩进的 `>` 行作为备注附在上一项上。收件箱只列出待整理的顶层节点。将它移动到某个项目下，或在左侧三点菜单选择「移出收件箱」，原笔记仍会保留。

| 手机大纲 | 快速记录 | 条件筛选 |
| :---: | :---: | :---: |
| ![手机浏览器中的分层任务与备注](docs/screenshots/phone-outline.png) | ![快速记录识别出三个节点](docs/screenshots/phone-capture.png) | ![手机端选择待办类型和完成状态](docs/screenshots/phone-filters.png) |

### 让同一条任务出现在看板里

1. 返回「全部笔记」，新建「采集看板」，进入后创建「待踩点」「正在录制」「剪辑与审听」三个直接子项。
2. 点击标题旁的 `···`，切换到看板视图。三个子项变成列，列的直接子项成为卡片。
3. 回到周计划，打开「去老码头录一段汽笛声」的节点菜单，选择「镜像到」，搜索并选中「正在录制」。
4. 在卡片上改备注，再回周计划检查原节点。拖动镜像卡片到另一列只改变镜像所在的位置。

![采集看板的三列。正在录制列第一张卡片是周计划里的镜像](docs/screenshots/board.png)

| 目的 | 操作 | 后续行为 |
| --- | --- | --- |
| 多处编辑同一内容 | 输入 `((` 插入镜像，或按住 Shift 拖动 | 共享原节点内容。在镜像位置选择「移除镜像」只移除该引用 |
| 从现在起独立维护 | 在镜像菜单选择「解除镜像」 | 在当前位置创建独立副本，后续修改各自保存 |
| 在段落中提及其他页面 | 输入 `[[` 或 `/link` | 链接文字跟随目标改名，可从目标查看反向链接 |
| 重复执行相似流程 | 将清单设为模板，用 `/template` 实例化 | 复制子树并重置完成状态，适合每次外采前的准备工作 |

<details>
<summary>查看节点命令菜单，以及如何用键盘操作</summary>

桌面端将鼠标移到某一行，圆点左侧会出现 `···`。单击打开该行的菜单，拖动可以排序，按住 Shift 拖动可以创建镜像。普通笔记左侧显示圆点，原笔记和它的所有镜像都显示实心菱形 `◆`。点圆点或菱形可进入笔记。打开左侧菜单可查看镜像位置、评论、附件和反向链接。还没有子项时，光标会直接落在标题下的第一行，输入即可新建子项。只浏览再返回不会产生空白记录。菜单按当前权限显示可用操作，支持搜索、转换类型、写备注、移动、分享、导出和管理子项。

在行首或空白字符之后输入 `/` 或 `\`，键入命令关键词。用方向键选择，Enter 或 Tab 执行，Esc 返回。`/mi` 优先匹配「镜像到」，`/mirror` 选中「复制镜像」。手机上左滑笔记会在同一行露出快捷栏，首项可把笔记移到明天。移动普通笔记后可从提示中查看目标日期或撤销。点快捷栏的 `···` 可打开完整菜单。

![笔记左侧的三点菜单与高亮的当前行](docs/screenshots/commands.png)

</details>

### 每日大纲和月历

按 **Alt + T**，点工具栏日历图标，或在侧栏点「今天」或「Calendar」，都会按浏览器本地日期打开今天的笔记。第一次打开某一天时，FlowCore 会在个人大纲中补齐 `Calendar → 年 → 月 → 日`。只创建用到的日期，同一天再次打开会回到同一个节点。自建的同名笔记不受影响。

![今天的普通笔记、单行日期条和按年月日展开的目录](docs/screenshots/journal.png)

- **选日期**　左右箭头切换前后一天，也可以横向滚动日期条。日期下方的小点表示已有子项或备注。点中间的日历图标打开月历，点某天直接进入，或输入日期后点「打开笔记」。
- **写笔记**　点 `+` 新建子项，照常用 Enter、Tab 和拖拽调整层级。侧栏点三角可逐层展开目录，点年份或月份能查看对应分支。当天笔记支持改名、收藏、分享和搜索。
- **移入日记**　从笔记的 `···` 菜单选「移到今天」「移到明天」「移到下周」或「移到指定日期」，整条笔记连同备注与子项一起移动，原任务日期保持不变。「移到下周」对应七天后。
- **保存入口**　用 `/#calendar/today` 始终回到当天，用 `/#calendar/day/2028-02-29` 固定到具体日期。分享页仅保留分享范围内的日期筛选。

手机底栏从左到右依次是侧栏、后退、新建、今天和搜索。点右上角齿轮 →「草稿」可继续编辑本页收起的快速记录，刷新前请先保存到收件箱。

| 每日大纲 | 层级侧栏 | 跳转日期 |
| :---: | :---: | :---: |
| ![每日大纲的横向日期条、备注、标签与子项](docs/screenshots/phone-day.png) | ![按年月日展开的目录](docs/screenshots/phone-drawer.png) | ![在月历中选择笔记日期](docs/screenshots/phone-month.png) |

默认笔记字体为霞鹜臻楷，可在「设置与工具 → 笔记字体」切换为霞鹜文楷、Courier Prime 或系统字体。应用内置的臻楷网页子集来自 [LXGW ZhenKai GB v0.825](https://github.com/lxgw/LxgwZhenKai/releases/tag/v0.825)，许可证随应用分发。[臻楷许可证](frontend/public/licenses/lxgw-zhenkai.txt)

### 任务日期和重复规则

当天笔记中的内容默认没有到期日。原有的带日期任务保留在原位置，可以从右上角齿轮 →「任务月历」、视图菜单「按日期查看任务」或 `/#calendar/agenda/2028-02-29` 查看。之前收藏的无项目范围的 `/#calendar/day/日期` 链接现在会打开对应笔记，需要查看旧的汇总时把 `day` 改为 `agenda`。

在任务菜单打开「日期与重复」，或使用 `/date`。给录音任务安排今天，再新增「备份音轨与清单」并设置每周重复。在视图菜单打开日历，点击日期可以查看安排、添加待办或改期。

日历按当前范围内的原节点统计，镜像不会让同一任务重复计数。完成重复任务后，日期从原定日期向后推进一期，仍沿用原节点。遇到没有相同日号的月份，会取该月最后一天。

![月历和当日日程。每条任务下方列出所在的大纲路径](docs/screenshots/calendar.png)

### 把外采计划发给同事

1. 在「本周采集计划」的节点菜单选「分享节点」。分享范围包含该节点、它的所有子项和附件。先检查这个范围里是否有个人资料。
2. 只供核对计划时选「只读」，需要一起修改时选「可编辑」。可选填有效期、设置分享密码，或勾选「仅允许已登录用户访问」。点击「创建链接」。
3. 用无痕窗口打开链接。默认无需登录，页面直接显示共享笔记及其子项，笔记的上级和旁支不在分享范围内。
4. 在分享面板中可复制链接、用邮件草稿发送链接，或切换链接访问权限。切换后沿用原网址。工作结束后可撤销链接，也可从右上角齿轮菜单的「我的分享」统一管理。

如果只想发送一份静态清单，在分享面板点击「复制笔记内容」，即可复制当前子树的 Markdown。

## 功能清单

| 模块 | 已实现 |
| --- | --- |
| 大纲编辑 | 嵌套层级、折叠、聚焦子树、面包屑、拆分与合并、拖动排序、多选、批量移动、完成、撤销和重做 |
| 正文与备注 | 三级标题、段落、编号、引用、代码块、分隔线、待办、粗体、斜体、下划线、删除线、行内代码、链接、高亮、颜色和独立备注 |
| 键盘与窗格 | 可搜索的快捷键右栏、最多 8 个独立窗格、逐条演示和大纲打印 |
| 导航 | 快速跳转、前进后退、侧栏目录、最近访问、收藏节点、按当前范围收藏搜索 |
| 内容复用 | 镜像位置管理、独立副本、模板、内部链接、固定地址、反向链接 |
| 任务管理 | 收件箱、隐藏已完成项、大纲与看板切换、每日大纲和月历、按天、工作日、周、月或年重复 |
| 搜索 | 中文正文与备注搜索、标签补全、组合筛选、精确短语、排除词、日期范围与相对日期 |
| 账号与分享 | 管理员建号、停用账号、重置密码、个人工作区隔离、子树只读或可编辑分享、密码、登录要求、过期和撤销 |
| 实时协同 | 正文与备注的增量同步、节点评论、未读定位、断线重连、服务端写入校验、分享撤销后的访问控制 |
| 附件 | 支持任意文件类型，单文件上限 25 MiB。拖放文件到笔记会为每个文件创建一个子节点。PNG、JPEG、WebP、GIF 可在笔记内预览，其他文件可直接下载 |
| 数据交换与恢复 | 富文本、Markdown、纯文本和 OPML 预览、复制及下载，Markdown 与 OPML 导入、多行分层粘贴和回收站恢复 |

### 两组标签

右上角齿轮菜单按用途分别汇总 `#` 与 `@`。在正文或备注写下 `跟进样品 #采购 #紧急 @小林 @10:30 @上海`，即可按事务、分类、特征，或人物、时间、地点查找笔记。时间标签只用于检索，不会创建日历事项。

- 每组按使用频率排列，组名右侧是标签种数，标签右侧是笔记数。同一条笔记的重复标签、大小写变体和镜像只计一次。
- 点击菜单中的标签在整个可见工作区筛选。点击笔记里的标签则沿用当前页面范围。继续点击其他标签可组合筛选，再点一次可移除该条件。正文和备注中的匹配标签会临时显示黄底，清除筛选后恢复原样。
- 在正文中输入 `#` 或 `@` 会列出相应的候选标签。分享访问者只能看到获授权子树的标签。

## 搜索语法

按 Esc 聚焦搜索框，或者点击右侧的筛选按钮。进入节点后，搜索限于它的下级。回到「全部笔记」可以恢复全局范围。常用条件可以点星标收藏，收藏会保留所在范围。

| 搜索内容 | 会找到什么 |
| --- | --- |
| `汽笛` | 正文或备注包含「汽笛」的节点 |
| `"提前 20 分钟"` | 保留空格和词序的完整短语 |
| `#外采 #剪辑 -#归档` | 同时带两个标签，排除带完整 `#归档` 标签的项 |
| `@小林 -is:completed` | 标有 `@小林` 且尚未完成的项 |
| `is:todo has:note` | 写有备注的待办 |
| `has:file -has:date` | 已上传附件但未安排日期的项 |
| `date:overdue` | 已经过期且未完成的项 |
| `date:next7 is:todo` | 从今天起连续七天内的待办 |
| `date:2026-12-21..2026-12-27` | 指定日期区间，含首尾两天 |
| `is:inbox` | 个人收件箱中待整理的顶层记录 |
| `#项目 > @小林 -is:completed` | 找出标有 `#项目` 的祖先条目下，标有 `@小林` 的未完成子孙项 |

嵌套搜索使用一个两侧有空格的 `>`。左边匹配祖先，右边匹配结果条目。可以收藏整条查询。双引号内的 `>` 按普通字符搜索。

空格连接的条件须全部满足，词前的 `-` 表示排除。还可用 `is:heading`（所有标题）、`is:heading2`、`is:heading3`、`is:number`、`is:code`、`is:ai`、`is:quote`、`is:paragraph`、`is:bullet`、`is:divider`、`is:board`、`is:template`、`has:repeat`。日期支持 `date:today`、`date:tomorrow` 和单侧范围，例如 `date:..2026-12-31`。相对日期按浏览器所在时区计算。

<details>
<summary>查看桌面组合筛选和搜索结果路径</summary>

![筛选带备注的待办。每条搜索结果保留上级路径](docs/screenshots/filters.png)

</details>

## 常用操作

点圆点进入笔记后，浏览器标签页会显示「笔记名 - FlowCore」。打开多个窗格时，标题跟随当前窗格。退出登录后，标题不再显示笔记名。

左栏保留收件箱、今天、全部笔记目录（含 Calendar）和新建条目。右上角齿轮「设置与工具」里可以打开快速跳转、草稿、收藏、最近访问、任务月历、标签、分享、回收站和账号等功能。

按 **Ctrl + /** 打开右侧 Hotkeys，再按一次收起。macOS 用 **⌘ + /**。桌面上也可以点顶栏的键盘图标，手机上从右上角齿轮菜单进入「键盘快捷键」。快捷键按编辑、移动与层级、文字格式等分组。点击组名可以折叠或展开，右上角可一次收起全部分组。输入「移动」查看整组操作，也能按「镜像」或 `Ctrl+Shift` 筛选。清空搜索后恢复原来的折叠状态。编辑时直接开关右栏可以保留光标位置。

[查看快捷键右栏截图](docs/screenshots/hotkeys.png) · [键位配置](frontend/src/shortcuts.ts) · [参考的 WorkFlowy 默认键位](https://community.workflowy.com/t/keyboard-shortcuts/1686)

下表以 Windows 为例。右栏按当前平台显示键位。部分组合键可能由浏览器、输入法或操作系统优先处理。

| 操作 | 快捷键或入口 |
| --- | --- |
| 跳转到今天的笔记 | `Alt + T` |
| 打开单条笔记的菜单 | 悬停后点左侧 `···`，或点手机左滑快捷栏里的 `···` |
| 聚焦某项、返回上级 | `Alt + ↓ / ↑` 或 `Alt + . / ,`，也可以点圆点和面包屑 |
| 聚焦上一个或下一个同级节点 | `Alt + Ctrl + ↑ / ↓` |
| 折叠、展开、切换 | `Ctrl + ↑`、`Ctrl + ↓`、`Ctrl + Space` |
| 拆分、反缩进、合并 | `Enter` 在光标处拆分，空白子项按 `Enter` 提升一级，行首 `Backspace` 合并至上一可见项 |
| 缩进、反向缩进 | `Tab`、`Shift + Tab` |
| 向上或向下移动 | `Alt + Shift + ↑ / ↓` |
| 写备注 | `Shift + Enter` |
| 完成或取消完成 | 在正文或备注中按 `Ctrl / ⌘ + Enter`，已完成的正文和备注会变灰并加上删除线 |
| 隐藏或显示已完成的笔记 | 点击右上角 ✓ 或按 `Ctrl / ⌘ + O`，也支持按住 Shift。蓝色对勾表示显示，灰色表示隐藏。再次切换即可恢复显示，笔记的完成状态不变 |
| 快速跳转、快速记录 | `Ctrl / ⌘ + K`、`Ctrl / ⌘ + Shift + 空格` |
| 添加或修改网页链接 | 选中文字或把光标放在链接内，按 `Ctrl / ⌘ + K` |
| 加粗、斜体、下划线 | `Ctrl + B / I / U` |
| 删除线、行内代码、高亮 | `Ctrl + Shift + X / C / H` |
| 切换块类型 | `Alt + Ctrl` 加数字，1–3 为各级标题，4 为段落，6 为代码块，7 为引用，8 为圆点，9 为待办，0 为编号 |
| 创建副本、复制为镜像、复制固定链接 | `Alt + Shift + D / M / L` |
| 演示、打印 | `Ctrl + Shift + P` 用方向键切换条目，`Esc` 退出。按 `Ctrl + P` 打印当前大纲 |
| 多选、连续选择 | 鼠标拖过多行，或按住 Ctrl / ⌘ 点正文、按住 Shift 连选。按住 Alt 拖选可保留跨行文字选区 |
| 删除多条笔记 | 多选节点或拖选多行后按 Backspace，可整组撤销 |
| 打开文字格式栏 | 选中文字后右键，或按 Shift + F10 |
| 复制大纲到剪贴板 | 在节点菜单选「复制笔记内容」，或选中节点后按 Ctrl / ⌘ + C。直接拖选多行复制也会保留所选行的层级和链接 |
| 撤销、重做 | `Ctrl / ⌘ + Z`、`Ctrl / ⌘ + Shift + Z` |
| 更改类型 | `/todo`、`/heading`、`/paragraph`、`/quote`、`/divider`、`/bullet` |
| 引用节点、插入镜像 | `[[`、`((` |
| 标签补全 | 输入 `#` 或 `@`，用方向键选择，Tab 或 Enter 接受 |
| 手机单手操作 | 右滑切换当前行的完成状态，左滑在同一行打开快捷栏 |

### 断线后找回编辑

个人账号通过 HTTPS 打开页面后，正文、备注和普通笔记行尾回车新增的待同步操作会保存在当前标签页。断线时刷新，可以在恢复页查看这些草稿。重连后，使用同一账号继续同步。关闭标签页会结束该标签页的恢复记录。

### 给文字添加网页链接

手敲 `https://123.com` 时，网址会保持普通文字，紧接着按空格或回车才会转成链接。其他字符和光标移出都不会触发转换。粘贴 `会议 http://123，材料 https://example.org/` 时，两段网址会各自成为可点击的链接。正文、备注、分层粘贴和快速记录都支持识别粘贴进来的 HTTP 和 HTTPS 网址。旧笔记里没有链接标记的纯文本网址会按普通文字显示。

粘贴 `[123](http://123.com)` 时，笔记里只显示可点击的「123」。从网页复制带链接的文字也会保留目标地址。选中笔记中的链接复制时，纯文本编辑器会收到完整的 Markdown 链接，支持 HTML 粘贴的应用可以保留可点击的文字。单独复制没有链接信息的「123」只会得到普通文字。

从 WorkFlowy、网页或 FlowCore 粘贴带格式的正文、备注和大纲时，支持保留剪贴板里的字体、加粗、斜体、颜色、高亮、下划线和删除线。

如果想用别的文字显示链接，先复制一个完整网址，在笔记正文里选中「项目资料」，按 `Ctrl + V`（macOS 用 `⌘ + V`）。正文仍然显示「项目资料」，单击会在新标签页打开网址。

选中文字后按 `Ctrl + K`（macOS 用 `⌘ + K`），填入网址并回车即可添加链接。悬停可查看目标地址。把光标放进链接后按同一快捷键，或点击右侧悬浮下箭头，可以修改显示文字和网址。未选中文字且光标在链接外时，快捷键仍打开快速跳转。

修改正文中的链接文字不会改变目标。例如删除 `https://123.com` 末尾的 `m`，链接文字变成 `https://123.co`，点击仍会打开原来的 `.com` 地址。在末尾重新输入的 `m` 属于普通文字。点「取消链接」会保留文字和其他样式。原节点和镜像共用同一个链接，只读分享可以打开链接。

![链接编辑框示例](docs/screenshots/links-and-tags.png)

### 并排查看和编辑

按 `Alt + R` 新建窗格，或按住 Alt 点击圆点。按 `Alt + 1–8` 打开或聚焦对应的窗格，`Alt + Shift + 1–8` 将当前笔记打开到指定窗格，`Alt + Ctrl + W` 关闭当前窗格。每个窗格独立浏览和搜索，编辑同一节点时内容同步。

Linux 使用 `Alt + Shift + 数字` 切换，用 `Ctrl + Shift + 数字` 打开笔记。第 8 个窗格改用 `Alt + Ctrl + Shift + 8`，保留 `Ctrl + Shift + 8` 收藏页面。macOS 使用 Control 加数字切换，Control 加 Shift 和数字打开笔记。

![左侧记录当天采样计划，右侧同时查看项目大纲](docs/screenshots/panes.png)

### 评论、未读和本地问答

- 在笔记上按 `Ctrl + M` 查看评论。所有能查看该节点的人都能看到评论，拥有编辑权限才能发布。按 `Alt + Ctrl + P / N` 跳到上一条或下一条有未读评论的笔记，`Ctrl + Shift + Enter` 标记已读。已读位置保存在当前浏览器，按账号或分享根节点区分。
- `Alt + C` 打开或收起对话。按 `Alt + Shift + Space` 创建 AI 节点，可以把问答保存为子笔记。对话只使用当前范围内的笔记和浏览器已经可用的本地模型。模型不可用时，界面明确显示关键词检索和原文摘录。FlowCore 不会主动下载模型或把笔记发给外部 AI 服务。

## 技术架构

前端和 API 由同一个 Rust 进程提供服务。以下展示一次操作从浏览器进入存储，再同步到其他会话的路径。

```mermaid
flowchart TD
    UI["浏览器 · React + TipTap + Zustand"]
    HTTP["Axum · HTTP API"]
    WS["WebSocket · Yjs / Yrs"]
    Scope["会话校验与子树权限检查"]
    Readers["四个只读连接"]
    Writer["单写入线程 · 事务队列"]
    DB[("SQLite WAL · FTS5")]
    Files["uploads · 附件文件"]
    Event["提交成功后广播变更"]
    UI -->|请求| HTTP
    UI <-->|协同更新| WS
    HTTP --> Scope
    WS --> Scope
    Scope -->|查询| Readers
    Scope -->|修改| Writer
    Readers --> DB
    Writer --> DB
    Scope -->|附件读写| Files
    Writer --> Event
    Event --> WS
```

### 组件选型

| 层次 | 组件 | 选择理由 |
| --- | --- | --- |
| 浏览器界面 | React 19、TypeScript、Vite、Tailwind CSS、Lucide | 共享大纲、看板、日历的组件与类型，样式和图标随前端构建 |
| 编辑 | TipTap、ProseMirror | 每次编辑一个节点，复用选区、输入法、历史记录和快捷键机制 |
| 大纲渲染 | Zustand、TanStack Virtual | 节点和父子索引分开保存，按视口渲染可见行，减少长列表的 DOM 数量 |
| 协同 | 浏览器 Yjs、服务端 Yrs | 用兼容的增量更新合并正文与备注，使用 WebSocket 在会话之间传播变更 |
| 服务端 | Rust、Tokio、Axum、tower-http | 在一个进程内处理 HTTP、WebSocket、附件和静态页面 |
| 存储与检索 | rusqlite、内置 SQLite、WAL、FTS5 trigram | 数据落在本机文件中，中文子串搜索无需外接搜索服务 |
| 账号与会话 | Argon2、随机令牌、SHA-256、HttpOnly Cookie | 密码加盐哈希，登录与受保护分享的会话令牌在数据库中保存摘要 |
| 交付 | rust-embed、musl、Docker Buildx | 编译期嵌入前端，Linux 静态程序可打入 `scratch` 镜像 |
| 验证 | Rust 测试、Playwright | 分别检查事务与权限边界，以及中文输入、跨会话编辑、移动布局和万节点大纲 |

### 实现中的关键取舍

**大纲和排序。** [前端状态](frontend/src/store.ts)以节点 ID 索引内容，以父节点 ID 索引有序子项。展开、折叠和搜索先计算一维可见行，再交给虚拟列表。拖动时，[排序算法](backend/src/domain/sort_key.rs)在相邻键之间生成新键。键长度超过 64 个字符时在同一事务中重排当前同级，避免每次插入都改写后面的节点。

**中文输入与搜索。** [节点编辑器](frontend/src/Editor.tsx)在输入法合成阶段拦截大纲快捷键，防止确认候选词时意外拆行。[查询解析](backend/src/domain/search.rs)将三个及以上字符的普通检索词转成转义后的 FTS5 短语，一至两个字符走参数化 `LIKE`，转义通配符。启动自检会实际创建临时索引、插入中文并检索「中文搜索」。

**写入和协同。** [存储层](backend/src/store/mod.rs)把写请求送进有界队列，由专用线程在事务内执行，成功提交后通知订阅者。读请求复用四个只读连接。正文与备注使用[节点级协同文档](backend/src/store/documents.rs)，树结构的移动、删除以及镜像环路检查由服务端处理。单卷部署应只运行一个写入实例。

**访问边界。** [分享访问检查](backend/src/store/access.rs)从目标向上追溯到分享根，检查所有者和软删除状态，并设 256 层递归保护。移动会验证来源与目的地，内部链接和镜像只在相关节点都可见时展示。复制固定地址不会授予访问权。受保护分享通过口令后获得仅对该分享有效的短期凭证。

## 网络与数据维护

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `FLOWCORE_BIND` | `0.0.0.0:8080` | 服务进程监听地址。容器内监听地址与宿主机发布端口分开设置 |
| `FLOWCORE_DATA_DIR` | 直接运行时为 `./data`，镜像中为 `/data` | 数据库、WAL 文件和附件的共同目录 |
| `FLOWCORE_ADMIN_USER` | 无 | 数据库中还没有管理员时必填 |
| `FLOWCORE_ADMIN_PASS` | 无 | 首次初始化时必填，至少 8 个字符，最多 512 字节 |

已有管理员后，修改初始化环境变量不会重置密码。密码可在右上角齿轮菜单的「我的账号」中修改，修改后各设备需要重新登录。登录会话有效期为 7 天，受保护分享的临时凭证有效期为 30 分钟。

### 反向代理与健康检查

- 应用原生提供 HTTP。在公网使用时由反向代理终止 HTTPS，并转发原始 `Host`，包括非标准端口。使用 Nginx 时可设置 `proxy_set_header Host $http_host`。
- 为 `/api/ws` 和 `/api/share/{token}/ws` 启用 WebSocket 升级，保留 `Upgrade` 和 `Connection`，并为长连接设置足够的读取超时。
- 附件单文件上限为 25 MiB，批量导入请求上限为 32 MiB。代理若有更小的请求体限制，上传会在到达应用之前失败。
- 服务正常时，`GET /api/health` 返回 `200` 和正文 `ok`。镜像中内置 `/flowcore healthcheck`，无需进入容器安装 shell 或 curl。
- Docker 镜像以 `10001:10001` 运行。使用宿主机目录挂载时，需让该 UID/GID 可以读写数据目录。

### 备份、迁移与回退

1. 停止写入，停止当前实例。复制整个数据目录，包括 `flowcore.db`、存在时的 `flowcore.db-wal` 和 `flowcore.db-shm`，以及 `uploads/`。
2. 保留备份，在独立目录或新卷恢复副本。使用对应版本启动，验证登录、中文搜索、附件下载、镜像和分享权限。
3. 升级前记录原镜像版本或摘要。回退时使用原程序和升级前的匹配数据副本，保留升级后的数据以便核对。

回收站可以恢复删除批次。若原上级已删除，可恢复到顶层。当前版本没有自动清理或永久删除功能。恢复不会重新启用该批节点原有的独立分享链接。恢复到仍在分享的上级之后，原有上级的分享范围依然生效。

Markdown 和 OPML 主要保留大纲文字、层级、备注与完成状态。账号、附件、镜像关系、协同状态和完整任务元数据需要通过数据目录备份。Git 标签可以用来找回旧版代码，笔记和附件需要单独备份。

### 当前限制

- 快速记录的未提交草稿只保留在当前页面。浏览器断线期间的临时编辑应在恢复连接并确认保存后再关闭页面。
- `@小林` 目前是可检索的标签，不会发送通知。重复待办会推进日期，尚无外部提醒或逐次完成历史。
- 批量操作一次最多 500 项。页面内的大纲撤销历史最多保留 80 组，刷新或退出会清空。
- 个人收件箱不在分享页出现。附件和共享数据都由实例管理，服务器管理员需要自行维护存储、备份和访问策略。

## 开发与测试

### 从源码运行

构建机需要 Rust stable（2024 edition）、Cargo、C 编译工具链、Node.js 和 pnpm。`rusqlite` 会编译随依赖提供的 SQLite 源码。Windows 可使用 Visual Studio Build Tools 的 C++ 桌面开发组件及 Windows SDK。本次验证环境为 Rust 1.100.1、Node.js 22.23.2 和 pnpm 11.24.0。具体依赖版本由 [Cargo.lock](backend/Cargo.lock) 和 [pnpm-lock.yaml](frontend/pnpm-lock.yaml) 锁定。

从仓库根目录执行以下命令。前端需先构建，因为 [rust-embed](backend/src/assets.rs) 会在编译后端时读入 `frontend/dist`。仓库保留了空目录占位文件，方便单独运行 Rust 测试。

```bash
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend build
cargo build --manifest-path backend/Cargo.toml --release --locked
```

在 Linux 或 macOS 上用 Bash 启动一个本机开发实例。括号让初始凭据仅在子 Shell 中生效。这里使用单独的开发目录，首次运行会创建数据库。

```bash
export FLOWCORE_BIND=127.0.0.1:8080
export FLOWCORE_DATA_DIR="$PWD/backend/data/local-dev"
(
  export FLOWCORE_ADMIN_USER=admin
  read -r -s -p '设置本地开发密码 ' FLOWCORE_ADMIN_PASS
  echo
  export FLOWCORE_ADMIN_PASS
  ./backend/target/release/flowcore
)
```

打开 [本地开发实例](http://127.0.0.1:8080)。按 Ctrl + C 停止。后续保留相同的 `FLOWCORE_BIND` 和 `FLOWCORE_DATA_DIR`，直接运行 `./backend/target/release/flowcore`。Windows 构建和运行命令见[部署手册](DEPLOY.md)。

开发前端时，让后端继续监听 `127.0.0.1:8080`，在仓库根目录另开终端执行 `pnpm --dir frontend dev --host 127.0.0.1`。打开 Vite 输出的地址即可使用热更新。[Vite 配置](frontend/vite.config.ts)会把 `/api` 及 WebSocket 转发到本机后端。分发单文件程序前，重新构建前端并重新编译后端。

### 质量检查

安装前端依赖后，在仓库根目录执行。Playwright 首次运行需要准备浏览器。

```bash
pnpm --dir frontend typecheck
pnpm --dir frontend build
(
  cd backend &&
  cargo fmt --check &&
  cargo clippy --locked -- -D warnings &&
  cargo test --locked
)
pnpm --dir frontend exec playwright install chromium
pnpm --dir frontend test:e2e
```

- 已安装 Google Chrome 时，最后两条命令可改为 `PLAYWRIGHT_CHANNEL=chrome pnpm --dir frontend test:e2e`。
- [端到端测试](frontend/playwright.config.ts)会在 `127.0.0.1:18931` 启动独立后端，每次在 `backend/target/` 下新建随机命名的测试数据目录。请保持此端口空闲。
- [后端用例](backend/src/store/tests.rs)覆盖并发写入、分享边界、镜像环路、数据恢复等场景。[浏览器用例](frontend/e2e)覆盖输入法、移动操作、搜索、看板、协同和回收站等用户路径。

### 代码导航

| 想了解的内容 | 从这里读起 |
| --- | --- |
| 项目约束与验收要求 | [AGENTS.md](AGENTS.md) |
| 启动流程、监听端口和健康检查 | [main.rs](backend/src/main.rs) |
| API、登录、分享和实时连接 | [api/](backend/src/api) · [realtime.rs](backend/src/api/realtime.rs) |
| 密码、排序、搜索和附件规则 | [domain/](backend/src/domain) |
| 数据表、索引、事务和权限 | [schema.sql](backend/src/store/schema.sql) · [store/](backend/src/store) |
| 界面入口、大纲和编辑器 | [main.tsx](frontend/src/main.tsx) · [Outline.tsx](frontend/src/Outline.tsx) · [Editor.tsx](frontend/src/Editor.tsx) |
| 镜像、看板与日历 | [mirrors.rs](backend/src/store/mirrors.rs) · [Board.tsx](frontend/src/Board.tsx) · [Calendar.tsx](frontend/src/Calendar.tsx) · [calendar.rs](backend/src/store/calendar.rs) |
| 导入导出、协同客户端 | [formats.ts](frontend/src/formats.ts) · [realtime.ts](frontend/src/realtime.ts) |

### 构建离线镜像

[build-image.ps1](build-image.ps1) 先编译前端，再通过 Zig 和 cargo-zigbuild 交叉编译两种 Linux musl 程序，最后将程序和空数据目录交给 [Dockerfile](Dockerfile)。构建环境还需准备 PowerShell 7.3+、rustup 和 Docker Buildx。

```powershell
rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl
.\build-image.ps1
```

将生成的 `backend/target/flowcore-p3.6.tar` 传入内网，在目标主机执行 `docker load -i flowcore-p3.6.tar`。脚本生成的本地标签是 `flowcore:p3.6`。离线运行时请使用[部署手册](DEPLOY.md)里的本地标签和 `--pull never`。

## 常见问题

| 现象 | 如何定位 |
| --- | --- |
| 登录后看不到原来的笔记 | 先核对登录账号、数据卷名称和挂载位置。用 `docker inspect flowcore --format '{{json .Mounts}}'` 确认挂载到了 `/data`，保留原卷再排查 |
| 第一次启动就退出 | 查看启动输出，检查初始用户名、密码长度和目录写权限。临时容器使用了 `--rm`，需要直接查看错误输出时可去掉 `-d` 在前台运行初始化命令 |
| 页面能打开，另一设备的修改没有同步 | 检查浏览器网络面板中的 WebSocket 握手是否返回 `101`，再检查代理的 Host、升级头和超时 |
| 上传返回 `413` | 分别核对单文件限制与反向代理的请求体大小限制 |
| 自行编译后首页返回 `503` 或仍显示旧页面 | 确认 `frontend/dist/index.html` 已生成，重新编译 Rust 并启动刚构建的可执行文件 |
| 进入容器时找不到 `sh` | 镜像基于 `scratch`。直接用 `docker logs flowcore` 和 `docker exec flowcore /flowcore healthcheck` 检查运行状态 |

## 版本记录

| Git 标签 | 主要变化 |
| --- | --- |
| `flowcore-p3.6` | 快速记录、个人收件箱、分层粘贴与整组撤销 |
| `flowcore-p3.5` | 组合搜索、范围收藏与标签自动补全 |
| `flowcore-p3.4` | 文字样式、日期、重复任务、模板与日历 |
| `flowcore-p3.3` | 快速跳转、收藏、批量操作与撤销重做 |
| `flowcore-p3.2` | 内部链接、反向引用与固定地址 |
| `flowcore-p3.1` | 大纲命令、镜像、协同与回收站基线 |

用 `git tag --list 'flowcore-p*'` 查看本地版本。历史版本的独立检出、数据迁移和回退步骤见 [DEPLOY.md](DEPLOY.md)。
