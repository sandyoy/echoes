# G02 · 远端 Hermes 故障恢复与仓库同步

## 何时用（触发条件）
- 云端 Hermes（小鲸鱼，腾讯云 CVM）服务不响应 / 定时任务没产出 / 页面打不开
- 从云端 `git pull` 拉不动、卡死、报冲突
- 需要判断「服务到底活着没」「代码到底上没上线」，而不是凭印象答

## 怎么做（步骤）

1. **先分清「三个假象」**（90% 的误判都在这）
   - **假象 A：cron 显示成功 ≠ 用户收到了**。本环境 cron 投递通道物理失效，`status: ok / last_delivery_error: None` 也收不到。要发东西一律走会话，或落 `~/.hermes/待发件箱/待发_*.md` 等主对话代发。
   - **假象 B：commit 存在 ≠ 已上线**。进程还跑着旧代码是常态。`git log` 里有 ≠ 用户手机上跑的是它。
   - **假象 C：本地自测通过 ≠ 线上通过**。必须打真实域名 / 真实端口。
2. **查服务真实状态**（一条命令说清，别猜）
   ```bash
   systemctl is-active echoes-api
   systemctl show echoes-api -p MainPID -p NRestarts -p ExecMainStartTimestamp
   ss -ltnp | grep -E ':8899|:8971'
   ```
   - 注意：`MainPID` 没变 + `NRestarts` 没涨 = **进程从没重启过，代码肯定是旧的**。这就是 G2 那条「已修未生效」的判据。
3. **查线上通不通**（三层，逐层排除）
   ```bash
   curl -s -o /dev/null -w "root=%{http_code}\n" http://127.0.0.1:8899/
   curl -s -o /dev/null -w "api=%{http_code}\n" http://127.0.0.1:8971/openapi.json
   curl -s -o /dev/null -w "域名=%{http_code}\n" https://yuanaikang.cn/
   ```
   - 本机 200 + 域名挂 → nginx / 安全组 / 备案 问题
   - 本机就挂 → 后端进程问题
4. **拉仓库的正确姿势**（云端网络差，`git pull` 会卡死）
   - 用浅拉取 + 无 blob：`git fetch origin main --filter=blob:none`，别直接 `git pull` 硬刚
   - 拉不动就**跳过，别反复重试**，下一轮再说；仓库不是关键路径
   - 合并前先 `git rev-list --left-right --count HEAD...origin/main`：`0 N` = 只落后，可 `git merge --ff-only`
   - 有本地未提交改动挡路 → `git stash` 或 `git rebase --autostash`，**绝不 `checkout -- .` 丢掉主对话正在改的文件**
5. **重启要 detached，别用 nohup 裸跑**（详见 `xiaoqiao-server-patch-and-detached-restart` 技能）
   - systemd 管理的服务：`systemctl restart echoes-api`，然后**必须复查 MainPID 变了**才算重启成功

## 坑

1. **`systemctl restart` 后不复查 PID** → 报「已重启」，其实进程没换，用户看到还是老页面。判据是 `MainPID` 前后不同。
2. **`git pull` 在云端会卡在 TCP 限速上**，看起来像死机。用 `--filter=blob:none` + `timeout 60/90` 包一层。
3. **工作区脏 ≠ 我该提交**。主对话正在改的 `backend/*.py` 有未提交改动时，cron 侧**一律只读**，不代提交、不代删、不 `git checkout`。分工上那是主对话的活。
4. **`git pull` 报 `untracked working tree files would be overwritten`** → 是未跟踪文件撞名，不是冲突。先备份再处理，别 `git clean -fd`（会删掉待发件箱和实测产物）。
5. **会话摘要在刷新时报 401 /「api key ****ired is invalid」** → 是辅助 key 过期，不影响主流程，但会刷日志。别误判成主线挂了。
6. **服务活着但功能没变**，先查「代码有没有被 import」。`ExecStart` 里跑的是 `api_adapter_fastapi:app`，改别的模块不一定被加载。

## 怎么验证（做完拿什么证明对）
- `systemctl show echoes-api -p MainPID` **前后值不同** = 真重启
- 三层 curl 全 200（本机 8899 / 本机 8971 / 域名）才算「线上通」
- `git rev-parse HEAD` == `git rev-parse origin/main` == `git ls-remote origin main | cut -f1` 三处同值 = 真推上去了
- 说「已上线」之前，必须有**用户侧**的确认（sandy 说打开看到了），否则只能说「已部署，待你验收」
