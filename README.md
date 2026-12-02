# lanshi17_js

Tampermonkey(油猴)用户脚本集合。GitHub:https://github.com/lanshi17 有ai国外模型需要的可以访问:https://linxi.chat

## 解除学习通的code题目不能复制粘贴的功能
1. 仅在湖南农业大学的高级算法设计课程作业通过测试
2. 如果有补充欢迎联系!

## ChatGPT Plus 一键充值(chatgpt-plus-pay.user.js)

只做一件事:粘贴 Session JSON → 选地区 → 拿 pay.openai.com 支付链。
不切换账号、不读写 cookie、不需要 ST 有效,只用 `accessToken`(10 天有效期)。

### 安装
通过 raw 链接安装:https://raw.githubusercontent.com/lanshi17/lanshi17_js/master/chatgpt-plus-pay.user.js

### 使用步骤
1. 登录目标 ChatGPT 账号,打开 `chatgpt.com/api/auth/session`,全选复制 JSON
2. 点页面右下角 💳 悬浮按钮打开面板;可用鼠标或触控拖动按钮,刷新后保留位置
3. 把 JSON 粘贴进输入框
4. 点「🇵🇭 菲律宾 · PHP」(最便宜)——或选其他地区
5. 等 2–5 秒拿到 pay.openai.com 长链,复制后在干净浏览器里打开支付

### 注意
- `accessToken` 有效期 **10 天**,过期需重新粘贴新 JSON
- 每次生成会使同账号旧链失效,生成后当天完成支付
- 出口 IP 尽量与所选国家一致(PH 链走菲律宾节点最稳)
- OpenAI 有风控,切勿连点;15 秒冷却后再试

---

## ChatGPT 多账号一键切换(chatgpt-account-switcher.user.js)

在 chatgpt.com 保存多个账号的 sessionToken(ST),悬浮球 / 油猴菜单一键切换,支持备份导入导出。
原理:网页登录态 = HttpOnly cookie `__Secure-next-auth.session-token`,用 GM_cookie 删旧写新后刷新页面。

### 安装
1. 安装 [Tampermonkey](https://www.tampermonkey.net/)(GM_cookie 仅 Tampermonkey 支持)
2. 通过 raw 链接安装:https://raw.githubusercontent.com/lanshi17/lanshi17_js/master/chatgpt-account-switcher.user.js
   (或在 Tampermonkey 中新建脚本,粘贴 `chatgpt-account-switcher.user.js` 全部内容保存)

### 功能
- 悬浮球 + 油猴菜单双入口;面板深/浅色自适应(跟随系统)
- 悬浮球可用鼠标或触控拖动,刷新后保留位置
- 「保存当前账号」捕获当前登录 ST;「导入」支持 会话 JSON / 裸 ST / 备份 JSON(可批量)
- 「导入」支持任意结构 JSON:账号对象含 sessionToken / refresh_token / access_token 任一字段即可
  (兼容本脚本备份、sub2api、CLIProxyAPI 等导出);仅带 API/OAuth 凭证(无 ST)的账号
  标记「缺ST」,网页切换仍需 ST——登录该账号后点「保存当前账号」即自动合并补齐
- 缺 ST 的账号行主操作为「复制 Token」:一键复制 access_token / refresh_token,直接用于 API/Codex 侧
- 「导入」支持选择本地 JSON/TXT 文件(可多选),与粘贴等效
- 一键切换账号,超长 ST 自动分块写入;切换失败有 toast 提示
- 「备份」一键导出全部账号 JSON 到剪贴板,导入可批量还原
- 已保存账号的会话失效时,页面顶部横幅提示并引导处理
- 两步删除确认,误触不会丢账号

### 安全须知
- ST 是账号钥匙,明文存在本机 Tampermonkey 存储里(仅本机本浏览器),勿导出分享

- 在 chatgpt.com 执行“登出所有设备”会使所有已存 ST 全部失效
- ST 过期(约 30 天滚动)后,需在该账号登录状态下点「保存当前账号」重新捕获
- 本脚本只读写你自己的会话 cookie,不外发任何数据

## 许可证

本项目基于 [MIT License](./LICENSE) 发布(Copyright (c) 2026 lanshi17)。
各用户脚本头部均含 `@license MIT` 元数据声明;二次分发请保留许可证与版权声明。
