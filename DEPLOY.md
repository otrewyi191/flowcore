# FlowCore P3.6 内网部署

Windows 和 Linux 程序均已内嵌页面、字体样式、图标与脚本。部署主机无需安装 Node.js、Rust 或 SQLite。浏览器通过同源 HTTP 和 WebSocket 访问服务。

## 迁移已有数据

1. 在原服务停止写入后备份整个数据目录。备份需包含数据库、可能存在的 `flowcore.db-wal` 和 `uploads/`。仅复制运行中的 `flowcore.db` 可能遗漏尚在 WAL 中的数据。
2. 停止原进程，保持 `FLOWCORE_DATA_DIR` 和 `FLOWCORE_BIND` 不变，启动 P3.6。避免两个进程同时管理同一数据目录。已有管理员时无需设置初始账号和密码。
3. 启动 P3.6 后会自动建立回收站索引。用原账号验证登录、附件和两端协同，再用测试节点验证删除、撤销和恢复。
4. 如需回退，用原版程序和升级前的完整备份恢复到独立目录。保留 P3.6 数据目录以免丢失升级后的修改。

## 节点命令和镜像

- 在节点开头或空格后输入 `/` 或 `\`，按上下方向键选择，按 Enter 或 Tab 执行，Esc 返回。选择“保留为文字”可以直接输入命令文本。也可以点节点右侧的 `···`。在手机大纲上左滑打开命令，右滑切换完成状态。
- `/mi` 先显示“镜像到”，选择目标后会在该节点下面追加镜像。按住 Shift 拖动也能创建镜像。输入 `((` 或选“在此插入镜像”后搜索原节点，空白叶节点会被替换，有内容时插入到下一行。
- `/mirror` 选中“复制镜像”。在同一页面的目标行按 Ctrl / ⌘ + V，或在节点菜单中点“粘贴镜像”。部分手机和内网浏览器会过滤自定义剪贴板数据，建议使用菜单。跨应用复制时只保留正文。
- 从原节点或镜像打开“查看镜像”，可按路径和序号定位。“移除镜像”只移除当前位置。“解除镜像”在原位生成独立副本，包含备注、普通子项和附件，独立分享链接不会复制。子树内部的镜像会指向新副本，指向其他树的可见镜像保持原引用。
- 标题旁的 `···` 可切换大纲、看板和已完成项显示。左下角账号菜单中提供用户管理、导入导出及快捷键说明。

## 内部链接

在正文键入 `[[` 或调用 `/link`，选中目标后插入随标题更新的链接。点击链接打开目标，点击目标旁的回引数字查看引用位置。节点菜单的“链接与反向链接”可以移除出站链接。“复制固定链接”保留当前账号或分享页的访问范围，不能代替授权。链接单独保存在数据库中，纯文本导出只包含正文。

## 导航与批量操作

按 Ctrl / ⌘ + K 搜索跳转。标题旁的星标可收藏节点或当前搜索，收藏按账号保存。最近访问保留在当前设备。顶部箭头可以前进、后退，侧栏目录可展开任意层级。

在大纲中按住 Ctrl / ⌘ 点选正文，Shift 点击可连选，手机从节点菜单选择“多选节点”。批量操作以原节点为单位，自动跳过已选父项中的子项，一次最多 500 项。支持完成、移动、复制、镜像、删除。

在正文中使用编辑器撤销。在大纲中按 Ctrl / ⌘ + Z 撤销，增加 Shift 重做，也可从视图菜单操作。本页最多保留 80 组操作记录，刷新或退出会清空。正文被其他人修改后，撤销会检查冲突。只有所有者可以从回收站恢复。恢复节点不会重新开放分享。

## 快速记录与分层粘贴

点搜索框旁的笔形按钮，或按 Ctrl / ⌘ + Shift + 空格打开快速记录。Ctrl / ⌘ + Enter 保存。收起弹窗会在本页暂存未提交的文字，刷新或退出会清空草稿。记录作为顶层节点保存在当前账号。收件箱只列出待整理的顶层节点，点圆点可以看下级，点双勾可移出收件箱并保留笔记。移动到其他节点下会离开收件箱，移回顶层后会重新显示，除非已经点过双勾。分享页不显示个人收件箱或记录入口。

在大纲的普通节点中粘贴多行纯文本或 Markdown，按空格或 Tab 缩进分层。空白叶节点可承接第一行，有内容时在当前节点后插入整组，不覆盖原文。支持列表、`- [ ]` 待办、`- [x]` 已完成项、`# 标题`、`> 引用`、缩进的引用作备注。快速记录也使用这些规则。镜像、看板、搜索结果和分享根节点保留行内粘贴。个人空间内一次不超过 500 个撤销操作的批次可整体撤销。

## 组合搜索与标签

在正文输入 `#` 或 `@`，从有权访问的笔记中补全标签。用方向键选择，Tab 或 Enter 接受，Esc 收起。`@` 用于归类，不会向其他用户发通知。点击多个标签可取交集，再点一次取消。进入节点后搜索仅显示其下级，收藏会记住搜索范围。

点击搜索框内的筛选按钮组合条件。空格表示同时满足，用双引号保留短语，减号排除词语或标签。例如 `周会 #项目 -#归档 is:todo -is:completed has:note`。支持 `has:file`、`has:repeat`、`is:template`、`is:board` 及 `date:2026-12-01..2026-12-31` 等条件。日期范围含首尾，允许只指定一端。相对日期按浏览器本地日期计算，未来 7 天含今天。

## 内容与任务

- 用 `/todo`、`/heading`、`/paragraph`、`/quote`、`/divider` 改变节点类型，`/bullet` 恢复普通节点。选中文字后可加粗、设斜体、高亮或选择颜色。节点菜单中的“文字样式”作用于整段现有文本。
- `/date` 设置日期和重复频率，也可输入 `/today` 或 `/tomorrow`。在侧栏按今天、明天和逾期筛选，或搜索 `date:today`、`date:tomorrow`、`date:overdue`、`date:2027-01-01`，支持叠加关键词。按设备本地日期计算，逾期只显示未完成项。
- 勾选重复任务会从原定日期推进一期，继续使用同一节点。每月和每年遇到无效日期时取目标月最后一天，工作日跳过周六日。不会生成一组历史副本或发送外部提醒。
- “设为模板”标记普通节点及其子树。从视图菜单或 `/template` 选择模板，在当前层级或指定节点下新建副本。新副本取消模板标记、重置完成状态，保留样式、日期、附件和内部链接。
- 从标题旁的视图菜单打开日历，点选日期查看安排、创建任务或改期。日历只统计当前范围的原节点，每项计一次。日期、模板、样式和内部链接保存在数据库中，Markdown 和 OPML 仍为大纲文本交换格式。

## 本地版本和回退

每个阶段在 Git 中有同名标签和 Windows 可执行文件，例如 `flowcore-p3.2` 和 `backend/target/flowcore-p3.2.exe`。运行中的数据目录、上传文件、程序和编译缓存不进入 Git。可以用以下命令在单独目录检查旧代码，保留当前工作区。

```powershell
git tag --list "flowcore-p*"
git worktree add --detach ../flowcore-check-p3.2 flowcore-p3.2
```

回退程序前停止写入并备份数据库和附件。使用旧版程序和匹配版本的独立数据副本，避免两个版本同时访问同一目录。Git 无法恢复业务数据。旧版不识别新版数据，使用旧版编辑会影响后续升级。

## 回收站与分享

- 在大纲删除节点后，所有者可在 9 秒内点“撤销”，也可以随时从侧栏“回收站”按标题或原上级查找。每次删除独立成组，包含当时的子项、备注、附件和协同状态。没有自动清理或永久删除功能。
- 原上级已删除时，节点会恢复到顶层。也可以主动勾选“恢复到顶层”。如果原位置会造成镜像循环，系统会回滚整次恢复，可尝试恢复到顶层或调整相关镜像。
- 只有笔记所有者能查看和恢复删除记录。恢复不会重新启用这批节点原有的独立分享链接。恢复到仍在分享中的上级后，原上级的分享权限仍然适用。
- P2 的历史软删除没有批次标识。首次升级时，系统按父子关系和秒级时间戳推断分组，并标记为“旧记录”。同一秒分别删除的父子节点可能被归为一组。旧记录也可能包含过去合并时移除的节点。

## Windows 单机试用

下列 PowerShell 7 命令从仓库根目录运行，使用独立目录，默认仅本机可访问。首次创建管理员时，密码至少 8 个字符。

```powershell
$env:FLOWCORE_BIND = '127.0.0.1:18080'
$env:FLOWCORE_DATA_DIR = Join-Path $env:LOCALAPPDATA 'FlowCore-P3.6-Test'
$env:FLOWCORE_ADMIN_USER = 'admin'
$env:FLOWCORE_ADMIN_PASS = Read-Host '初始密码' -MaskInput
try {
    & .\backend\target\flowcore-p3.6.exe
} finally {
    Remove-Item Env:FLOWCORE_ADMIN_PASS, Env:FLOWCORE_ADMIN_USER
}
```

打开 [本机测试页](http://127.0.0.1:18080/)。在同样设置了 `FLOWCORE_BIND` 的终端运行 `.\backend\target\flowcore-p3.6.exe healthcheck` 应输出 `ok`。

## 离线 Docker 镜像

将 `backend/target/flowcore-p3.6.tar` 复制到部署主机。压缩包包含 Linux amd64 和 arm64 镜像。以下命令适用于支持多架构 OCI 归档的 Docker，使用新卷并仅向本机映射端口。

```bash
docker load -i flowcore-p3.6.tar
export FLOWCORE_ADMIN_USER=admin
read -rs -p '初始密码 ' FLOWCORE_ADMIN_PASS
export FLOWCORE_ADMIN_PASS
docker run -d --pull never --name flowcore-init -e FLOWCORE_ADMIN_USER -e FLOWCORE_ADMIN_PASS \
  -v flowcore-data:/data flowcore:p3.6
unset FLOWCORE_ADMIN_PASS FLOWCORE_ADMIN_USER
docker exec flowcore-init /flowcore healthcheck
```

确认输出 `ok` 后，移除首次初始化容器，保留数据卷。常驻容器无需初始凭据。

```bash
docker stop flowcore-init
docker rm flowcore-init
docker run -d --pull never --name flowcore --restart unless-stopped \
  -p 127.0.0.1:18080:8080 -v flowcore-data:/data flowcore:p3.6
docker exec flowcore /flowcore healthcheck
```

容器以 UID/GID 10001 运行。改用宿主机目录挂载时，确保该用户对数据目录有读写权限。内网部署时按实际网卡和防火墙策略限制访问。使用反向代理时保留 Host 请求头，并为 `/api/ws` 和 `/api/share/{token}/ws` 转发 WebSocket 升级请求。

## 从源码构建

在仓库根目录使用 PowerShell 7 构建 Windows 单文件程序。使用独立编译目录可以避免覆盖正在运行的程序。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend build
cargo build --manifest-path backend/Cargo.toml --release --locked --target-dir backend/target/next
Copy-Item -LiteralPath backend/target/next/release/flowcore.exe -Destination backend/target/flowcore-p3.6.exe
```

### 重新生成离线 Docker 归档

构建机器需具备 PowerShell 7.3+、Node.js、pnpm、Rust、C 编译器、Zig、cargo-zigbuild 和 Docker Buildx。首次构建需预先取得依赖。运行以下命令，构建脚本会先打包前端，再生成双架构静态程序并导出离线镜像。

```powershell
rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl
.\build-image.ps1
```
