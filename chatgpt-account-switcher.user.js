// ==UserScript==
// @name         ChatGPT 多账号一键切换(本地 ST)
// @namespace    codex-plus
// @version      1.12.0
// @description  在 chatgpt.com 保存多个账号的 sessionToken(ST),悬浮球/菜单一键切换,支持备份导入导出。新增 Plus 订阅支付链一键生成(菲律宾 PHP 置顶,Stripe init 三步长链,可直跳 pay.openai.com 支付页)。原理:网页登录态 = HttpOnly cookie `__Secure-next-auth.session-token`,用 GM_cookie 删旧写新后刷新。需要 Tampermonkey(GM_cookie 仅 TM 支持)。导入支持任意结构 JSON:账号对象含 sessionToken / refresh_token / access_token 任一字段即可识别。
// @author       codex_plus
// @match        https://chatgpt.com/*
// @license      MIT
// @grant        GM_cookie
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      chatgpt.com
// @connect      api.stripe.com
// @run-at       document-idle
// @noframes
// ==/UserScript==

/*
 * 安全须知:
 * - ST 是账号钥匙,明文存在 Tampermonkey 脚本存储里(仅本机本浏览器)。勿导出分享;「备份」导出的 JSON 同样含明文 ST。
 * - 在 chatgpt.com 执行“登出所有设备”会使所有已存 ST 全部失效。
 * - ST 的 access_token 声明 exp-iat 实测固定 10 天(session 记录 90 天);过期后需在该账号登录状态下点“保存当前账号”重新捕获。
 *   服务端还可能因设备/出口 IP 变化提前吊销,切换后如被弹回登录页即为该情况。
 * - 本脚本只读写你自己的会话 cookie,不外发任何数据。
 *
 * v1.1.0
 * - UI:悬浮球入口;面板深/浅色自适应(跟随系统),账号列表 + 当前高亮,两步删除确认,
 *       导入改为面板内文本框(不再用 prompt),toast 堆叠显示,Esc/遮罩点击关闭
 * - 逻辑:捕获即标记为当前账号;页面加载时按实际会话校正 active(手动换号后不再显示陈旧标记);
 *        切换/写 cookie 失败可见(toast);会话探测 5s 超时;分块序号解析加 NaN 防御
 * - 新增:备份导出/导入(导入兼容本脚本导出的备份 JSON)
 *
 * v1.2.0
 * - 导入:支持任意结构的 JSON —— 递归扫描,账号对象含 sessionToken / refresh_token /
 *       access_token 任一凭证字段即可识别(兼容本脚本备份、sub2api、CLIProxyAPI 等导出:
 *       accounts/auths 数组或映射、单账号对象、多层嵌套均可);同键自动去重合并
 * - 仅带 API/OAuth 凭证(无 ST)的账号也可导入:列表标记「缺ST」,网页切换仍需 ST,
 *       登录该账号后点「保存当前账号」即自动合并补齐
 * - 捕获/导入统一 upsert 合并,保留既有凭证字段;账号可携带 platform/refresh_token/access_token
 *
 * v1.4.0
 * - 导入后自动更新 ST:当前浏览器登录态若命中导入账号,直接用真实 cookie 覆盖导入的旧 ST
 * - 启动自愈:ST 滚动续期后页面加载时静默覆盖存量,不再误报过期
 * - 失效提醒降噪:同一账号只提醒一次,点掉横幅后本轮不再刷屏;登录态恢复后重置
 *
 * v1.5.0(合并上游 1837620622/chatgpt-specimen-toolbox 订阅链路)
 * - 新增 Plus 订阅支付链:菲律宾 PH/PHP 置顶 + 自定义 country/currency,一次只生成一条(后链使前链失效)
 * - 长链引擎照抄上游三步法:POST /backend-api/payments/checkout → POST api.stripe.com/v1/payment_pages/{cs}/init
 *   → host 重写 checkout.stripe.com → pay.openai.com;Stripe init 失败自动回退 checkout 响应直链
 * - 面板新增「订阅 Plus」视图:常用区快捷按钮 + 结果展示(复制/新标签打开/当前页直跳);行内「订阅」按钮按当前行账号的 accessToken 生成
 * - GM_xmlhttpRequest 打 Stripe(绕同源,需 @connect api.stripe.com 声明);请求体仅 plan_name/checkout_ui_mode/billing_details/cancel_url,刻意不塞 success_url/entry_point/promo_campaign/locale
 * - 借用账号已存 accessToken(无则用当前登录态);accessToken 不落盘,仅内存使用,不外发第三方
 *
 * v1.6.0(同步 /api/auth/session 新字段)
 * - session 新增顶层 account{id(工作区UUID),planType,structure,residencyRegion} 与
 *   statsigContext{locale,country,deviceId};parseSession 只认新结构
 * - 账号匹配:accountId 用 account.id 工作区 UUID;按 email 或 UUID 命中
 * - 捕获/续期顺带落库 planType/name;列表非 free 账号显示套餐徽标(PLUS/PRO)
 *
 * v1.6.1
 * - 导入容错:整体解析失败时截取 JSON 子串/逐行重试,粘贴内容前后混入杂字符不再误判
 * - toast 去重:相同消息连点不堆叠,只刷新计时
 *
 * v1.7.0(checkout 链路加固)
 * - 修复畸形 session 崩溃:captureCurrent 在缺 account 时返回 null + toast,不再 TypeError;main 同步守卫
 * - 请求指纹一致:Stripe init 删除伪造 User-Agent;browser_locale / elements locale 跟随 navigator.language;
 *   checkout Accept-Language 跟随 navigator.languages(此前硬编码 zh-CN,与 IP/UA 矛盾是风控特征)
 * - checkout 30s 超时(可注入),挂起不再永久 busy;订阅 15s 冷却落 store,关面板重开仍生效
 * - stripeFetch 白名单改用 URL 解析:校验 https + 精确 host + 规范化 pathname,拦路径穿越
 *
 * v1.7.1(切换健壮性)
 * - 删旧 cookie 失败不再静默吞错:直接中止、不写新 ST。此前残留旧分块会被 readCurrentSt 拼成垃圾串,
 *   再由自愈流程覆盖已存 ST,导致该账号之后每次切换都秒退且无法自愈
 * - 切换后先向 /api/auth/session 校验服务端是否真的认这个会话;明确被拒则不刷新页面并说明原因
 *   (刷新只会把人弹到登录页、把原因冲掉);校验本身异常时不拦,照常刷新
 * - 修正 ST 有效期说明:access_token 的 exp-iat 实测固定 10 天,不是 30 天
 *
 * v1.7.2(会话 cookie 名去硬编码 + 失败可归因)
 * - 不再假设 cookie 叫 __Secure-next-auth.session-token:捕获时记录真实 cookie 名/域名,
 *   切换时原样写回,任何前缀(next-auth / authjs)都可用;删除也按后缀匹配,清得干净
 * - 刷新后回读上次切换结果:区分「写入即被服务端拒绝」与「服务端接受后又被吊销」,
 *   两种失败原本都只表现为秒退,现在会直接说明是哪一种
 *
 * v1.9.0(错误提示补全 + 代码小修)
 * - subErrMsg 补全 401/403 分支:accessToken 被吊销、账号权限不足各给出可操作提示,不再直接甩原始英文
 * - inferMerchantPath 改用 Array.includes,可读性一致
 * - subTip 文案加分隔空格,账号名与说明不再粘连
 * - buildBothCheckoutUrls 返回值改用对象简写
 * - runSub 函数缩进统一
 *
 * v1.8.0(备份/导入/导出优化 + 界面打磨)
 * - 备份可导出为 .json 文件(文件名带本地时间,多次导出不覆盖),剪贴板导出保留;payload 升到 version 2 并带 count
 * - 导入回报「新增 X 个,更新 Y 个」,不再只报总数;支持把文件直接拖到面板上导入;Ctrl/Cmd+Enter 提交
 * - 账号多于一屏时出现搜索框,按子串即时过滤
 * - 面板加宽到 380px、列表高度自适应(52vh 上限),空状态与导入区文案重写;复制 Token 成功给按钮文字反馈
 *
 * v1.10.2(充值链路修复)
 * - postCheckout 新增 oai-device-id / oai-language 请求头(来自 session statsigContext.deviceId);
 *   ChatGPT 前端签所有 /backend-api/ 请求时必带,缺失常导致 400/403
 * - generatePlusLink 顺手拿当前 session deviceId 并透传给 postCheckout
 * - subErrMsg 修 unusual activity 正则:API 实际返回下划线 unusual_activity,原正则空格版永不命中
 * - 错误提示补充 HTTP 状态码标注([HTTP 400/401/403/404])、新增 404 分支
 * - postCheckout 加 credentials: "same-origin" 显式声明,错误 message 格式统一
 *
 * v1.10.1(修复切换后会话快速过期)
 * - readCurrentCookieSet 在捕获时同步保存 expirationDate
 * - applySwitch 写 cookie 时带上原始 expirationDate;若记录为空或已过期,默认延长 90 天,
 *   避免写成 session cookie(关标签即失效)
 * - refreshCurrentSt 续期时一并更新 cookieSet,保持 expirationDate 与实际 token 同步
 *
 * v1.12.0(备份/导入/账号列表修复)
 * - 备份往返保留 cookieSet/planType/name/accountId;下载链接延后 60s 释放;面板补「复制备份」按钮
 * - 导入:带顶层凭证的对象不再被 data/payload 等容器键误判;支持 /api/auth/session 的 account.id/planType
 * - 多行 JSONL 逐行收集全部账号;裸 ST 去重;导入自愈完成后刷新面板
 * - 列表:当前账号置顶且禁用切换按钮;操作按钮收进第二行避免邮箱截断;搜索覆盖邮箱/名称/平台/套餐;
 *   刷新面板保留搜索词与滚动位置;支持行内重命名
 */
(function () {
  "use strict";

  if (typeof GM_cookie === "undefined" || typeof GM_cookie.list !== "function") {
    // 必须在 Tampermonkey 下运行;测试环境由 harness 预置 GM_cookie shim
    if (!window.__CAS_TEST__) return;
  }

  // ---------- 常量 / 存储 ----------
  const COOKIE_BASE = "__Secure-next-auth.session-token";
  const CHUNK_SIZE = 3500; // NextAuth 单 cookie 上限约 4KB,超长按 .0/.1/.2 分块
  const SECURE = COOKIE_BASE.startsWith("__Secure-");

  const store = {
    get: (k, d) => (GM_getValue(k) === undefined ? d : GM_getValue(k)),
    set: (k, v) => GM_setValue(k, v),
  };
  const getAccounts = () => store.get("cas_accounts", {});
  const putAccounts = (a) => store.set("cas_accounts", a);
  const getActive = () => store.get("cas_active", null);
  const setActive = (n) => store.set("cas_active", n);

  // 统一按主键合并写入:捕获/导入共用;缺省字段保留旧值(如先导入 API 凭证、后补 ST)
  function upsertAccount(key, patch) {
    const all = getAccounts();
    const prev = all[key] || {};
    all[key] = {
      st: patch.st || prev.st || "",
      refreshToken: patch.refreshToken || prev.refreshToken || "",
      accessToken: patch.accessToken || prev.accessToken || "",
      platform: patch.platform || prev.platform || "",
      email: patch.email || prev.email || "",
      name: patch.name || prev.name || "",
      accountId: patch.accountId || prev.accountId || "",
      planType: patch.planType || prev.planType || "",
      cookieSet: (patch.cookieSet && patch.cookieSet.length) ? patch.cookieSet : (prev.cookieSet || []),
      addedAt: prev.addedAt || patch.addedAt || new Date().toISOString(),
    };
    putAccounts(all);
    return all[key];
  }

  // ---------- 工具 ----------
  // 所有动态文案一律走 textContent,杜绝把账号名拼进 HTML(账号名来自外部 JSON)
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  function deepFind(obj, key) {
    if (Array.isArray(obj)) {
      for (const v of obj) { const r = deepFind(v, key); if (r !== undefined) return r; }
      return undefined;
    }
    if (obj && typeof obj === "object") {
      for (const [k, v] of Object.entries(obj)) {
        if (k === key && typeof v === "string" && v) return v;
      }
      for (const v of Object.values(obj)) { const r = deepFind(v, key); if (r !== undefined) return r; }
    }
    return undefined;
  }

  // ---- 通用 JSON 账号提取:任意结构,账号对象含任一必需凭证字段即可识别 ----
  // 必需凭证字段 = sessionToken(网页 ST)/ refresh_token / access_token 之一
  const CONTAINER_KEYS = ["accounts", "auths", "items", "list", "data", "result", "payload"];

  function isContainer(o) {
    for (const k of CONTAINER_KEYS) if (o[k] !== undefined) return true;
    const vals = Object.values(o);
    // 全由对象/数组组成的聚合(如备份里 name → account 的映射)不是账号本身
    return vals.length > 0 && vals.every((v) => v && typeof v === "object");
  }

  function pickStr(o, keys) {
    for (const k of keys) {
      const v = deepFind(o, k);
      if (typeof v === "string" && v) return v;
    }
    return "";
  }

  function parseCookieSet(v) {
    if (!Array.isArray(v)) return [];
    const out = [];
    for (const c of v) {
      if (!c || typeof c !== "object" || typeof c.name !== "string" || typeof c.value !== "string") continue;
      out.push({
        name: c.name,
        value: c.value,
        domain: typeof c.domain === "string" ? c.domain : "",
        expirationDate: typeof c.expirationDate === "number" ? c.expirationDate : null,
      });
    }
    return out;
  }

  // 从单个对象里抠出账号;不是账号(容器/无凭证字段)返回 null
  function accountFromAny(o, hint) {
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    // 顶层自带凭证的对象即使带 data/payload 等键也是账号本身,不能按容器跳过
    const direct = ["sessionToken", "session_token", "st", "refresh_token", "refreshToken", "access_token", "accessToken"]
      .some((k) => typeof o[k] === "string" && o[k]);
    if (!direct && isContainer(o)) return null;
    const st = pickStr(o, ["sessionToken", "session_token", "st"]); // "st" 兼容本脚本备份格式
    const refreshToken = pickStr(o, ["refresh_token", "refreshToken"]);
    const accessToken = pickStr(o, ["access_token", "accessToken"]);
    if (!st && !refreshToken && !accessToken) return null;
    const acctObj = o.account && typeof o.account === "object" ? o.account : null;
    const email = pickStr(o, ["email"]);
    const name = (typeof o.name === "string" && o.name) ? o.name
      : (o.user && typeof o.user.name === "string" ? o.user.name : "");
    const accountId = pickStr(o, ["account_id", "accountId", "chatgpt_account_id"]) ||
      (acctObj && typeof acctObj.id === "string" ? acctObj.id : "");
    const planType = pickStr(o, ["planType", "plan_type"]);
    const cookieSet = parseCookieSet(o.cookieSet);
    const type = typeof o.type === "string" && o.type ? o.type : "";
    const platform = (typeof o.platform === "string" && o.platform) ? o.platform : (type !== "oauth" ? type : "");
    return { st, refreshToken, accessToken, email, name, accountId, planType, cookieSet, platform, addedAt: pickStr(o, ["addedAt"]), hint: hint || "" };
  }

  // 命中即收、不再下钻(防止把 credentials 再拆成第二个账号);未命中则按键继续找
  function collectAccounts(node, out, hint) {
    if (Array.isArray(node)) {
      for (const v of node) collectAccounts(v, out, "");
      return;
    }
    if (!node || typeof node !== "object") return;
    const acct = accountFromAny(node, hint);
    if (acct) { out.push(acct); return; }
    for (const [k, v] of Object.entries(node)) collectAccounts(v, out, k);
  }

  // ---------- 样式(注入 <style>,不依赖 GM_addStyle) ----------
  const CSS = `
#cas-panel,#cas-launch,#cas-alert,#cas-toasts{
  --cas-bg:#ffffff;--cas-fg:#0d0d0d;--cas-muted:#8e8ea0;--cas-border:#e5e5e5;
  --cas-chip:#f7f7f8;--cas-accent:#10a37f;--cas-accent-soft:rgba(16,163,127,.12);
  --cas-danger:#ef4444;--cas-shadow:0 12px 40px rgba(0,0,0,.18);
  font:13px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
}
@media (prefers-color-scheme:dark){
  #cas-panel,#cas-launch,#cas-alert,#cas-toasts{
    --cas-bg:#1e1f20;--cas-fg:#ececf1;--cas-muted:#9b9ba1;--cas-border:#3a3b3e;
    --cas-chip:#2a2b2e;--cas-accent-soft:rgba(16,163,127,.22);
    --cas-danger:#f87171;--cas-shadow:0 12px 40px rgba(0,0,0,.55);
  }
}
#cas-backdrop{position:fixed;inset:0;z-index:2147483646;background:transparent}
#cas-card{position:fixed;top:64px;right:16px;z-index:2147483647;width:min(380px,100vw - 32px);background:var(--cas-bg);
  box-sizing:border-box;max-height:calc(100vh - 80px);overflow-y:auto;
  color:var(--cas-fg);border:1px solid var(--cas-border);border-radius:16px;box-shadow:var(--cas-shadow)}
#cas-card.is-drop{outline:2px dashed var(--cas-accent);outline-offset:-8px}
#cas-head{display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:12px 14px;border-bottom:1px solid var(--cas-border)}
#cas-title{font-size:14px;font-weight:700}
#cas-current{color:var(--cas-muted);font-size:12px;margin-top:2px;max-width:260px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#cas-close{border:0;background:none;color:var(--cas-muted);font-size:20px;line-height:1;
  cursor:pointer;padding:2px 8px;border-radius:6px;font-family:inherit;flex:none}
#cas-close:hover{color:var(--cas-fg);background:var(--cas-chip)}
#cas-tools{padding:8px 12px 0}
#cas-search{width:100%;box-sizing:border-box;padding:6px 10px;border:1px solid var(--cas-border);
  border-radius:9px;background:var(--cas-chip);color:var(--cas-fg);font:12px/1.5 inherit}
#cas-search:focus{outline:none;border-color:var(--cas-accent)}
#cas-list{max-height:min(52vh,420px);overflow-y:auto;padding:6px}
.cas-btn.is-done{border-color:var(--cas-accent);color:var(--cas-accent)}
.cas-row{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;padding:8px 10px;border-radius:10px}
.cas-row:hover{background:var(--cas-chip)}
.cas-row.is-active{background:var(--cas-accent-soft)}
.cas-row-actions{flex:1 0 100%;display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;padding-left:18px}
.cas-btn:disabled{opacity:.5;cursor:default}
.cas-dot{width:8px;height:8px;border-radius:50%;background:var(--cas-border);flex:none}
.cas-dot.is-on{background:var(--cas-accent)}
.cas-badge{flex:none;font-size:10px;line-height:1;padding:3px 6px;border-radius:6px;
  border:1px solid var(--cas-border);color:var(--cas-muted);background:var(--cas-chip)}
.cas-badge-plan{color:var(--cas-accent);border-color:var(--cas-accent);background:transparent}
.cas-row-main{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cas-row.is-active .cas-row-main{color:var(--cas-accent);font-weight:600}
.cas-btn{border:1px solid var(--cas-border);border-radius:8px;background:var(--cas-bg);color:var(--cas-fg);
  padding:3px 10px;font-size:12px;cursor:pointer;font-family:inherit;flex:none}
.cas-btn:hover{background:var(--cas-chip)}
.cas-btn-primary{background:var(--cas-accent);border-color:var(--cas-accent);color:#fff}
.cas-btn-primary:hover{background:var(--cas-accent);filter:brightness(1.08)}
.cas-btn-del:hover{border-color:var(--cas-danger);color:var(--cas-danger)}
.cas-btn-del.is-armed{background:var(--cas-danger);border-color:var(--cas-danger);color:#fff}
.cas-empty{color:var(--cas-muted);padding:18px 14px;line-height:1.8;font-size:12.5px}
.cas-empty b{color:var(--cas-fg);font-weight:600}
#cas-foot{display:flex;flex-wrap:wrap;gap:8px;padding:10px 12px;border-top:1px solid var(--cas-border)}
#cas-import-view{display:none;padding:10px 12px;border-top:1px solid var(--cas-border)}
#cas-import-view.is-open{display:block}
#cas-import-text,#cas-sub-token{width:100%;box-sizing:border-box;height:96px;resize:vertical;padding:8px;
  border:1px solid var(--cas-border);border-radius:8px;background:var(--cas-chip);color:var(--cas-fg);
  font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
#cas-import-text:focus,#cas-sub-token:focus{outline:none;border-color:var(--cas-accent)}
#cas-import-file{display:none}
#cas-import-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:8px}
#cas-launch{--launcher-size:40px;position:fixed;right:20px;bottom:20px;z-index:2147483646;
  box-sizing:border-box;width:var(--launcher-size);height:var(--launcher-size);
  border-radius:50%;border:1px solid var(--cas-border);background:var(--cas-bg);color:var(--cas-fg);
  font:600 15px/1 system-ui,-apple-system,sans-serif;cursor:grab;touch-action:none;user-select:none;
  box-shadow:0 4px 16px rgba(0,0,0,.25);opacity:.85;transition:opacity .15s}
#cas-launch:hover{opacity:1}
#cas-launch.is-positioned{right:auto;bottom:auto;
  left:clamp(0px,var(--launcher-x),calc(100% - var(--launcher-size)));
  top:clamp(0px,var(--launcher-y),calc(100% - var(--launcher-size)))}
#cas-launch.is-dragging{cursor:grabbing}
#cas-alert{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;
  display:flex;align-items:center;gap:8px;background:#7f1d1d;color:#fff;padding:8px 12px;border-radius:10px;
  box-shadow:0 8px 24px rgba(0,0,0,.3);max-width:min(560px,92vw)}
.cas-alert-text{font-size:12.5px}
.cas-alert-btn{border:0;background:none;color:#fff;cursor:pointer;font-size:12.5px;
  padding:3px 8px;border-radius:6px;font-family:inherit;flex:none}
.cas-alert-btn:hover{background:rgba(255,255,255,.15)}
.cas-alert-btn.cas-btn-primary{background:var(--cas-accent);border-color:var(--cas-accent);color:#fff}
#cas-toasts{position:fixed;right:16px;bottom:72px;z-index:2147483647;display:flex;
  flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none}
.cas-toast{background:#202123;color:#fff;padding:9px 13px;border-radius:10px;font-size:13px;
  box-shadow:0 4px 16px rgba(0,0,0,.35);max-width:360px;animation:cas-in .18s ease-out}
@keyframes cas-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
#cas-sub-view{display:none;padding:10px 12px;border-top:1px solid var(--cas-border)}
#cas-sub-view.is-open{display:block}
#cas-sub-view .cas-sub-title,#cas-sub-source{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px}
#cas-sub-view .cas-sub-title{font-weight:700;font-size:13px}
#cas-sub-source{font-size:12px;overflow-wrap:anywhere}
#cas-sub-token{display:block;height:58px;margin-bottom:10px}
#cas-sub-token[hidden]{display:none}
#cas-sub-proxy{flex:0 1 auto;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cas-presets{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
.cas-preset{border:1px solid var(--cas-border);border-radius:8px;background:var(--cas-bg);color:var(--cas-fg);
  padding:4px 10px;font-size:12px;cursor:pointer;font-family:inherit}
.cas-preset:hover{background:var(--cas-chip)}
.cas-preset.is-ph{border-color:var(--cas-accent);background:var(--cas-accent-soft);font-weight:700}
.cas-preset:disabled{opacity:.5;cursor:wait}
.cas-sub-custom{display:flex;gap:6px;margin-bottom:8px}
.cas-sub-custom input{flex:1;min-width:0;padding:5px 8px;border:1px solid var(--cas-border);border-radius:8px;
  background:var(--cas-chip);color:var(--cas-fg);font:12px/1.5 inherit}
.cas-sub-custom input:focus{outline:none;border-color:var(--cas-accent)}
#cas-sub-status{font-size:12px;min-height:18px;margin-bottom:6px;overflow-wrap:anywhere}
#cas-sub-result{display:none;flex-direction:column;gap:6px}
#cas-sub-result.is-open{display:flex}
#cas-sub-link{font-size:11.5px;word-break:break-all;color:var(--cas-accent);max-height:54px;overflow-y:auto}
#cas-sub-actions{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
`;

  function injectStyle() {
    if (document.getElementById("cas-style")) return;
    const s = document.createElement("style");
    s.id = "cas-style";
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function toast(msg, ms) {
    let host = document.getElementById("cas-toasts");
    if (!host) {
      host = el("div");
      host.id = "cas-toasts";
      document.documentElement.appendChild(host);
    }
    // 同样的报错(如连点「确认导入」)不堆叠,已在屏上就刷新计时
    for (const old of host.children) {
      if (old.textContent === msg) { clearTimeout(old._casTimer); old._casTimer = setTimeout(() => old.remove(), ms || 3000); return; }
    }
    const t = el("div", "cas-toast", msg);
    host.appendChild(t);
    t._casTimer = setTimeout(() => t.remove(), ms || 3000);
  }

  // ---------- 会话 / GM_cookie Promise 封装 ----------
  async function fetchSession() {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch("/api/auth/session", { credentials: "same-origin", signal: ctrl.signal });
      clearTimeout(timer);
      if (!r.ok) return null;
      const j = await r.json();
      return j && j.user ? j : null;
    } catch (e) {
      return null;
    }
  }

  // session 结构:account{id(工作区UUID),planType,structure,residencyRegion} +
  // statsigContext{locale,country,deviceId};user.id 是 user-xxx,与 account.id 不同。
  function parseSession(sess) {
    if (!sess || !sess.account || !sess.user) return null;
    const sg = sess.statsigContext || {};
    return {
      email: sess.user.email,
      name: sess.user.name,
      accountId: sess.account.id,
      userId: sess.user.id,
      planType: sess.account.planType,
      structure: sess.account.structure,
      residencyRegion: sess.account.residencyRegion,
      expires: sess.expires || "",
      locale: sg.locale || "",
      country: sg.country || "",
      deviceId: sg.deviceId || "",
    };
  }
  function sessionMatchesAcct(p, acct) {
    return !!((p.email && p.email === acct.email) || (p.accountId && p.accountId === acct.accountId));
  }

  const gmList = () =>
    new Promise((res, rej) =>
      GM_cookie.list({}, (cookies, err) => (err ? rej(err) : res(cookies || []))));
  const gmSet = (details) =>
    new Promise((res, rej) =>
      GM_cookie.set(details, (err) => (err ? rej(err) : res())));
  const gmDelete = (details) =>
    new Promise((res, rej) =>
      GM_cookie.delete(details, (err) => (err ? rej(err) : res())));

  // 会话 cookie 的实际名字不再写死:next-auth / authjs 等前缀都可能出现,只匹配后缀
  const SESSION_COOKIE_RE = /(?:^|\.)session-token(?:\.\d+)?$/;
  const isSessionCookie = (c) => SESSION_COOKIE_RE.test(c.name);
  const isChunkName = (name) => /\.\d+$/.test(name);

  function numSuffix(name) {
    const m = name.lastIndexOf(".");
    if (m < 0) return -1;
    const n = parseInt(name.slice(m + 1), 10);
    return Number.isNaN(n) ? -1 : n;
  }

  function chunkSt(st) {
    if (st.length <= CHUNK_SIZE) return [st];
    return st.match(new RegExp(".{1," + CHUNK_SIZE + "}", "g")) || [st];
  }

  // 读取当前浏览器里的实际 ST(分块按序重组);读不到返回 ""
  async function readCurrentSt() {
    return (await readCurrentCookieSet()).map((c) => c.value).join("");
  }
  // 记录当前会话 cookie 的完整集合(名字/值/domain),切换时原样写回。
  // 这样即使服务端给 cookie 改了名(next-auth → authjs),脚本也不必跟着改。
  async function readCurrentCookieSet() {
    const cs = (await gmList().catch(() => [])).filter(isSessionCookie);
    // 分块(.0/.1/…)按序重组;整 cookie 与分块并存属异常残留,以分块为准
    const numbered = cs.filter((c) => isChunkName(c.name))
      .sort((a, b) => numSuffix(a.name) - numSuffix(b.name));
    const list = numbered.length ? numbered : cs;
    return list.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain || location.hostname,
      expirationDate: c.expirationDate || null,
    }));
  }
  // 登录态对上已存账号且浏览器 ST 与存量不一致时静默覆盖(导入旧快照 / ST 滚动续期自愈)
  // 返回更新的账号名;未登录/对不上/一致返回 null,不打扰用户
  async function refreshCurrentSt(candidates) {
    const sess = await fetchSession();
    if (!sess) return null;
    const cookieSet = await readCurrentCookieSet();
    const st = cookieSet.map((c) => c.value).join("");
    if (!st) return null;
    const p = parseSession(sess);
    const all = getAccounts();
    const names = (candidates && candidates.length ? candidates : Object.keys(all));
    for (const n of names) {
      const acct = all[n];
      if (!acct) continue;
      if (n === p.email || sessionMatchesAcct(p, acct)) {
        const changed = acct.st !== st;
        if (changed) upsertAccount(n, {
          st, email: p.email || acct.email, name: p.name || acct.name,
          accountId: p.accountId || acct.accountId, planType: p.planType || acct.planType,
          cookieSet, // 同步过期时间:旧 cookieSet 里的 expirationDate 已随滚动续期变化
        });
        setActive(n);
        store.set("cas_invalid", false);
        return changed ? n : null;
      }
    }
    return null;
  }


  // ---------- 核心:捕获 / 导入 / 切换 / 备份 ----------
  async function captureCurrent() {
    const sess = await fetchSession();
    if (!sess) { toast("当前未登录,无法捕获账号"); return null; }
    const cookieSet = await readCurrentCookieSet();
    const st = cookieSet.map((c) => c.value).join("");
    if (!st) { toast("未找到会话 cookie(ST)"); return null; }

    const p = parseSession(sess);
    if (!p) { toast("会话字段缺失:响应缺 account 或 user,无法保存"); return null; }
    const key = p.email;
    // accountId 存新工作区 UUID;planType/name 落库,列表显示套餐徽标
    upsertAccount(key, {
      st, email: p.email, name: p.name,
      accountId: p.accountId, planType: p.planType, cookieSet,
    });
    setActive(key); // 捕获的就是当前登录态,直接对齐,避免面板显示陈旧的「当前」
    toast("已保存/更新账号:" + key);
    return key;
  }

  function importAccountsJson(parsed) {
    const found = [];
    collectAccounts(parsed, found, "");
    if (!found.length) {
      toast("JSON 里找不到可导入的账号:账号对象需含 sessionToken / refresh_token / access_token 任一字段");
      return null;
    }
    const before = getAccounts();
    const seen = new Set();
    let n = 0, added = 0, updated = 0, missingSt = 0;
    const imported = [];
    for (const f of found) {
      const email = f.email ||
        (f.name && f.name.includes("@") ? f.name : "") ||
        (f.hint && f.hint.includes("@") ? f.hint : "");
      // 主键:邮箱 > 名称 > 父级 key(兼容本脚本备份的 name→账号映射)> account_id
      const key = email || f.name || f.hint || f.accountId || "acct-" + Date.now() + "-" + n;
      const existed = !!before[key] || seen.has(key);
      if (existed) updated++; else added++;
      upsertAccount(key, {
        st: f.st, refreshToken: f.refreshToken, accessToken: f.accessToken,
        platform: f.platform, email, name: f.name, accountId: f.accountId,
        planType: f.planType, cookieSet: f.cookieSet, addedAt: f.addedAt,
      });
      seen.add(key); // 同一批导入内的重复项按更新处理
      imported.push(key);
      if (!f.st) missingSt++;
      n++;
    }
    // 导入后自愈:若当前浏览器登录态正好是其中之一,直接用真实 ST 覆盖导入值
    // (导入的 ST 常是旧快照/滚动过期,当前 cookie 才是权威;不阻塞导入 toast)
    refreshCurrentSt(imported).then(() => {
      if (document.getElementById("cas-panel")) refreshPanel();
    });
    toast("导入完成:新增 " + added + " 个,更新 " + updated + " 个" +
      (missingSt ? "(" + missingSt + " 个缺 ST:网页切换需 ST,登录该账号后点「保存当前账号」补齐)" : ""));
    refreshPanel();
    return { total: n, added: added, updated: updated, missingSt: missingSt };
  }

  function importJson(text) {
    text = (text || "").trim();
    if (!text) { toast("内容为空"); return null; }

    if (/^[A-Za-z0-9_\-.]{20,}$/.test(text)) {
      const all = getAccounts();
      const existing = Object.keys(all).find((k) => all[k] && all[k].st === text);
      if (existing) {
        toast("该 ST 已存在:" + existing);
        refreshPanel();
        return existing;
      }
      const name = "acct-" + Date.now();
      upsertAccount(name, { st: text }); // 直接粘贴裸 ST
      toast("已导入账号:" + name);
      refreshPanel();
      return name;
    }

    let parsed = null;
    // 直接解析;失败降级:截首个 { 到末尾 } 的子串,再逐行收集所有对象
    // (复制 session 常混入尾巴杂字符,整段 JSON.parse 会直接判死)
    const slice = (s) => {
      const i = s.indexOf("{"), j = s.lastIndexOf("}");
      return i >= 0 && j > i ? JSON.parse(s.slice(i, j + 1)) : null;
    };
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      try { parsed = slice(text); }
      catch (e2) {
        const items = [];
        for (const line of text.split(/\r?\n/)) {
          const t = line.trim();
          if (!t) continue;
          try {
            items.push(JSON.parse(t));
          } catch (e3) {
            try { const o = slice(t); if (o) items.push(o); } catch (e4) {}
          }
        }
        if (items.length) parsed = items.length === 1 ? items[0] : items;
      }
      if (!parsed) { toast("不是合法 JSON,也不是 ST 字符串"); return null; }
    }
    return importAccountsJson(parsed);
  }

  /** 只做 cookie 换装,不刷新页面(测试钩子也用它) */
  async function applySwitch(name) {
    const acct = getAccounts()[name];
    if (!acct || (!acct.st && !acct.refreshToken && !acct.accessToken)) { toast("没有这个账号:" + name); return false; }
    if (!acct.st) { toast("「" + name + "」缺 ST(网页会话凭证),无法切换;请登录该账号后点「保存当前账号」补齐"); return false; }

    try {
      // 1) 删除现有会话 cookie(含历史分块)。删除失败必须中止:
      //    残留旧块 + 新值会让 readCurrentSt 拼出垃圾串,进而把该账号已存 ST 永久写坏
      const cookies = (await gmList().catch(() => [])).filter(isSessionCookie);
      const failed = [];
      for (const c of cookies) {
        try { await gmDelete({ name: c.name, domain: c.domain || location.hostname }); }
        catch (e) { failed.push(c.name); }
      }
      if (failed.length) {
        toast("切换中止:旧会话 cookie 删除失败(" + failed.join(",") + "),未写入新 ST。请手动清除该站 cookie 后重试");
        return false;
      }
      // 2) 写入 ST。优先按捕获时记录的 cookie 名/域名/过期时间原样写回(服务端可能已改名);
      //    老记录只有拼接后的 st 时,按默认名分块写。写入失败必须可见,不能默默烂在半路
      const set = (acct.cookieSet && acct.cookieSet.length) ? acct.cookieSet : null;
      const targets = set || chunkSt(acct.st).map((v, i, arr) => ({
        name: arr.length === 1 ? COOKIE_BASE : COOKIE_BASE + "." + i,
        value: v,
        domain: location.hostname,
        expirationDate: null,
      }));
      // 没记录过期时间的(旧存量/兜底写入),默认持久化 90 天,避免写成 session cookie
      const DEFAULT_EXP = () => Math.floor(Date.now() / 1000) + 90 * 86400;
      for (const c of targets) {
        const exp = (typeof c.expirationDate === "number" && c.expirationDate > Math.floor(Date.now() / 1000))
          ? c.expirationDate
          : DEFAULT_EXP();
        await gmSet({
          name: c.name,
          value: c.value,
          domain: c.domain || location.hostname,
          path: "/",
          secure: SECURE,
          httpOnly: true,
          sameSite: "lax",
          expirationDate: exp,
        });
      }
    } catch (e) {
      toast("切换失败:" + ((e && e.message) || e));
      return false;
    }
    return true;
  }

  // 换 cookie 后确认服务端真的认这个会话。
  // true=认;false=明确拒绝(未登录或换了别的号);null=无法判断(网络/解析异常,不拦)
  async function verifySession(acct) {
    try {
      const r = await fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) return false;
      const p = parseSession(await r.json());
      if (!p) return false; // 未登录 = 这个 ST 被拒
      return (!!p.email && p.email === acct.email) || (!!p.accountId && p.accountId === acct.accountId);
    } catch (e) {
      return null;
    }
  }

  // 刷新后回读上次切换结果:把「写入即被拒」与「接受了但随即被吊销」分开,
// 否则两种失败在用户眼里都只是「秒退」,无法定位。
  function reportLastSwitch(p) {
    const last = store.get("cas_last_switch", null);
    if (!last || !last.at || Date.now() - last.at > 180000) return;
    store.set("cas_last_switch", null); // 只报一次
    if (last.verdict === "rejected") {
      toast("上次切到 " + last.name + ":写入即被服务端拒绝 —— ST 已失效或该 cookie 不被识别");
    } else if (!p) {
      toast("上次切到 " + last.name + ":服务端当时接受了,刷新后会话已失效 —— 属于事后吊销(常见于 ST 在别的设备/IP 签发)");
    }
  }

  async function switchTo(name) {
    const ok = await applySwitch(name);
    if (!ok) return false;
    const verdict = await verifySession(getAccounts()[name] || {});
    if (verdict === false) {
      store.set("cas_last_switch", { name: name, verdict: "rejected", at: Date.now() });
      // 不 reload:刷新只会把用户弹到登录页并把原因冲掉
      toast("已写入 ST,但服务端拒绝了这个会话(ST 过期/被吊销/cookie 已不再使用);未刷新页面,请重新捕获后再试");
      return false;
    }
    store.set("cas_last_switch", { name: name, verdict: "accepted", at: Date.now() });
    setActive(name);
    location.reload(); // 换 cookie 后必须刷新,页面才会以新身份重建
    return true;
  }

  function removeAccount(name) {
    const all = getAccounts();
    delete all[name];
    putAccounts(all);
    if (getActive() === name) setActive(null);
  }

  function renameAccount(oldName) {
    const all = getAccounts();
    if (!all[oldName]) { toast("没有这个账号:" + oldName); return false; }
    const input = prompt("重命名账号(仅修改列表显示名称):", oldName);
    if (input === null) return false;
    const next = input.trim();
    if (!next) { toast("名称不能为空"); return false; }
    if (next === oldName) return false;
    if (all[next]) { toast("已有同名账号:" + next); return false; }
    all[next] = all[oldName];
    delete all[oldName];
    putAccounts(all);
    if (getActive() === oldName) setActive(next);
    toast("已重命名为:" + next);
    refreshPanel();
    return true;
  }

  // 按钮短暂反馈,避免用户不确定是否点到了
  function flashDone(btn, text) {
    if (!btn) return;
    const old = btn.textContent;
    btn.textContent = text || "已复制";
    btn.classList.add("is-done");
    setTimeout(() => { btn.textContent = old; btn.classList.remove("is-done"); }, 1200);
  }

  async function copyToken(name) {
    const acct = getAccounts()[name];
    if (!acct) { toast("没有这个账号:" + name); return false; }
    const lines = [];
    if (acct.accessToken) lines.push("access_token: " + acct.accessToken);
    if (acct.refreshToken) lines.push("refresh_token: " + acct.refreshToken);
    if (!lines.length) { toast("该账号没有可复制的 token"); return false; }
    const text = lines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast("已复制 " + name + " 的 token(含明文凭证,注意保管)");
      return true;
    } catch (e) {
      prompt("剪贴板不可用,请手动复制:", text);
      return false;
    }
  }

  // ---- 备份 ----
  const BACKUP_VERSION = 2;
  function buildBackupPayload(all) {
    const accounts = all || getAccounts();
    return JSON.stringify({
      app: "chatgpt-account-switcher",
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      count: Object.keys(accounts).length,
      accounts,
    }, null, 2);
  }
  // 文件名带本地时间,多次导出不会互相覆盖
  function backupFileName(d) {
    const t = d || new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    return "chatgpt-accounts-" + t.getFullYear() + p2(t.getMonth() + 1) + p2(t.getDate()) +
      "-" + p2(t.getHours()) + p2(t.getMinutes()) + ".json";
  }
  function downloadText(name, text) {
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.documentElement.appendChild(a);
    a.click();
    a.remove();
    // 给浏览器「另存为」留足时间,避免 blob URL 提前失效导致下载失败
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function exportBackupToFile() {
    const all = getAccounts();
    if (!Object.keys(all).length) { toast("还没有账号可备份"); return null; }
    const payload = buildBackupPayload(all);
    const name = backupFileName();
    downloadText(name, payload);
    toast("已导出备份文件(" + Object.keys(all).length + " 个账号,含明文 ST,注意保管)");
    return { name, payload };
  }
  async function exportBackup() {
    const all = getAccounts();
    if (!Object.keys(all).length) { toast("还没有账号可备份"); return; }
    const payload = buildBackupPayload(all);
    try {
      await navigator.clipboard.writeText(payload);
      toast("备份 JSON 已复制到剪贴板(含明文 ST,注意保管)");
    } catch (e) {
      prompt("剪贴板不可用,请手动复制备份 JSON(含明文 ST):", payload);
    }
  }
  // ---------- Plus 订阅支付链(合并自 1837620622/chatgpt-specimen-toolbox) ----------
  // 三步长链:1) POST /backend-api/payments/checkout → cs_id + publishable_key
  //          2) POST api.stripe.com/v1/payment_pages/{cs}/init → stripe_hosted_url(带权威 #fid)
  //          3) host 重写 checkout.stripe.com → pay.openai.com → 最终长链
  // 请求体只带 4 个字段,success_url/entry_point/promo_campaign/locale 一律不塞(上游黑名单)。
  // 一次只生成一条:后生成的 checkout 会使先前链接失效。
  const CHECKOUT_URL = "https://chatgpt.com/backend-api/payments/checkout";
  const proxySetting = () => store.get("cas_sub_proxy", "browser");

  // GM 的逐请求代理仅 Firefox + Tampermonkey 5.5.6233 起支持。其他环境不能静默忽略 proxy。
  function subscriptionProxy(value = proxySetting()) {
    if (typeof GM_xmlhttpRequest !== "function") throw new Error("请启用 Tampermonkey 网络请求权限");
    if (value === "browser") return null;
    const m = /^(https?|socks5):\/\/([a-zA-Z0-9.-]+):(\d{1,5})$/.exec(value);
    if (!m || +m[3] < 1 || +m[3] > 65535) throw new Error("代理格式应为 http://主机:端口、https://主机:端口 或 socks5://主机:端口");
    const tm = typeof GM_info !== "undefined" && GM_info.scriptHandler === "Tampermonkey";
    const [major, minor, build] = (tm && GM_info.version || "").split(".").map(Number);
    if (!/Firefox\//.test(navigator.userAgent) || !(major > 5 || major === 5 && (minor > 5 || minor === 5 && build >= 6233))) {
      throw new Error("指定代理需 Firefox + Tampermonkey 5.5.6233 以上。请先配置浏览器代理，再点「代理」输入 browser。");
    }
    const proxy = { type: m[1], host: m[2], port: Number(m[3]) };
    if (proxy.type === "socks5") { proxy.type = "socks"; proxy.proxyDNS = true; }
    return proxy;
  }

  function configureProxy() {
    const input = prompt("订阅代理地址（HTTP、HTTPS 或 SOCKS5）\n已配置浏览器代理可输入 browser。此模式无法检测代理，未配置可能直连。", proxySetting());
    if (input === null) return;
    const value = input.trim();
    try { subscriptionProxy(value); } catch (e) { toast(e.message); return; }
    store.set("cas_sub_proxy", value);
    const button = document.getElementById("cas-sub-proxy");
    if (button) button.textContent = proxyLabel();
    toast("订阅" + proxyLabel());
  }

  function proxyLabel() {
    const value = proxySetting();
    return "代理: " + (value === "browser" ? "跟随浏览器" : value);
  }

  function subscriptionRequest(proxy, label, timeout, options) {
    // redirect:error 会启用 GM fetch 模式，Chrome 不执行原生 timeout。
    let request, timer;
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(label + " 请求超时(" + timeout + "ms)，请检查代理"));
        request?.abort();
      }, timeout);
      request = GM_xmlhttpRequest({
        ...options, ...(proxy && { proxy }), redirect: "error",
        onload: (res) => resolve({ status: res.status, text: res.responseText }),
        onerror: () => reject(new Error(label + " 请求失败，请检查订阅代理和网络")),
        onabort: () => reject(new Error(label + " 请求已取消")),
      });
    }).finally(() => clearTimeout(timer));
  }
  const CANCEL_URL = "https://chatgpt.com/#pricing";
  // OpenAI 嵌在 checkout JS 里的公开 live publishable key,仅响应没带 pk 时兜底
  const DEFAULT_STRIPE_PK = "pk_live_51HOrSwC6h1nxGoI3lTAgRjYVrz4dU3fVOabyCcKR3pbEJguCVAlqCxdxCUvoRh1XWwRacViovU3kLKvpkjh7IqkW00iXQsjo3n";
  const STRIPE_API_VERSION = "2025-03-31.basil; checkout_server_update_beta=v1; checkout_manual_approval_preview=v1";
  const STRIPE_INIT_BASE = "https://api.stripe.com/v1/payment_pages/";
  // 菲律宾置顶;其余为常用兜底。country 只影响支付页币种/默认支付方式,不决定试用资格(看出口 IP)
  const SUB_PRESETS = [
    { label: "🇵🇭 菲律宾 · PHP", country: "PH", currency: "PHP", ph: true },
    { label: "德国 · EUR", country: "DE", currency: "EUR" },
    { label: "法国 · EUR", country: "FR", currency: "EUR" },
    { label: "英国 · GBP", country: "GB", currency: "GBP" },
    { label: "日本 · JPY", country: "JP", currency: "JPY" },
    { label: "美国 · USD", country: "US", currency: "USD" },
  ];

  // merchant_path 推断:openai_ie → 爱尔兰主体(欧亚多数国家);其他 → 美国 LLC
  function inferMerchantPath(country) {
    const c = String(country || "").toUpperCase();
    const ie = ["DE", "FR", "IT", "ES", "NL", "BE", "AT", "PT", "IE", "LU", "FI", "GR", "CY",
      "EE", "LV", "LT", "MT", "SK", "SI", "GB", "PH", "JP", "SG", "MY", "TH", "ID", "VN"];
    return ie.includes(c) ? "openai_ie" : "openai_llc";
  }

  function fragmentFromClientSecret(clientSecret, sessionId) {
    if (!clientSecret || !sessionId) return "";
    const marker = sessionId + "_secret_";
    const idx = clientSecret.indexOf(marker);
    if (idx < 0) return "";
    const frag = clientSecret.slice(idx + marker.length);
    return frag ? "#" + frag : "";
  }

  function extractSessionIdFromAnyUrl(data) {
    if (!data) return "";
    const cands = [data.checkout_url, data.url, data.openai_checkout_url];
    for (const u of cands) {
      if (typeof u !== "string" || !u) continue;
      const m = u.match(/(cs_(?:live|test)_[A-Za-z0-9]+)/);
      if (m) return m[1];
    }
    return "";
  }

  function extractEntityFromAnyUrl(data) {
    if (!data) return "";
    const cands = [data.checkout_url, data.url, data.openai_checkout_url];
    for (const u of cands) {
      if (typeof u !== "string" || !u) continue;
      const m = u.match(/\/checkout\/([^/]+)\/cs_(?:live|test)_/);
      if (m) return m[1];
    }
    return "";
  }

  // hosted 响应 → 外部 Stripe 长链(pay.openai.com,干净环境可开)+ 内部 wrapper(chatgpt.com,需当前登录态)
  function buildBothCheckoutUrls(data, country) {
    if (!data) return { external: "", internal: "" };
    const sid = (data.checkout_session_id || "").trim() || extractSessionIdFromAnyUrl(data);
    let external = (typeof data.url === "string" && data.url) ? data.url : "";
    if (!external && sid) {
      const frag = fragmentFromClientSecret(data.client_secret, sid);
      if (frag) external = "https://pay.openai.com/c/pay/" + sid + frag;
    }
    const entity = (data.processor_entity || "").trim() || extractEntityFromAnyUrl(data) || inferMerchantPath(country);
    const internal = sid
      ? (entity ? "https://chatgpt.com/checkout/" + entity + "/" + sid : "https://chatgpt.com/checkout/" + sid)
      : "";
    return { external, internal };
  }

  function buildStripeInitBody(pk) {
    const jsId = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID()
      : (Date.now().toString(16) + Math.random().toString(16).slice(2));
    const p = new URLSearchParams();
    const fullLocale = navigator.language || "en-US";
    const langCode = fullLocale.split("-")[0]; // elements 只要 2 位语言码:zh-CN → zh
    p.set("browser_locale", fullLocale);
    p.set("elements_session_client[client_betas][0]", "custom_checkout_server_updates_1");
    p.set("elements_session_client[client_betas][1]", "custom_checkout_manual_approval_1");
    p.set("elements_session_client[elements_init_source]", "custom_checkout");
    p.set("elements_session_client[referrer_host]", "chatgpt.com");
    p.set("elements_session_client[stripe_js_id]", jsId);
    p.set("elements_session_client[locale]", langCode);
    p.set("elements_session_client[is_aggregation_expected]", "false");
    p.set("elements_options_client[saved_payment_method][enable_save]", "auto");
    p.set("elements_options_client[saved_payment_method][enable_redisplay]", "auto");
    p.set("key", pk);
    p.set("_stripe_version", STRIPE_API_VERSION);
    return p.toString();
  }

  // URL 白名单:仅允许 payment_pages init,防页面 XSS 借通道打任意域。
  // 用 URL 解析而非字符串前缀:校验 https + 精确主机名 + 规范化后的精确 pathname。
  // new URL 会折叠 ../,路径穿越后 pathname 变形,正则不匹配即拒。
  function assertStripeInitUrl(url) {
    let u;
    try { u = new URL(url); } catch (e) { throw new Error("拒绝:非法 Stripe init URL"); }
    if (u.protocol !== "https:" || u.hostname !== "api.stripe.com" || u.search || u.hash) {
      throw new Error("拒绝:非法 Stripe init URL");
    }
    if (!/^\/v1\/payment_pages\/(cs_(?:live|test)_[A-Za-z0-9]+)\/init$/.test(u.pathname)) {
      throw new Error("拒绝:非法 Stripe init URL");
    }
  }
  async function stripeFetch(url, headers, body, proxy = subscriptionProxy()) {
    assertStripeInitUrl(url);
    return subscriptionRequest(proxy, "Stripe init", 15000, {
      method: "POST", url, headers, data: body, anonymous: true,
    });
  }

  async function stripeInit(csId, pk, proxy) {
    const url = STRIPE_INIT_BASE + encodeURIComponent(csId) + "/init";
    const headers = {
      "Authorization": "Bearer " + pk,
      "Content-Type": "application/x-www-form-urlencoded",
    };
    const res = await stripeFetch(url, headers, buildStripeInitBody(pk), proxy);
    let data = {};
    try { data = JSON.parse(res.text); } catch (e) { /* 非 JSON 则走失败分支 */ }
    if (res.status !== 200) throw new Error("Stripe init 失败 HTTP " + res.status);
    return data;
  }

  // checkout 响应 → 长链;Stripe init 失败不致命,回退旧版直链(至少不比 checkout 原生差)
  async function buildLongLinkUrls(data, country, proxy = subscriptionProxy()) {
    const base = buildBothCheckoutUrls(data, country);
    const sid = (data && (data.checkout_session_id || "").trim()) || extractSessionIdFromAnyUrl(data);
    if (!sid) return base;
    const pk = (data && (data.publishable_key || "").trim()) || DEFAULT_STRIPE_PK;
    try {
      const sd = await stripeInit(sid, pk, proxy);
      let hosted = sd.stripe_hosted_url || sd.hosted_url || sd.url || "";
      if (!hosted) {
        const frag = fragmentFromClientSecret(data.client_secret, sid);
        if (frag) hosted = "https://checkout.stripe.com/c/pay/" + sid + frag;
      }
      if (!hosted) return base;
      const external = hosted.indexOf("checkout.stripe.com") >= 0
        ? hosted.replace("checkout.stripe.com", "pay.openai.com") : hosted;
      return { external: external || base.external, internal: base.internal };
    } catch (e) {
      return base;
    }
  }

  function buildAcceptLanguage() {
    const ls = (navigator.languages && navigator.languages.length)
      ? navigator.languages : [navigator.language || "en-US"];
    return ls.map((l, i) => (i === 0 ? l : l + ";q=" + (1 - i * 0.1).toFixed(1))).join(",");
  }
  async function postCheckout(body, accessToken, timeoutMs = 30000, { deviceId, proxy = subscriptionProxy(), anonymous = false } = {}) {
    const headers = {
      "Authorization": "Bearer " + accessToken,
      "Content-Type": "application/json",
      "Accept-Language": buildAcceptLanguage(),
    };
    if (deviceId) {
      headers["oai-device-id"] = deviceId;
      headers["oai-language"] = navigator.language || "en-US";
    }
    const { status, text } = await subscriptionRequest(proxy, "checkout", timeoutMs, {
      method: "POST", url: CHECKOUT_URL, headers, data: JSON.stringify(body), anonymous,
    });
    if (status < 200 || status >= 300) throw new Error("HTTP " + status + " " + text.slice(0, 400));
    try { return JSON.parse(text); } catch (e) { throw new Error("checkout 未返回 JSON，请检查代理或登录状态"); }
  }

  function extractSubToken(text) {
    if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(text)) return text;
    let obj;
    try { obj = JSON.parse(text); } catch (e) {
      try { obj = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); }
      catch (e2) { return ""; }
    }
    const token = pickStr(obj, ["accessToken", "access_token"]).trim();
    return token.length > 20 && !/\s/.test(token) ? token : "";
  }

  function subTokenHint(token) {
    const label = "已保存订阅 Token";
    try {
      const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      if (payload.exp) return label + " · 到期 " + new Date(payload.exp * 1000).toLocaleDateString("zh-CN");
    } catch (e) { /* 非 JWT 无到期提示 */ }
    return label;
  }

  async function generatePlusLink(country, currency, preferName, pastedToken = "", proxy = subscriptionProxy()) {
    // 粘贴模式只用 Bearer，不读取当前会话，也不携带浏览器账号的 cookie。
    const acct = !pastedToken && preferName && getAccounts()[preferName];
    let token = pastedToken || acct?.accessToken, deviceId;
    let anonymous = true;
    if (!token || (!pastedToken && preferName === getActive())) {
      const { status, text } = await subscriptionRequest(proxy, "读取会话", 5000, {
        method: "GET", url: "https://chatgpt.com/api/auth/session", nocache: true,
      });
      let sess;
      if (status === 200) {
        try { sess = JSON.parse(text); } catch (e) { /* 已存账号仍可用 */ }
      }
      const current = parseSession(sess);
      const matches = !preferName || (acct && current && sessionMatchesAcct(current, acct));
      if (!token) {
        if (!matches) {
          throw new Error("所选账号缺少 accessToken，请先切换到该账号并保存，或粘贴其 Session JSON");
        }
        token = sess && sess.user && sess.accessToken;
      }
      if (!token) throw new Error("请登录或粘贴含 accessToken 的 Session JSON");
      if (matches) {
        anonymous = false;
        deviceId = sess?.statsigContext?.deviceId;
      }
    }
    const data = await postCheckout({
      plan_name: "chatgptplusplan",
      checkout_ui_mode: "hosted",
      billing_details: { country, currency },
      cancel_url: CANCEL_URL,
    }, token, 30000, { deviceId, proxy, anonymous });
    const urls = await buildLongLinkUrls(data, country, proxy);
    if (!urls.external && !urls.internal) {
      throw new Error("响应里没有有效的链接。响应字段:" + Object.keys(data || {}).join(","));
    }
    return urls; // { external, internal }
  }

  // ---------- UI:面板 ----------
  function escClose(e) {
    if (e.key === "Escape") closePanel();
  }

  function closePanel() {
    document.removeEventListener("keydown", escClose);
    const p = document.getElementById("cas-panel");
    if (p) p.remove();
  }

  function filterNames(names, q, accounts) {
    const t = String(q || "").trim().toLowerCase();
    if (!t) return names;
    return names.filter((n) => {
      if (String(n).toLowerCase().indexOf(t) >= 0) return true;
      const a = accounts && accounts[n];
      if (!a) return false;
      return [a.email, a.name, a.platform, a.planType].some((v) =>
        typeof v === "string" && v.toLowerCase().indexOf(t) >= 0);
    });
  }

  function buildRow(name, acct, isActive) {
    const row = el("div", "cas-row" + (isActive ? " is-active" : ""));
    row.appendChild(el("span", "cas-dot" + (isActive ? " is-on" : "")));

    const nameEl = el("div", "cas-row-main", name);
    nameEl.title = name +
      (acct && acct.email ? " · " + acct.email : "") +
      (acct && acct.planType ? " · " + acct.planType : "") +
      (acct && acct.platform ? " · " + acct.platform : "") +
      (acct && acct.addedAt ? " · 保存于 " + acct.addedAt.slice(0, 10) : "");
    row.appendChild(nameEl);

    if (acct && !acct.st) {
      const badge = el("span", "cas-badge", "缺ST"); // 仅有 API/OAuth 凭证、还没捕获网页 ST 的账号
      badge.title = "仅有 API/OAuth 凭证,网页切换需要 ST;登录该账号后点「保存当前账号」自动补齐";
      row.appendChild(badge);
    }
    if (acct && acct.planType && acct.planType !== "free") {
      const plan = el("span", "cas-badge cas-badge-plan", acct.planType.toUpperCase());
      plan.title = "账号套餐(来自 /api/auth/session account.planType)";
      row.appendChild(plan);
    }

    const actions = el("div", "cas-row-actions");
    // 主操作按钮:有 ST → 切换;仅 API/OAuth 凭证 → 复制 Token(网页切换本就不可用)
    if (acct && acct.st) {
      const btnSwitch = el("button", "cas-btn", "切换");
      btnSwitch.dataset.act = "switch";
      btnSwitch.dataset.name = name;
      if (isActive) { btnSwitch.disabled = true; btnSwitch.title = "当前已是此账号"; }
      btnSwitch.onclick = () => switchTo(name);
      actions.appendChild(btnSwitch);
    } else {
      const btnCopy = el("button", "cas-btn", "复制Token");
      btnCopy.dataset.act = "copy";
      btnCopy.dataset.name = name;
      btnCopy.title = "复制 access_token / refresh_token,可直接用于 API/Codex 侧";
      btnCopy.onclick = async () => { if (await copyToken(name)) flashDone(btnCopy); };
      actions.appendChild(btnCopy);
    }
    // 行内订阅只使用该账号的凭证。
    const btnSub = el("button", "cas-btn", "订阅");
    btnSub.dataset.act = "sub";
    btnSub.dataset.name = name;
    btnSub.title = "用该账号生成 Plus 订阅支付链(默认菲律宾 PHP,直达 pay.openai.com 长链)";
    btnSub.onclick = () => panel({ sub: true, subAccount: name });
    actions.appendChild(btnSub);
    const btnRename = el("button", "cas-btn", "重命名");
    btnRename.dataset.act = "rename";
    btnRename.dataset.name = name;
    btnRename.onclick = () => renameAccount(name);
    actions.appendChild(btnRename);
    const btnDel = el("button", "cas-btn cas-btn-del", "删除");
    btnDel.dataset.act = "del";
    btnDel.dataset.name = name;
    // 两步确认:误触不丢 ST;3 秒未确认自动还原
    btnDel.onclick = () => {
      if (btnDel.dataset.armed) {
        removeAccount(name);
        toast("已删除:" + name);
        refreshPanel();
      } else {
        btnDel.dataset.armed = "1";
        btnDel.classList.add("is-armed");
        btnDel.textContent = "确认删除";
        setTimeout(() => {
          if (!btnDel.isConnected) return;
          delete btnDel.dataset.armed;
          btnDel.classList.remove("is-armed");
          btnDel.textContent = "删除";
        }, 3000);
      }
    };
    actions.appendChild(btnDel);
    row.appendChild(actions);
    return row;
  }

  function panel(opts) {
    const initialQ = (opts && typeof opts.q === "string") ? opts.q : "";
    closePanel();
    const wrap = el("div");
    wrap.id = "cas-panel";
    wrap.innerHTML =
      '<div id="cas-backdrop"></div>' +
      '<div id="cas-card">' +
        '<div id="cas-head">' +
          '<div><div id="cas-title">账号切换</div><div id="cas-current"></div></div>' +
          '<button id="cas-close" title="关闭 (Esc)">×</button>' +
        "</div>" +
        '<div id="cas-tools"><input id="cas-search" type="search" placeholder="搜索账号 / 邮箱 / 套餐…" autocomplete="off"></div>' +
        '<div id="cas-list"></div>' +
        '<div id="cas-import-view">' +
          '<textarea id="cas-import-text" placeholder="粘贴会话 JSON 或裸 sessionToken(也可直接把文件拖进面板)&#10;账号对象含 sessionToken / refresh_token / access_token 任一字段即可&#10;兼容本脚本「备份」及 sub2api / CLIProxyAPI 等导出,可含多个账号"></textarea>' +
          '<div id="cas-import-actions">' +
            '<button id="cas-import-file-btn" class="cas-btn">选择文件…</button>' +
            '<button id="cas-import-ok" class="cas-btn cas-btn-primary">确认导入</button>' +
            '<button id="cas-import-cancel" class="cas-btn">取消</button>' +
          "</div>" +
          '<input id="cas-import-file" type="file" accept=".json,.txt,application/json,text/plain" multiple>' +
        "</div>" +
        '<div id="cas-sub-view">' +
          '<div class="cas-sub-title">Plus 订阅支付链<button id="cas-sub-proxy" class="cas-btn"></button></div>' +
          '<div id="cas-sub-source"><label id="cas-sub-tip" for="cas-sub-token"></label>' +
            '<button id="cas-sub-clear" class="cas-btn cas-btn-del">清除 Token</button></div>' +
          '<textarea id="cas-sub-token" autocomplete="off" spellcheck="false" placeholder="可粘贴 Session JSON 或裸 accessToken，生成时仅保存 Token"></textarea>' +
          '<div class="cas-presets" id="cas-sub-presets"></div>' +
          '<div class="cas-sub-custom">' +
            '<input id="cas-sub-country" maxlength="2" placeholder="国家 PH" title="ISO 3166-1 两位国家码">' +
            '<input id="cas-sub-currency" maxlength="3" placeholder="币种 PHP" title="ISO 4217 三位币种码">' +
            '<button id="cas-sub-custom-ok" class="cas-btn">生成</button>' +
          "</div>" +
          '<div id="cas-sub-status" role="status">生成新链接会使该账号的旧链接失效。</div>' +
          '<div id="cas-sub-result"><div id="cas-sub-link"></div>' +
          '<div id="cas-sub-actions">' +
            '<button id="cas-sub-copy" class="cas-btn">复制链接</button>' +
            '<button id="cas-sub-open" class="cas-btn">新标签打开</button>' +
            '<button id="cas-sub-goto" class="cas-btn cas-btn-primary">直接跳转支付</button>' +
          "</div></div>" +
        "</div>" +
        '<div id="cas-foot">' +
          '<button id="cas-capture" class="cas-btn">保存当前账号</button>' +
          '<button id="cas-import" class="cas-btn">导入</button>' +
          '<button id="cas-export" class="cas-btn">导出文件</button>' +
          '<button id="cas-export-copy" class="cas-btn">复制备份</button>' +
          '<button id="cas-sub" class="cas-btn cas-btn-primary">订阅 Plus</button>' +
         "</div>" +
       "</div>";
    document.documentElement.appendChild(wrap);

    const all = getAccounts();
    const active = getActive();
    wrap.querySelector("#cas-current").textContent = active
      ? "当前:" + active
      : "未跟踪登录态(切换或捕获后显示)";
    const list = wrap.querySelector("#cas-list");
    const searchBox = wrap.querySelector("#cas-search");
    const names = Object.keys(all).sort((a, b) =>
      (a === active ? 0 : 1) - (b === active ? 0 : 1) || a.localeCompare(b, undefined, { sensitivity: "base" }));
    if (searchBox) { searchBox.style.display = names.length > 1 ? "" : "none"; searchBox.value = initialQ; }

    // 重新渲染列表(搜索过滤走这个口);innerHTML="" 清空,真实 DOM 与测试垫片行为一致
    function renderList(q) {
      list.innerHTML = "";
      const shown = filterNames(names, q, all);
      if (!names.length) {
        const e = el("div", "cas-empty");
        e.appendChild(el("b", "", "还没有账号"));
        list.appendChild(e);
        list.appendChild(el("div", "cas-empty", "点「保存当前账号」捕获当前登录,或「导入」粘贴 JSON / 会话令牌"));
        return shown;
      }
      if (!shown.length) {
        list.appendChild(el("div", "cas-empty", "没有匹配「" + String(q).trim() + "」的账号"));
        return shown;
      }
      for (const n of shown) list.appendChild(buildRow(n, all[n], n === active));
      return shown;
    }
    renderList(initialQ);
    if (opts && opts.scrollTop) list.scrollTop = opts.scrollTop;
    if (searchBox) searchBox.oninput = () => renderList(searchBox.value);

    wrap.querySelector("#cas-close").onclick = closePanel;
    wrap.querySelector("#cas-backdrop").onclick = closePanel;
    wrap.querySelector("#cas-capture").onclick = () => captureCurrent().then(refreshPanel);
    wrap.querySelector("#cas-export").onclick = exportBackupToFile;
    wrap.querySelector("#cas-export-copy").onclick = exportBackup;

    const importView = wrap.querySelector("#cas-import-view");
    const showImport = (show) => {
      importView.classList.toggle("is-open", show);
      if (show) wrap.querySelector("#cas-import-text").focus();
    };
    wrap.querySelector("#cas-import").onclick = () => showImport(!importView.classList.contains("is-open"));
    wrap.querySelector("#cas-import-cancel").onclick = () => showImport(false);
    const fileInput = wrap.querySelector("#cas-import-file");
    wrap.querySelector("#cas-import-file-btn").onclick = () => fileInput.click();

    // 文件导入:按钮选择与拖放共用,任一文件成功就收起导入区
    const importFiles = (files) => Promise.all(files.map((f) =>
      f.text()
        .then((txt) => { const r = importJson(txt); return r !== null && r !== undefined; })
        .catch(() => { toast("读取文件失败:" + f.name); return false; }),
    )).then((rs) => { if (rs.some(Boolean)) showImport(false); });

    fileInput.onchange = () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = ""; // 清空以便下次可重复选择同一文件
      if (files.length) importFiles(files);
    };

    const submitImport = () => {
      const r = importJson(wrap.querySelector("#cas-import-text").value);
      if (r !== null && r !== undefined) {
        wrap.querySelector("#cas-import-text").value = "";
        showImport(false);
        refreshPanel();
      }
    };
    wrap.querySelector("#cas-import-ok").onclick = submitImport;
    wrap.querySelector("#cas-import-text").onkeydown = (e) => {
      if (e && e.key === "Enter" && (e.metaKey || e.ctrlKey)) submitImport();
    };

    // 拖放:文件直接丢到面板上即可导入
    const card = wrap.querySelector("#cas-card");
    if (card) {
      card.ondragover = (e) => { if (e && e.preventDefault) e.preventDefault(); card.classList.add("is-drop"); };
      card.ondragleave = () => card.classList.remove("is-drop");
      card.ondrop = (e) => {
        if (e && e.preventDefault) e.preventDefault();
        card.classList.remove("is-drop");
        const files = Array.from((e && e.dataTransfer && e.dataTransfer.files) || []);
        if (files.length) importFiles(files);
      };
    }
    if (opts && opts.import) showImport(true);

    // ---- 订阅视图:预设区按钮 + 自定义 country/currency + 结果三连(复制/新标签/直跳) ----
    const subView = wrap.querySelector("#cas-sub-view");
    const subTip = wrap.querySelector("#cas-sub-tip");
    const subPresets = wrap.querySelector("#cas-sub-presets");
    const subStatus = wrap.querySelector("#cas-sub-status");
    const subResult = wrap.querySelector("#cas-sub-result");
    const subLink = wrap.querySelector("#cas-sub-link");
    const rowAccount = (opts && opts.subAccount) || "";
    const subAccount = rowAccount || active || "";
    const tokenInput = wrap.querySelector("#cas-sub-token");
    const clearToken = wrap.querySelector("#cas-sub-clear");
    const proxyButton = wrap.querySelector("#cas-sub-proxy");
    proxyButton.textContent = proxyLabel();
    proxyButton.onclick = configureProxy;
    let savedToken = rowAccount ? "" : store.get("cas_sub_token", "");
    tokenInput.hidden = !!rowAccount;
    function refreshSource() {
      clearToken.hidden = !savedToken;
      subTip.textContent = savedToken ? subTokenHint(savedToken) : "订阅账号: " + (subAccount || "当前登录账号");
    }
    refreshSource();
    tokenInput.oninput = () => {
      subResult.classList.remove("is-open");
      subStatus.textContent = "";
      if (tokenInput.value.trim()) subTip.textContent = "将使用新粘贴的 Token";
      else refreshSource();
    };
    clearToken.onclick = () => {
      savedToken = tokenInput.value = "";
      store.set("cas_sub_token", "");
      refreshSource();
      subResult.classList.remove("is-open");
      subStatus.textContent = "已清除订阅 Token";
    };
    const setBusy = (busy) => {
      tokenInput.disabled = clearToken.disabled = proxyButton.disabled = busy;
      subPresets.querySelectorAll("button").forEach((b) => { b.disabled = busy; });
      wrap.querySelector("#cas-sub-custom-ok").disabled = busy;
    };
    const showResult = (url) => {
      subLink.textContent = url;
      subResult.classList.add("is-open");
      wrap.querySelector("#cas-sub-copy").onclick = () => {
        navigator.clipboard.writeText(url).then(
          () => toast("支付链已复制"),
          () => prompt("剪贴板不可用,请手动复制:", url),
        );
      };
      wrap.querySelector("#cas-sub-open").onclick = () => window.open(url, "_blank", "noopener");
      wrap.querySelector("#cas-sub-goto").onclick = () => { location.href = url; }; // 直接跳转到支付页面
    };
    // OpenAI 对 checkout 生成有风控:连点/短时多次生成、出口 IP 与 billing 国家对不上都可能 400 unusual activity。
    // 这里做两件事:15s 防连点冷却 + 把风控 400 翻译成可操作的中文建议,不直接甩原始英文。
    const SUB_COOLDOWN_MS = 15000;
    function subErrMsg(e) {
      const raw = ((e && e.message) || String(e));
      // OpenAI 返回的是 {"detail":"unusual_activity"} 或 {"detail":"unusual activity"}(下划线/空格均有)
      if (/unusual[_ ]activity/i.test(raw)) {
        return "OpenAI 风控拦截(HTTP 400 unusual_activity)。" +
          "①已有 PH 代理但还是拦:代理 IP 属已知 VPN/机房池,换住宅 IP 或等 10–30 分钟再试。" +
          "②连点会让旧链失效且累计计数,每次至少隔 15 秒。" +
          "③换别的区(US/JP/DE)试试看;急用直接去官网升级页手动订阅。" +
          "原始:" + raw.slice(0, 200);
      }
      // 把 HTTP 状态码拎出来单独说
      const httpM = raw.match(/HTTP (\d{3})/);
      const status = httpM ? " [HTTP " + httpM[1] + "]" : "";
      if (/401|unauthorized/i.test(raw)) {
        if (savedToken) return "订阅 Token 已失效" + status + "，请重新粘贴最新的 Session JSON。";
        return "accessToken 已失效" + status + ":服务端吊销了它(刷新/重新登录/NextAuth 滚动续期都会即时作废旧 token)。" +
          "请在目标账号登录状态下重新点「保存当前账号」,立刻用立刻生成。";
      }
      if (/403|forbidden/i.test(raw)) {
        return "账号权限不足或被风控" + status + ":换账号/IP 再试;若账号从未开启过 Plus 也可能触发。";
      }
      if (/404/i.test(raw)) {
        return "checkout 端点 404" + status + ":OpenAI 可能调整了支付 API 路径,请等脚本更新。原始:" + raw.slice(0, 200);
      }
      return "生成失败" + status + ":" + raw;
    }
    const runSub = async (country, currency) => {
      country = String(country || "").trim().toUpperCase();
      currency = String(currency || "").trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(country) || !/^[A-Z]{3}$/.test(currency)) {
        subStatus.textContent = "国家填 2 位字母(如 PH),币种填 3 位字母(如 PHP)";
        return;
      }
      const raw = rowAccount ? "" : tokenInput.value.trim();
      const token = raw ? extractSubToken(raw) : savedToken;
      if (raw && !token) {
        subStatus.textContent = "找不到有效的 accessToken，请检查 Session JSON 或裸 JWT。";
        tokenInput.focus();
        return;
      }
      let proxy;
      try { proxy = subscriptionProxy(); } catch (e) { subStatus.textContent = e.message; return; }
      const waitMs = SUB_COOLDOWN_MS - (Date.now() - store.get("cas_sub_last_at", 0));
      if (waitMs > 0) {
        subStatus.textContent = "点太快了,等 " + Math.ceil(waitMs / 1000) + " 秒再试(防 OpenAI 风控计数)";
        return;
      }
      if (raw) {
        savedToken = token;
        store.set("cas_sub_token", token);
        tokenInput.value = "";
        refreshSource();
      }
      store.set("cas_sub_last_at", Date.now());
      setBusy(true);
      subResult.classList.remove("is-open");
      subStatus.textContent = "生成中:" + country + "/" + currency + " → checkout → Stripe init 长链…";
      try {
        const urls = await generatePlusLink(country, currency, subAccount, token, proxy);
        const url = urls.external || urls.internal;
        subStatus.textContent = "已生成(" + country + "/" + currency + ")" +
          (urls.external ? ":pay.openai.com 长链,干净环境可开" : ":chatgpt.com 内部链,需当前登录态");
        showResult(url);
      } catch (e) {
        subStatus.textContent = subErrMsg(e);
      } finally {
        setBusy(false);
      }
    };
    for (const p of SUB_PRESETS) {
      const b = el("button", "cas-preset" + (p.ph ? " is-ph" : ""), p.label);
      b.title = p.country + "/" + p.currency;
      b.onclick = () => runSub(p.country, p.currency);
      subPresets.appendChild(b);
    }
    wrap.querySelector("#cas-sub-custom-ok").onclick = () =>
      runSub(wrap.querySelector("#cas-sub-country").value, wrap.querySelector("#cas-sub-currency").value);
    const showSub = (show) => subView.classList.toggle("is-open", show);
    wrap.querySelector("#cas-sub").onclick = () => {
      if (rowAccount) panel({ sub: true });
      else showSub(!subView.classList.contains("is-open"));
    };
    // 行内「订阅」点进来:直接展开;是菲律宾偏好则一步直达生成,免二次点击
    if (opts && opts.sub) {
      showSub(true);
      if (rowAccount && store.get("cas_sub_ph_auto", true)) runSub("PH", "PHP");
    }

    document.addEventListener("keydown", escClose);
    return wrap;
  }

  function refreshPanel() {
    const old = document.getElementById("cas-panel");
    if (old) {
      const search = old.querySelector("#cas-search");
      const list = old.querySelector("#cas-list");
      panel({
        q: search ? search.value : "",
        scrollTop: list && typeof list.scrollTop === "number" ? list.scrollTop : 0,
      });
    }
    launcher(); // 面板内的捕获/导入/删除都可能改变「当前」,悬浮球同步刷新
  }

  // ---------- UI:悬浮球 / 失效横幅 ----------
  function makeLauncherDraggable(btn, positionKey, toggle) {
    let drag = null;
    let dragged = false;
    const place = (left, top) => {
      btn.style.setProperty("--launcher-x", left + "px");
      btn.style.setProperty("--launcher-y", top + "px");
    };
    const saved = store.get(positionKey, null);
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
      place(saved.left, saved.top);
      btn.classList.add("is-positioned");
    }

    btn.onpointerdown = (e) => {
      if (drag || !e.isPrimary || e.button !== 0) return;
      const { left, top } = btn.getBoundingClientRect();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left, top };
      dragged = false;
      btn.setPointerCapture(e.pointerId);
    };
    btn.onpointermove = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!dragged) {
        if (Math.hypot(dx, dy) < 4) return;
        dragged = true;
        btn.classList.add("is-positioned", "is-dragging");
      }
      place(drag.left + dx, drag.top + dy);
    };
    const finish = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      if (!dragged) return;
      btn.classList.remove("is-dragging");
      // 保存 CSS 边界限制后的实际坐标;缩小窗口时 CSS 仍会限制位置。
      const { left, top } = btn.getBoundingClientRect();
      place(left, top);
      store.set(positionKey, { left, top });
    };
    btn.onpointerup = btn.onpointercancel = btn.onlostpointercapture = finish;
    btn.onclick = (e) => { if (!dragged || e.detail === 0) toggle(); };
  }

  function launcher() {
    let btn = document.getElementById("cas-launch");
    if (store.get("cas_hide_launcher", false)) {
      if (btn) btn.remove();
      return;
    }
    if (!btn) {
      btn = el("button");
      btn.id = "cas-launch";
      makeLauncherDraggable(btn, "cas_launcher_pos", () =>
        document.getElementById("cas-panel") ? closePanel() : panel());
      document.documentElement.appendChild(btn);
    }
    const label = getActive() || "";
    btn.textContent = label ? (label.trim().charAt(0).toUpperCase() || "⇄") : "⇄";
    btn.title = label ? "账号切换(当前:" + label + ")" : "账号切换";
  }

  function invalidBanner() {
    const old = document.getElementById("cas-alert");
    if (old) old.remove();
    if (!store.get("cas_invalid", false)) return;
    const ack = () => store.set("cas_invalid_ack", getActive()); // 点掉后同账号本轮不再刷屏
    const bar = el("div");
    bar.id = "cas-alert";
    bar.appendChild(el("span", "cas-alert-text", "已保存账号的会话已失效(ST 过期或被登出)"));
    const fix = el("button", "cas-btn cas-btn-primary cas-alert-btn", "去处理");
    fix.onclick = () => { ack(); bar.remove(); panel(); };
    const dismiss = el("button", "cas-alert-btn", "×");
    dismiss.title = "本次隐藏";
    dismiss.onclick = () => { ack(); bar.remove(); };
    bar.append(fix, dismiss);
    document.documentElement.appendChild(bar);
  }

  // ---------- 启动 ----------
  async function main() {
    injectStyle();
    const sess = await fetchSession();
    const p = parseSession(sess);
    const email = p ? p.email : "";
    reportLastSwitch(p);
    if (p) {
      // 自愈:当前登录态能对上已存账号才标记 active;手动换到未保存的账号时清空跟踪
      const all = getAccounts();
      let match = null;
      for (const n of Object.keys(all)) {
        if (n === p.email || sessionMatchesAcct(p, all[n])) { match = n; break; }
      }
      setActive(match);
      store.set("cas_invalid", false);
      store.set("cas_invalid_ack", null); // 登录态恢复,下次失效重新提醒
      // ST 滚动续期/导入旧快照自愈:浏览器 cookie 才是权威,直接覆盖存量,不打扰用户
      if (match) {
        const st = await readCurrentSt();
        if (st && all[match].st !== st) upsertAccount(match, { st });
      }
    } else if (getActive()) {
      store.set("cas_invalid", true); // 已存账号但 ST 失效
      // 同一失效账号只提醒一次,点掉横幅后本轮不再刷屏;状态变化后恢复提醒
      if (store.get("cas_invalid_ack") !== getActive()) {
        toast("⚠️ 当前会话已失效:ST 过期或被登出。请在目标账号登录状态下重新捕获");
      }
    } else {
      store.set("cas_invalid", false);
    }
    invalidBanner();
    launcher();
    if (typeof GM_registerMenuCommand === "function") {
      GM_registerMenuCommand("🔁 账号面板" + (email ? "(" + email + ")" : ""), () => panel());
      GM_registerMenuCommand("👤 保存当前登录账号", () => captureCurrent().then(refreshPanel));
      GM_registerMenuCommand("📥 导入账号(JSON / ST)", () => panel({ import: true }));
      GM_registerMenuCommand("💾 导出备份到文件(JSON)", exportBackupToFile);
      GM_registerMenuCommand("📤 导出备份(复制 JSON)", exportBackup);
      GM_registerMenuCommand("订阅 Plus（账号或粘贴 Token）", () => panel({ sub: true }));
      GM_registerMenuCommand("设置订阅代理", configureProxy);
      GM_registerMenuCommand("🫥 显示/隐藏悬浮球", () => {
        store.set("cas_hide_launcher", !store.get("cas_hide_launcher", false));
        launcher();
        toast(store.get("cas_hide_launcher", false) ? "悬浮球已隐藏(菜单可重新开启)" : "悬浮球已显示");
      });
      GM_registerMenuCommand("开/关行内订阅自动生成(PH/PHP)", () => {
        store.set("cas_sub_ph_auto", !store.get("cas_sub_ph_auto", true));
        toast(store.get("cas_sub_ph_auto", true) ? "行内「订阅」点开即自动生成 PH/PHP" : "行内「订阅」点开后手动选区");
      });
    }
  }
  main();

  // ---------- 测试钩子(仅 __CAS_TEST__ 时暴露) ----------
  if (window.__CAS_TEST__) {
    window.__CAS__ = {
      importJson, refreshPanel, applySwitch, switchTo, captureCurrent, removeAccount, renameAccount, exportBackup, copyToken, buildRow,
      refreshCurrentSt, readCurrentSt,
      generatePlusLink, buildBothCheckoutUrls, buildLongLinkUrls, inferMerchantPath,
      fragmentFromClientSecret, extractSessionIdFromAnyUrl, SUB_PRESETS,
      postCheckout, stripeFetch, buildStripeInitBody,
      parseSession, sessionMatchesAcct,
      buildBackupPayload, backupFileName, exportBackupToFile, filterNames, importAccountsJson, downloadText,
      accounts: getAccounts, active: getActive, session: fetchSession, panel,
    };
  }
})();
