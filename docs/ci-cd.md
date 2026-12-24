# FlowCore 自动构建与部署

[查看 GitHub Actions](https://github.com/otrewyi191/flowcore/actions/workflows/flowcore.yml) · [Docker Hub 标签](https://hub.docker.com/r/otrewyi191/flowcore/tags) · [流水线定义](../.github/workflows/flowcore.yml)

## 日常使用

- 对 `master` 的拉取请求运行类型检查、前端构建、Rust 检查、Playwright 测试和部署脚本的隔离测试，不会发布镜像。
- 向 `master` 推送或合并代码会构建两个 Linux 架构。只改 Markdown 或 `docs/` 下的文件会跳过推送构建。
- 在 Actions 中选择 **FlowCore CI/CD → Run workflow → master** 可以手工重跑。已被新提交取代的任务会在发布前停止。
- 同一分支上的生产任务串行执行。连续推送时允许较新的提交取代等待中的提交，运行中的迁移会继续完成。

## 发布流程

1. 在 GitHub 托管的 Ubuntu 上使用锁文件安装前端依赖，构建一次 `frontend/dist`。测试和打包任务下载同一份构建产物。
2. 并行运行测试和交叉编译。测试覆盖 Rust 格式、Clippy、单元测试、临时数据库上的浏览器操作和回退模拟。打包使用固定版本的 Zig 和 cargo-zigbuild，生成 amd64 与 arm64 的 musl 程序。
3. 两个任务都成功后，独立发布任务从最小构建目录生成双架构镜像，推送 `otrewyi191/flowcore:sha-<完整提交号>`。镜像内的 `org.opencontainers.image.revision` 记录源码提交。
4. 受限 SSH 命令只接受完整提交号和镜像摘要。VPS 通过 systemd 执行部署，使用独占锁，SSH 断线时部署仍可完成。脚本按摘要从固定仓库拉取，核对架构、提交标签、当前容器和剩余空间。
5. 旧容器停止写入后，脚本复制整个数据目录。候选容器在隔离网络中使用副本完成数据库初始化和健康检查。校验成功后切换数据目录、启动正式容器，依次检查容器和 HTTPS。切换期间会短暂中断服务，耗时与数据量有关。
6. VPS 本地验收成功后，GitHub 运行器再通过公网验证 `/api/health`。通过后才把相同的镜像索引提升为 `latest`。VPS 使用固定摘要，后续改变 `latest` 不会改变已运行的版本。

## 配置与权限

在 **Settings → Environments → production** 中仅允许 `master` 分支部署，并将下表的四个密钥存入该环境。最后到 **Settings → Secrets and variables → Actions → Variables** 设置仓库级发布开关。

| 名称 | 类型 | 内容 |
| --- | --- | --- |
| `FLOWCORE_DOCKER_TOKEN` | Secret | Docker Hub 账号 `otrewyi191` 的独立读写令牌，无需删除权限 |
| `FLOWCORE_DEPLOY_KEY` | Secret | 仅用于本仓库发布的 OpenSSH 私钥，包含首尾两行 |
| `FLOWCORE_KNOWN_HOSTS` | Secret | 从已验证的管理连接获取的 VPS SSH 主机公钥记录 |
| `FLOWCORE_HOST` | Secret | VPS 地址，不含协议或端口 |
| `FLOWCORE_DEPLOY_ENABLED` | Variable | 设为 `true` 开启自动发布。改为 `false` 可暂停后续发布，保留测试和编译 |

部署凭据仅注入发布任务中使用它们的步骤。仓库写入者能够更改工作流，请限制写权限并审核工作流变动。轮换凭据时先验证新凭据，再撤掉旧授权。不要把常用 SSH 私钥、Docker Hub 密码或部署数据提交到 Git。

### VPS 文件

服务器已使用 Podman、固定的 `flowcore-net` 网络和 HTTPS 代理。以下文件由管理员安装，工作流不会从待部署提交中自动覆盖服务器脚本。修改 [ops](../ops) 后需单独审核并同步至服务器。

| 路径 | 作用 |
| --- | --- |
| `/opt/flowcore/ci/dispatch.sh` | 受限 SSH 命令入口。公钥需带 `restrict,command="/opt/flowcore/ci/dispatch.sh"` 前缀 |
| `/opt/flowcore/ci/deploy.sh` | 预检查、备份、试启动、切换与失败恢复 |
| `/opt/flowcore/run-app.sh` | 依照 `active-image` 中的完整镜像引用重建正式容器 |
| `/opt/flowcore/public-url` | 现有 HTTPS 地址，包含端口，无末尾斜杠 |
| `/opt/flowcore/backups/ci-*` | 每次切换前的数据目录、原镜像引用、启动脚本和目标提交号 |

脚本和配置应由 root 持有并限制写权限。备份和历史镜像不会自动清理，需定期核对磁盘空间并把需要留存的备份移出主机。空间不足时部署会在停止旧服务前退出。

## 故障处理

- **构建或推送失败**。查看 Actions 的首个失败步骤。VPS 仍使用原镜像。
- **迁移或切换失败**。脚本尝试恢复切换前的完整数据目录及镜像引用。查看 `journalctl -u flowcore-deploy-<完整提交号>` 和容器状态。失败副本可能保留在对应备份目录的 `stage` 或 `rejected` 下。
- **VPS 已成功，外部验证或 latest 更新失败**。先核对 `active-image` 和公网健康状态，再排查网络或仓库权限。相同摘要再次部署时不会重启应用。
- **发布后发现功能回归**。通常可用 Git 回退问题提交后重新推送。若数据库存在不兼容迁移，先停止写入，备份当前目录，再配套恢复同一批次的 `data`、`active-image` 和 `run-app.sh`，避免用旧程序直接打开新数据库。

在 VPS 上查看当前版本与健康状态。

```bash
cd /opt/flowcore
cat active-image
podman inspect flowcore --format '{{.ImageName}} {{.State.Status}}'
podman exec flowcore /flowcore healthcheck
curl -fsS "$(cat public-url)/api/health"
```

在 Linux 仓库根目录执行 `bash ops/test-deploy.sh` 可验证失败回退和相同摘要的重复部署。该测试只操作独立临时目录，不连接 VPS。

## 日常备份和恢复演练

`flowcore-daily-backup.timer` 每天北京时间 03:30 保存数据库和附件，默认保留最近 14 份成功归档。归档在 `/opt/flowcore/backups/daily`。备份使用运行中容器的 SQLite 在线备份接口，并和部署共用锁。附件缺失或校验失败时保留此前的归档。

```bash
systemctl list-timers flowcore-daily-backup.timer
systemctl start flowcore-daily-backup.service
journalctl -u flowcore-daily-backup.service -n 20
python3 /opt/flowcore/ci/daily-backup.py restore /path/to/flowcore-TIMESTAMP.tar.gz /path/to/new-restore-directory
```

恢复命令检查数据库和每份附件，并将归档展开到指定的新目录。可以用单独的 FlowCore 实例打开该副本并核对笔记和附件。容器读取副本前，请将其数据目录的所有权设为容器使用的 UID/GID。归档包含用户笔记和附件，应按业务数据管理。
