# lanshi17_js

Tampermonkey(油猴)用户脚本集合。GitHub:https://github.com/lanshi17 有ai国外模型需要的可以访问:https://linxi.chat

## 解除学习通的code题目不能复制粘贴的功能
1. 仅在湖南农业大学的高级算法设计课程作业通过测试
2. 如果有补充欢迎联系!

## ChatGPT 多账号切换与 Plus 订阅(chatgpt-account-switcher.user.js)

在 chatgpt.com 保存多个账号的 sessionToken(ST),悬浮球 / 油猴菜单一键切换,支持备份导入导出。
原理:网页登录态 = HttpOnly cookie `__Secure-next-auth.session-token`,用 GM_cookie 删旧写新后刷新页面。

### 安装
1. 安装 [Tampermonkey](https://www.tampermonkey.net/)(GM_cookie 仅 Tampermonkey 支持)
2. 通过 raw 链接安装:https://raw.githubusercontent.com/lanshi17/lanshi17_js/master/chatgpt-account-switcher.user.js
   (或在 Tampermonkey 中新建脚本,粘贴 `chatgpt-account-switcher.user.js` 全部内容保存)

原 `chatgpt-plus-pay.user.js` 已合并，不再单独维护。请停用旧脚本，更新切换脚本并允许访问 `chatgpt.com` 和 `api.stripe.com`。油猴按脚本隔离存储，旧脚本保存的 Token 不会自动迁移，需重新粘贴。

### 订阅代理
- 生成支付链接默认使用 `http://127.0.0.1:7890`，需自行启动代理。点「订阅 Plus」里的「代理」或油猴菜单「设置订阅代理」可修改，支持 HTTP、HTTPS 和 SOCKS5，例如 `socks5://127.0.0.1:1080`。请只使用可信代理。
- [油猴逐请求代理](https://www.tampermonkey.net/documentation.php?locale=en&q=GM_xmlhttpRequest)需要 Firefox + Tampermonkey 5.5.6233 或更新版本。不支持时会中止，不会自动改为直连。
- Chrome、Edge 等浏览器请先配置浏览器或系统代理，确保 `chatgpt.com` 和 `api.stripe.com` 走代理，再在「代理」中输入 `browser`。该模式跟随浏览器规则，脚本无法验证出口，配置不当可能直连。
- 上述设置只管生成链接时的会话查询、checkout 和 Stripe 初始化，不改变账号切换、网页访问或付款页的网络设置。打开链接时如需代理，请另为 `pay.openai.com` 等支付域名配置浏览器代理。

### 生成 Plus 支付链接
1. 打开悬浮球 →「订阅 Plus」。留空使用面板显示的账号；也可以粘贴目标账号的 `https://chatgpt.com/api/auth/session` JSON 或裸 JWT，无需切换账号。
2. 点地区预设，或输入国家和币种后点「生成」。粘贴模式只保存 `accessToken` 到本机油猴存储，后续优先使用；点「清除 Token」恢复使用账号。不要分享 Token 或支付链接。
3. 复制链接、新标签打开或直接跳转。每次生成可能使同账号旧链接失效，操作间隔至少 15 秒。Token 失效时重新粘贴最新会话。

账号行的「订阅」只用该账号，默认自动生成 PH/PHP，不使用粘贴区保存的 Token。可在油猴菜单关闭自动生成。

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
