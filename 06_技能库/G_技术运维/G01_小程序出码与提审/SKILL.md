# G01 · 小程序出码与提审

## 何时用（触发条件）
- sandy 说「改完了没，给我个码我看看」「什么时候能扫码用」「提审过了吗」
- 小程序页面改完，需要给 sandy 一个能在手机上打开的预览 / 体验版
- 提审前要确认「本地跑得起来 + 线上接口对得上」

## 怎么做（步骤）

1. **分清谁干什么**（分工铁律，别抢活）
   - 小龙虾（本地）有微信开发者工具 + 真机 → **出预览码、上传体验版、提审、真机回归**
   - 小鲸鱼（云端）**无开发者工具、无真机** → 只负责后端接口、`project.config.json`、`app.json` 页面注册
   - 所以：小鲸鱼不说「码出好了」，只说「后端已就绪，可以出码了」
2. **出码前先做本地静态检查**（云端能做的部分）
   - JS 语法全检：`node --check` 遍历 `miniprogram/**/*.js`（有工具链时）；无 node 时至少同模板比对，别让页面引用不存在的组件
   - 页面四件套齐不齐：`pages/xxx/` 下 `.js / .json / .wxml / .wxss` 缺一不可
   - `app.json` 里 `pages` 数组必须含该页，**不在数组里 = 扫码进去白屏**，而且不报错
   - 组件引用：`usingComponents` 的路径要与 `miniprogram/components/` 实际目录一致
3. **接口对得上**（真机最容易栽在这）
   - 真机不走 `localhost`。`project.config.json` 的 `urlCheck: false` 只对开发者工具有效，**体验版/正式版必须走已备案域名 + HTTPS**
   - 现行线上入口：`https://yuanaikang.cn` → nginx 反代 → 后端 `127.0.0.1:8971`（`echoes-api`，uvicorn + `api_adapter_fastapi:app`）
   - 出码前先自测线上接口通不通：`curl -s -o /dev/null -w "%{http_code}" https://yuanaikang.cn/...`，返回 200 再说
4. **给 sandy 的话术**（她不是技术，别让她猜）
   - 说清三件事：① 扫哪个码 ② 扫完点哪 ③ 预期看到什么
   - 别只说「你试试」。她要的是「打开→按住说话→听到回放」这种一句能对照的动作
5. **提审纪律**
   - 提审前 `libVersion` 固定（现行 `3.0.0`，`project.config.json`），别在提审当天升基础库
   - appid 以 `miniprogram/project.config.json` 为准（现行 `wxc15a7b7f842921c7`），别手改
   - 提审被驳回 → 把驳回原文贴进账本，不许凭印象说「应该是图片问题」

## 坑

1. **改了页面忘了注册 `app.json`** → 开发者工具里手动跳能进，扫码进去是白屏，两边不一样。这是最常见的「跟 10 天前一模一样」假象来源之一。
2. **`urlCheck: false` 只在工具里生效**，真机一律按正式域名校验。以为配了 urlCheck 真机就能打 IP，必挂。
3. **体验版和预览版不是一回事**：预览码 25 分钟过期、只有扫码那个人能看；体验版要上传+设为体验版，且体验成员名单里得有你。
4. **cli 登录态失效**（`cli login:false`）会导致命令行自动上传失败，这时必须人工在开发者工具里点上传，别反复重试命令。
5. **别在云端改 `miniprogram/` 下的页面**——那是小龙虾的分工范围，改了会和他的本地版本打架。云端只碰 `backend/` 和配置里明确归我的部分。

## 怎么验证（做完拿什么证明对）
- `git grep -n "\"pages/xxx/xxx\"" miniprogram/app.json` 能命中 → 页面已注册
- `ls miniprogram/pages/xxx/` 四件套齐全
- `curl -s -o /dev/null -w "%{http_code}" https://yuanaikang.cn/api/...` = 200
- 码是小龙虾出的，**只有 sandy 扫码后说「能用了」才算交付**。我这边出口径之前不许说「已完成」
