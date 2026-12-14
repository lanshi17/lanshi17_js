// 全量行为测试:场景名与 SPEC S1–S12 一一对应。
// 运行: node --test tools/run-tests.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSandbox } from "./sandbox.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "..", "chatgpt-account-switcher.user.js");
const ST_COOKIE = [{ name: "__Secure-next-auth.session-token", value: "ST-JWT", domain: "chatgpt.com" }];
const validSession = {
  accessToken: "at-valid",
  account: { id: "UUID74ac", planType: "plus", structure: "personal", residencyRegion: "no_constraint" },
  user: { id: "user-Bmg", email: "u@x.com", name: "U Name" },
  statsigContext: { locale: "zh-CN", country: "JP", deviceId: "d1" },
  expires: "2027-01-26T08:57:44.300Z",
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 2000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (fn()) return; await sleep(5); }
  throw new Error("waitFor timeout");
}
const checkoutOk = () => ({
  checkout_session_id: "cs_live_x", publishable_key: "pk_x",
  url: "https://pay.openai.com/c/pay/cs_live_x#fid",
});

// ---------- S1 / S2:畸形 session 不崩溃 ----------
test("S1 captureCurrent: session 有 user 无 account → null + toast,不写账号", async () => {
  const sb = createSandbox(SCRIPT, {
    cookies: ST_COOKIE,
    gmValues: { cas_active: "keep" },
    sessionHandler: () => ({ user: { email: "a@b.com" } }),
  });
  const r = await sb.cas.captureCurrent();
  assert.equal(r, null);
  assert.ok(sb.toastTexts().some((t) => t.includes("会话字段缺失")));
  assert.equal(sb.gmGetValue("cas_active"), "keep");
  assert.deepEqual(Object.keys(sb.cas.accounts()), []);
});

test("S2 captureCurrent: session 缺 user 等同未登录 → null + toast,不写账号", async () => {
  const sb = createSandbox(SCRIPT, {
    cookies: ST_COOKIE,
    sessionHandler: () => ({ account: { id: "x" } }),
  });
  const r = await sb.cas.captureCurrent();
  assert.equal(r, null);
  await waitFor(() => sb.toastTexts().some((t) => t.includes("当前未登录")));
  assert.deepEqual(Object.keys(sb.cas.accounts()), []);
});
// ---------- S3:正常捕获回归 ----------
test("S3 captureCurrent: 完整新结构按 email/UUID/planType 落库", async () => {
  const sb = createSandbox(SCRIPT, { cookies: ST_COOKIE, sessionHandler: () => validSession });
  const key = await sb.cas.captureCurrent();
  assert.equal(key, "u@x.com");
  const rec = sb.cas.accounts()[key];
  assert.equal(rec.accountId, "UUID74ac");
  assert.equal(rec.planType, "plus");
  assert.equal(rec.st, "ST-JWT");
});

// ---------- S4:main 畸形 session 不崩溃 ----------
test("S4 main: 加载时畸形 session 不抛异常,active 保持空", async () => {
  assert.doesNotThrow(() => createSandbox(SCRIPT, {
    sessionHandler: () => ({ user: { email: "a@b.com" } }),
  }));
  const sb = createSandbox(SCRIPT, { sessionHandler: () => ({ user: { email: "a@b.com" } }) });
  await waitFor(() => sb.gmGetValue("cas_invalid") === false); // main 终态分支落地标记
  assert.ok(!sb.gmGetValue("cas_active")); // 不写入任何账号名
  assert.ok(sb.cas);
});

// ---------- S5:不发伪造 UA ----------
test("S5 stripeInit: headers 不含 User-Agent", async () => {
  const sb = createSandbox(SCRIPT, {
    sessionHandler: () => validSession,
    checkoutHandler: () => ({ data: checkoutOk() }),
  });
  sb.setXhrHandler(() => ({
    status: 200,
    responseText: JSON.stringify({ stripe_hosted_url: "https://checkout.stripe.com/c/pay/cs_live_x#fidok" }),
  }));
  const urls = await sb.cas.generatePlusLink("PH", "PHP");
  assert.ok(urls.external.includes("pay.openai.com"));
  assert.deepEqual(sb.xhrCalls.map((c) => c.url), [
    "https://chatgpt.com/api/auth/session", "https://chatgpt.com/backend-api/payments/checkout",
    "https://api.stripe.com/v1/payment_pages/cs_live_x/init",
  ]);
  assert.ok(sb.xhrCalls.every((c) => !("proxy" in c)));
  assert.equal(sb.xhrCalls[1].headers["oai-device-id"], "d1");
  assert.equal(sb.xhrCalls[1].headers.Authorization, "Bearer at-valid");
  assert.equal(sb.xhrCalls[2].headers.Authorization, "Bearer pk_x");
  const headerKeys = Object.keys(sb.xhrCalls[2].headers).map((k) => k.toLowerCase());
  assert.ok(!headerKeys.includes("user-agent"));
});

// ---------- S6:Stripe locale 跟随真实浏览器 ----------
test("S6 stripeInit: browser_locale/elements locale 跟随 navigator", async () => {
  const sb = createSandbox(SCRIPT, { sessionHandler: () => validSession, checkoutHandler: () => ({ data: checkoutOk() }) });
  sb.setNavigator("ja", ["ja"]);
  sb.setXhrHandler(() => ({ status: 200, responseText: JSON.stringify({ hosted_url: "https://checkout.stripe.com/c/pay/cs_live_x#fid" }) }));
  await sb.cas.generatePlusLink("JP", "JPY");
  let body = decodeURIComponent(sb.xhrCalls.at(-1).data);
  assert.ok(body.includes("browser_locale=ja"));
  assert.ok(body.includes("elements_session_client[locale]=ja"));

  sb.setNavigator("zh-CN", ["zh-CN"]);
  await sb.cas.generatePlusLink("PH", "PHP");
  body = decodeURIComponent(sb.xhrCalls.at(-1).data);
  assert.ok(body.includes("browser_locale=zh-CN"));
  assert.ok(body.includes("elements_session_client[locale]=zh"));
});

// ---------- S7:Accept-Language 跟随 navigator ----------
test("S7 postCheckout: Accept-Language 跟随 navigator.languages", async () => {
  const sb = createSandbox(SCRIPT, { checkoutHandler: () => ({ data: {} }) });
  sb.setNavigator("ja", ["ja", "en-US"]);
  await sb.cas.postCheckout({}, "tok");
  assert.equal(sb.xhrCalls.at(-1).headers["Accept-Language"], "ja,en-US;q=0.9");

  const sb2 = createSandbox(SCRIPT, { checkoutHandler: () => ({ data: {} }) });
  sb2.setNavigator("zh-CN", ["zh-CN"]);
  await sb2.cas.postCheckout({}, "tok");
  assert.equal(sb2.xhrCalls.at(-1).headers["Accept-Language"], "zh-CN");
});

// ---------- S8:checkout 超时 ----------
test("S8 postCheckout: 挂起请求按注入超时 reject", async () => {
  const sb = createSandbox(SCRIPT, { checkoutHandler: () => new Promise(() => {}) });
  const t0 = Date.now();
  await assert.rejects(() => sb.cas.postCheckout({}, "tok", 100), /超时/);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(sb.xhrCalls[0].aborted, true);
});

// ---------- S9:冷却跨面板持久 ----------
test("S9 runSub: 冷却在 store 持久,重开面板仍被拦", async () => {
  const sb = createSandbox(SCRIPT, {
    sessionHandler: () => validSession,
    checkoutHandler: () => ({ data: checkoutOk() }),
  });
  sb.setXhrHandler(() => ({ status: 200, responseText: JSON.stringify({ stripe_hosted_url: "https://checkout.stripe.com/c/pay/cs_live_x#fidok" }) }));
  sb.cas.panel({ sub: true });
  await sb.getElement("cas-sub-presets").children[0].onclick();
  sb.cas.panel({ sub: true });
  await sb.getElement("cas-sub-presets").children[0].onclick();
  const checkoutCount = sb.xhrCalls.filter((c) => c.url === "https://chatgpt.com/backend-api/payments/checkout").length;
  assert.equal(checkoutCount, 1);
  const statusText = sb.getElementText("cas-sub-status");
  assert.ok(statusText.includes("等") && statusText.includes("秒"));
});

test("订阅代理: Chrome 无配置时直接跟随浏览器生成链接", async () => {
  const sb = createSandbox(SCRIPT, { userAgent: "Chrome/136", sessionHandler: () => validSession,
    checkoutHandler: () => ({ data: checkoutOk() }) });
  sb.cas.panel({ sub: true });
  assert.match(sb.getElementText("cas-sub-proxy"), /跟随浏览器/);
  await sb.getElement("cas-sub-presets").children[0].onclick();
  assert.equal(sb.getElementText("cas-sub-link"), checkoutOk().url);
  assert.ok(sb.xhrCalls.every((c) => !("proxy" in c)));
});

test("订阅代理: 旧版油猴、Chromium 和非法端口均不能静默直连", async () => {
  const gmValues = { cas_sub_proxy: "http://localhost:7890" };
  for (const opts of [{ tmVersion: "5.5.6232", gmValues }, { userAgent: "Chrome/136", gmValues },
    { gmValues: { cas_sub_proxy: "http://localhost:65536" } }]) {
    const sb = createSandbox(SCRIPT, opts);
    sb.cas.panel({ sub: true });
    await sb.getElement("cas-sub-presets").children[0].onclick();
    assert.match(sb.getElementText("cas-sub-status"), /代理/);
    assert.equal(sb.gmGetValue("cas_sub_last_at"), undefined);
    assert.equal(sb.xhrCalls.length, 0);
    assert.deepEqual(sb.fetchCalls.map((r) => r.url), ["/api/auth/session"]); // 仅启动探测
  }
});

test("订阅代理: 明确选择 browser 可沿用浏览器规则，代理断开不重试或改用 fetch", async () => {
  const sb = createSandbox(SCRIPT, { userAgent: "Chrome/136", promptAnswer: "browser", gmValues: { cas_sub_proxy: "http://localhost:7890" },
    sessionHandler: () => validSession, checkoutHandler: () => { throw new Error("proxy down"); } });
  sb.cas.panel({ sub: true });
  sb.getElement("cas-sub-proxy").click();
  await sb.getElement("cas-sub-presets").children[0].onclick();
  assert.match(sb.getElementText("cas-sub-status"), /检查订阅代理/);
  assert.equal(sb.xhrCalls.length, 2);
  assert.ok(sb.xhrCalls.every((c) => !("proxy" in c)));
  assert.deepEqual(sb.fetchCalls.map((r) => r.url), ["/api/auth/session"]);
});

test("粘贴 Session: SOCKS5 经代理解析域名，不读取登录态、不导入 ST，清除后不复用", async () => {
  const sb = createSandbox(SCRIPT, { promptAnswer: "socks5://localhost:1080",
    checkoutHandler: () => ({ data: checkoutOk() }), xhrHandler: () => ({ status: 400, responseText: "{}" }) });
  const token = "abc." + btoa('{"exp":1893456000}').replace(/=/g, "") + ".xyz";
  sb.cas.panel();
  sb.getElement("cas-sub").click();
  assert.ok(sb.getElement("cas-sub-view").classList.contains("is-open"));
  sb.getElement("cas-sub-proxy").click();
  sb.getElement("cas-sub-token").value = JSON.stringify({ sessionToken: "not-for-storage", nested: { access_token: token } });
  await sb.getElement("cas-sub-presets").children[0].onclick();
  assert.equal(sb.xhrCalls.length, 2);
  for (const c of sb.xhrCalls) {
    assert.deepEqual({ ...c.proxy }, { type: "socks", host: "localhost", port: 1080, proxyDNS: true });
    assert.equal(c.anonymous, true);
  }
  assert.equal(sb.xhrCalls[0].headers.Authorization, "Bearer " + token);
  assert.equal(sb.getElementText("cas-sub-link"), checkoutOk().url);
  assert.deepEqual(Object.keys(sb.cas.accounts()), []);
  assert.equal(sb.gmGetValue("cas_sub_token"), token);
  sb.cas.panel({ sub: true });
  assert.match(sb.getElementText("cas-sub-tip"), /到期/);
  sb.getElement("cas-sub-clear").click();
  assert.equal(sb.gmGetValue("cas_sub_token"), "");
  assert.match(sb.getElementText("cas-sub-tip"), /当前登录账号/);
});

test("粘贴覆盖: 非法输入不回退已存 Token，裸 JWT 覆盖后提示重新粘贴 401", async () => {
  const sb = createSandbox(SCRIPT, { gmValues: { cas_sub_token: "old" },
    checkoutHandler: () => ({ status: 401, data: {} }) });
  sb.cas.panel({ sub: true });
  const input = sb.getElement("cas-sub-token"), generate = sb.getElement("cas-sub-presets").children[0];
  input.value = '{"sessionToken":"wrong"}';
  await generate.onclick();
  assert.match(sb.getElementText("cas-sub-status"), /找不到/);
  assert.equal(sb.xhrCalls.length, 0);
  input.value = "new.token.value";
  await generate.onclick();
  assert.equal(sb.xhrCalls[0].headers.Authorization, "Bearer new.token.value");
  assert.match(sb.getElementText("cas-sub-status"), /重新粘贴/);
});

test("行内订阅: 忽略粘贴缓存，缺凭证时不替其他登录账号生成", async () => {
  const sb = createSandbox(SCRIPT, { sessionHandler: () => validSession,
    gmValues: { cas_sub_token: "paste", cas_accounts: { A: { accessToken: "row" }, B: { email: "other@example.com" } } },
    checkoutHandler: () => ({ data: checkoutOk() }) });
  sb.cas.panel({ sub: true, subAccount: "A" });
  await waitFor(() => sb.getElementText("cas-sub-status").includes("已生成"));
  assert.equal(sb.xhrCalls[0].headers.Authorization, "Bearer row");
  assert.equal(sb.xhrCalls[0].anonymous, true);
  await assert.rejects(sb.cas.generatePlusLink("PH", "PHP", "B"), /所选账号缺少/);
  assert.equal(sb.xhrCalls.filter((c) => c.url.endsWith("/checkout")).length, 1);
});

test("行内订阅: 缺失的工作区 ID 不能匹配另一个账号", async () => {
  const sb = createSandbox(SCRIPT, { sessionHandler: () => ({ ...validSession, account: {} }),
    gmValues: { cas_accounts: { B: { email: "other@example.com", accountId: "" } } } });
  await assert.rejects(sb.cas.generatePlusLink("PH", "PHP", "B"), /所选账号缺少/);
  assert.ok(!sb.xhrCalls.some((c) => c.method === "POST"));
});

// ---------- S10:stripeFetch URL 必须经 URL 解析 ----------
test("S10 stripeFetch: 合法 init URL 放行,伪造 host/协议/路径穿越全部拒绝", async () => {
  const sb = createSandbox(SCRIPT);
  sb.setXhrHandler(() => ({ status: 200, responseText: "{}" }));
  const good = "https://api.stripe.com/v1/payment_pages/cs_live_x/init";
  await sb.cas.stripeFetch(good, {}, "");
  assert.equal(sb.xhrCalls.length, 1);
  const bads = [
    "https://evil.com/v1/payment_pages/cs_live_x/init",
    "https://api.stripe.com/v1/payment_pages/cs_x/../../evil/init",
    "http://api.stripe.com/v1/payment_pages/cs_live_x/init",
    "https://api.stripe.com/v2/payment_pages/cs_live_x/init",
    "https://api.stripe.com/v1/payment_pages//init",
  ];
  for (const u of bads) await assert.rejects(() => sb.cas.stripeFetch(u, {}, ""), /非法 Stripe/);
  assert.equal(sb.xhrCalls.length, 1);
});

// ---------- S11:Stripe init 失败回退直链 ----------
test("S11 buildLongLinkUrls: Stripe 400 时回退 checkout 直链,不抛错", async () => {
  const sb = createSandbox(SCRIPT, {
    sessionHandler: () => validSession,
    checkoutHandler: () => ({ data: checkoutOk() }),
  });
  sb.setXhrHandler(() => ({ status: 400, responseText: "{}" }));
  const urls = await sb.cas.generatePlusLink("PH", "PHP");
  assert.equal(urls.external, "https://pay.openai.com/c/pay/cs_live_x#fid");
});

// ---------- S12:未登录不产生半成品 ----------
test("S12 captureCurrent: 未登录 → toast,账号数不变", async () => {
  const sb = createSandbox(SCRIPT, { sessionHandler: () => null });
  const r = await sb.cas.captureCurrent();
  assert.equal(r, null);
  assert.ok(sb.toastTexts().some((t) => t.includes("当前未登录")));
  assert.deepEqual(Object.keys(sb.cas.accounts()), []);
});

// ---------- 属性测试:不引第三方,手写 fuzz ----------
test("P1 fuzz: 任意非 api.stripe.com 主机名必须拒绝", async () => {
  const sb = createSandbox(SCRIPT);
  for (let i = 0; i < 50; i++) {
    const host = Array.from({ length: 8 }, () =>
      "abcdefghijklmnopqrstuvwxyz0123456789-".charAt(Math.floor(Math.random() * 37))).join("");
    const u = `https://${host}.com/v1/payment_pages/cs_live_x/init`;
    await assert.rejects(() => sb.cas.stripeFetch(u, {}, ""), /非法 Stripe/);
  }
  assert.equal(sb.xhrCalls.length, 0);
});

test("P2 round-trip: 长链成功时 external=pay.openai.com,internal=chatgpt.com/checkout", async () => {
  const sb = createSandbox(SCRIPT, {
    sessionHandler: () => validSession,
    checkoutHandler: () => ({ data: checkoutOk() }),
  });
  sb.setXhrHandler(() => ({
    status: 200,
    responseText: JSON.stringify({ stripe_hosted_url: "https://checkout.stripe.com/c/pay/cs_live_x#fidok" }),
  }));
  for (let i = 0; i < 5; i++) {
    const urls = await sb.cas.generatePlusLink("PH", "PHP");
    assert.ok(urls.external.startsWith("https://pay.openai.com/"));
    assert.ok(urls.internal.startsWith("https://chatgpt.com/checkout/"));
  }
});

// ---------- V1-V3:切换健壮性(ACP 审计:静默删错 + 切完不校验) ----------
const targetAcct = { st: "NEW-ST-VALUE", email: "a@b.com", accountId: "WANT" };

test("V1 applySwitch: 删旧 cookie 失败 → 中止,不写入新 ST", async () => {
  const sb = createSandbox(SCRIPT, {
    cookies: ST_COOKIE,
    gmValues: { cas_accounts: { "a@b.com": targetAcct } },
  });
  await waitFor(() => sb.gmGetValue("cas_invalid") === false); // 等 main 跑完
  sb.setDeleteFail(() => true);
  const ok = await sb.cas.applySwitch("a@b.com");
  assert.equal(ok, false);
  assert.equal(sb.cookieNames().length, 1);
  assert.equal(sb.cookies()[0].value, "ST-JWT"); // 旧值原样,没被写新
  assert.ok(sb.toastTexts().some((t) => t.includes("删除")));
});

test("V2 switchTo: 服务端没认目标账号 → 不 reload,给出明确原因", async () => {
  let sess = null;
  const sb = createSandbox(SCRIPT, {
    cookies: ST_COOKIE,
    gmValues: { cas_accounts: { "a@b.com": targetAcct } },
    sessionHandler: () => sess,
  });
  await waitFor(() => sb.gmGetValue("cas_invalid") === false);
  sess = { account: { id: "OTHER" }, user: { id: "u", email: "other@x.com" } }; // 写入后服务端返回别的号
  const ok = await sb.cas.switchTo("a@b.com");
  assert.equal(ok, false);
  assert.equal(sb.reloadCount(), 0);
  assert.ok(sb.toastTexts().some((t) => t.includes("拒绝")));
});

test("V3 switchTo: 服务端认了 → 标记 active 并 reload", async () => {
  let sess = null;
  const sb = createSandbox(SCRIPT, {
    cookies: ST_COOKIE,
    gmValues: { cas_accounts: { "a@b.com": targetAcct } },
    sessionHandler: () => sess,
  });
  await waitFor(() => sb.gmGetValue("cas_invalid") === false);
  sess = { account: { id: "WANT" }, user: { id: "u", email: "a@b.com" } };
  const ok = await sb.cas.switchTo("a@b.com");
  assert.equal(ok, true);
  assert.equal(sb.reloadCount(), 1);
  assert.equal(sb.gmGetValue("cas_active"), "a@b.com");
});

// ---------- W1-W3:会话 cookie 名不写死(服务端改名 next-auth → authjs 时仍可用) ----------
test("W1 captureCurrent: 记录真实 cookie 名,不假设 next-auth", async () => {
  const sb = createSandbox(SCRIPT, {
    cookies: [{ name: "__Secure-authjs.session-token", value: "AUTHJS-ST", domain: "chatgpt.com" }],
    sessionHandler: () => validSession,
  });
  const key = await sb.cas.captureCurrent();
  assert.equal(key, "u@x.com");
  const rec = sb.cas.accounts()[key];
  assert.equal(rec.cookieSet.length, 1);
  assert.equal(rec.cookieSet[0].name, "__Secure-authjs.session-token");
  assert.equal(rec.st, "AUTHJS-ST");
});

test("W2 switchTo: 按捕获时的 cookie 名写回,不改名", async () => {
  let sess = null;
  const sb = createSandbox(SCRIPT, {
    cookies: [{ name: "__Secure-next-auth.session-token", value: "OLD", domain: "chatgpt.com" }],
    gmValues: { cas_accounts: { "a@b.com": {
      st: "AUTHJS-ST", email: "a@b.com", accountId: "WANT",
      cookieSet: [{ name: "__Secure-authjs.session-token", value: "AUTHJS-ST", domain: "chatgpt.com" }],
    } } },
    sessionHandler: () => sess,
  });
  await waitFor(() => sb.gmGetValue("cas_invalid") === false);
  sess = { account: { id: "WANT" }, user: { id: "u", email: "a@b.com" } };
  const ok = await sb.cas.switchTo("a@b.com");
  assert.equal(ok, true);
  assert.deepEqual(sb.cookieNames(), ["__Secure-authjs.session-token"]);
});

test("W3 applySwitch: 任意前缀的旧分块 cookie 都会被清掉", async () => {
  const sb = createSandbox(SCRIPT, {
    cookies: [
      { name: "__Secure-authjs.session-token.0", value: "X", domain: "chatgpt.com" },
      { name: "__Secure-authjs.session-token.1", value: "Y", domain: "chatgpt.com" },
    ],
    gmValues: { cas_accounts: { "a@b.com": targetAcct } },
  });
  const ok = await sb.cas.applySwitch("a@b.com");
  assert.equal(ok, true);
  assert.deepEqual(sb.cookieNames(), ["__Secure-next-auth.session-token"]);
});

// ---------- X1-X2:刷新后回读切换结果(区分「写入即拒」与「事后吊销」) ----------
test("X1 main: 上次切换被事后吊销 → 明确报因,且只报一次", async () => {
  const sb = createSandbox(SCRIPT, {
    gmValues: { cas_last_switch: { name: "a@b.com", verdict: "accepted", at: Date.now() } },
    sessionHandler: () => null,
  });
  await waitFor(() => sb.toastTexts().some((t) => t.includes("事后吊销")));
  assert.equal(sb.gmGetValue("cas_last_switch"), null);
});

test("X2 main: 上次切换写入即被拒 → 报拒绝", async () => {
  const sb = createSandbox(SCRIPT, {
    gmValues: { cas_last_switch: { name: "a@b.com", verdict: "rejected", at: Date.now() } },
    sessionHandler: () => null,
  });
  await waitFor(() => sb.toastTexts().some((t) => t.includes("写入即被服务端拒绝")));
});

// ---------- E1-E7:备份 / 导入 / 导出 / 搜索 ----------
test("E1 buildBackupPayload: version 2 + count + accounts 原样", () => {
  const sb = createSandbox(SCRIPT);
  const p = JSON.parse(sb.cas.buildBackupPayload({ "a@b.com": { st: "X", email: "a@b.com" } }));
  assert.equal(p.app, "chatgpt-account-switcher");
  assert.equal(p.version, 2);
  assert.equal(p.count, 1);
  assert.equal(p.accounts["a@b.com"].st, "X");
});

test("E2 backupFileName: 本地时间命名,多次导出不覆盖", () => {
  const sb = createSandbox(SCRIPT);
  assert.equal(sb.cas.backupFileName(new Date(2026, 0, 5, 9, 7)), "chatgpt-accounts-20260105-0907.json");
});

test("E3 importAccountsJson: 区分新增与更新", () => {
  const sb = createSandbox(SCRIPT);
  const first = sb.cas.importAccountsJson({ accounts: [{ sessionToken: "S1", email: "a@b.com" }] });
  assert.deepEqual([first.added, first.updated], [1, 0]);
  const second = sb.cas.importAccountsJson({ accounts: [{ sessionToken: "S2", email: "a@b.com" }] });
  assert.deepEqual([second.added, second.updated], [0, 1]);
  assert.equal(sb.cas.accounts()["a@b.com"].st, "S2");
});

test("E4 filterNames: 大小写不敏感子串匹配,空白返回全部", () => {
  const sb = createSandbox(SCRIPT);
  const names = ["Alice@x.com", "bob@y.com", "carol"];
  assert.deepEqual(sb.cas.filterNames(names, "BOB"), ["bob@y.com"]);
  assert.deepEqual(sb.cas.filterNames(names, "  "), names);
  assert.deepEqual(sb.cas.filterNames(names, "zzz"), []);
});

test("E5 panel: 多账号显示搜索框,输入后只剩匹配行", () => {
  const sb = createSandbox(SCRIPT, {
    gmValues: { cas_accounts: { "a@x.com": { st: "A" }, "b@y.com": { st: "B" } } },
  });
  sb.cas.panel();
  const search = sb.getElement("cas-search");
  assert.equal(search.style.display, "");
  search.value = "a@";
  search.oninput();
  const rows = sb.getElement("cas-list").children.filter((c) => String(c.className).includes("cas-row"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].children[1].textContent, "a@x.com");
});

test("E6 exportBackupToFile: 生成 .json 下载,内容含账号", () => {
  const sb = createSandbox(SCRIPT, { gmValues: { cas_accounts: { "a@x.com": { st: "A" } } } });
  const r = sb.cas.exportBackupToFile();
  assert.ok(r.name.endsWith(".json"));
  const a = sb.anchors()[0];
  assert.equal(a.download, r.name);
  assert.equal(a.clicked, 1);
  assert.equal(JSON.parse(sb.blobTexts()[0]).count, 1);
});

test("E7 panel: 拖放文件即导入", async () => {
  const sb = createSandbox(SCRIPT);
  sb.cas.panel();
  const card = sb.getElement("cas-card");
  await card.ondrop({
    preventDefault() {},
    dataTransfer: { files: [{ name: "x.json", text: () => Promise.resolve(JSON.stringify({ sessionToken: "S", email: "d@e.com" })) }] },
  });
  await waitFor(() => !!sb.cas.accounts()["d@e.com"]);
  assert.equal(sb.cas.accounts()["d@e.com"].st, "S");
});

// ---------- E8-E16:备份往返 / 导入解析 / 列表交互修复 ----------
test("E8 备份往返:保留 cookieSet / planType / name / accountId", () => {
  const sb = createSandbox(SCRIPT);
  const original = {
    "a@b.com": {
      st: "ST-1", email: "a@b.com", name: "Alice", accountId: "ACC-1", planType: "plus",
      platform: "oauth", addedAt: "2026-01-02T03:04:05Z",
      cookieSet: [
        { name: "__Secure-authjs.session-token.0", value: "ST-1", domain: "chatgpt.com", expirationDate: 1900000000 },
        { name: "bad" }, null,
        { name: "__Secure-authjs.session-token.1", value: "ST-2" },
      ],
    },
  };
  sb.cas.importJson(sb.cas.buildBackupPayload(original));
  const rec = sb.cas.accounts()["a@b.com"];
  assert.equal(rec.planType, "plus");
  assert.equal(rec.name, "Alice");
  assert.equal(rec.accountId, "ACC-1");
  assert.equal(rec.platform, "oauth");
  assert.equal(rec.cookieSet.length, 2);
  assert.equal(rec.cookieSet[0].name, "__Secure-authjs.session-token.0");
  assert.equal(rec.cookieSet[0].expirationDate, 1900000000);
  assert.equal(rec.cookieSet[1].domain, "");
  assert.equal(rec.cookieSet[1].expirationDate, null);
});

test("E9 导入:提取 session.account.id/planType,顶层凭证不被 data 容器误判", () => {
  const sb = createSandbox(SCRIPT);
  sb.cas.importJson(JSON.stringify(validSession));
  const a = sb.cas.accounts()["u@x.com"];
  assert.equal(a.accountId, "UUID74ac");
  assert.equal(a.planType, "plus");
  assert.equal(a.accessToken, "at-valid");
  assert.equal(a.name, "U Name");
  assert.equal(a.st, "");

  sb.cas.importJson(JSON.stringify({
    access_token: "tok-1", email: "b@c.com", data: { foo: 1 },
    account: { id: "ACC-2", planType: "pro" },
  }));
  const b = sb.cas.accounts()["b@c.com"];
  assert.equal(b.accountId, "ACC-2");
  assert.equal(b.planType, "pro");

  // 父级 key 是邮箱、账号对象自带显示名时,主键仍应使用邮箱
  sb.cas.importJson(JSON.stringify({ "d@e.com": { sessionToken: "ST-D", name: "Display" } }));
  const d = sb.cas.accounts()["d@e.com"];
  assert.equal(d.email, "d@e.com");
  assert.equal(d.name, "Display");
});

test("E10 导入:多行 JSONL 收集全部行,支持前后杂字符与无效行", () => {
  const sb = createSandbox(SCRIPT);
  const text = [
    '{"sessionToken":"S1","email":"a@b.com"}',
    "",
    "not json",
    "{bad}",
    'prefix {"sessionToken":"S2","email":"c@d.com"} suffix',
  ].join("\n");
  sb.cas.importJson(text);
  const all = sb.cas.accounts();
  assert.equal(all["a@b.com"].st, "S1");
  assert.equal(all["c@d.com"].st, "S2");

  sb.cas.importJson('prefix {"sessionToken":"S3","email":"e@f.com"} suffix');
  assert.equal(sb.cas.accounts()["e@f.com"].st, "S3");
});

test("E11 导入:裸 ST 去重,重复粘贴不新增账号", () => {
  const sb = createSandbox(SCRIPT);
  const first = sb.cas.importJson("A".repeat(24));
  assert.ok(first.startsWith("acct-"));
  const second = sb.cas.importJson("A".repeat(24));
  assert.equal(second, first);
  assert.equal(Object.keys(sb.cas.accounts()).length, 1);
  assert.ok(sb.toastTexts().some((t) => t.includes("已存在")));
});

test("E12 导入后自愈:面板打开时异步刷新当前账号", async () => {
  const sb = createSandbox(SCRIPT, {
    cookies: [{ name: "__Secure-next-auth.session-token", value: "REAL-ST", domain: "chatgpt.com" }],
    sessionHandler: () => validSession,
  });
  sb.cas.panel();
  sb.cas.importAccountsJson({ accounts: [{ sessionToken: "OLD-ST", email: "u@x.com" }] });
  await waitFor(() => sb.cas.active() === "u@x.com");
  await waitFor(() => (sb.getElementText("cas-current") || "").includes("u@x.com"));
  assert.equal(sb.cas.accounts()["u@x.com"].st, "REAL-ST");
});

test("E13 filterNames: 支持按邮箱/名称/平台/套餐搜索", () => {
  const sb = createSandbox(SCRIPT);
  const accounts = {
    k1: { email: "alice@x.com", name: "Alice", platform: "oauth", planType: "plus" },
    k2: { email: "bob@y.com", name: "Bob", platform: "codex", planType: "pro" },
  };
  assert.deepEqual(sb.cas.filterNames(["k1", "k2"], "alice@", accounts), ["k1"]);
  assert.deepEqual(sb.cas.filterNames(["k1", "k2"], "bob", accounts), ["k2"]);
  assert.deepEqual(sb.cas.filterNames(["k1", "k2"], "codex", accounts), ["k2"]);
  assert.deepEqual(sb.cas.filterNames(["k1", "k2"], "PRO", accounts), ["k2"]);
  assert.deepEqual(sb.cas.filterNames(["k1", "missing"], "k1", accounts), ["k1"]);
  assert.deepEqual(sb.cas.filterNames(["k1", "missing"], "alice", accounts), ["k1"]);
});

test("E14 panel: 当前账号置顶、操作收进第二行、当前行切换按钮禁用", () => {
  const sb = createSandbox(SCRIPT, {
    gmValues: {
      cas_accounts: {
        "b@y.com": { st: "B", email: "b@y.com", planType: "plus" },
        "a@x.com": { st: "A", email: "a@x.com" },
        "c@z.com": { email: "c@z.com", accessToken: "t" },
      },
      cas_active: "b@y.com",
    },
  });
  sb.cas.panel();
  const rows = sb.getElement("cas-list").children;
  assert.equal(rows.length, 3);
  assert.equal(rows[0].children[1].textContent, "b@y.com");
  assert.equal(rows[1].children[1].textContent, "a@x.com");
  assert.equal(rows[2].children[1].textContent, "c@z.com");
  const actions = rows[0].children.at(-1);
  assert.ok(String(actions.className).includes("cas-row-actions"));
  const switchBtn = actions.children.find((b) => b.dataset.act === "switch");
  assert.equal(switchBtn.disabled, true);
  assert.equal(rows[2].children.at(-1).children[0].dataset.act, "copy");
});

test("E15 panel: 刷新保留搜索词与滚动位置", () => {
  const sb = createSandbox(SCRIPT, {
    gmValues: { cas_accounts: { "a@x.com": { st: "A" }, "b@y.com": { st: "B" }, "c@z.com": { st: "C" } } },
  });
  sb.cas.panel();
  const search = sb.getElement("cas-search");
  search.value = "a";
  search.oninput();
  sb.getElement("cas-list").scrollTop = 42;
  sb.cas.refreshPanel();
  assert.equal(sb.getElement("cas-search").value, "a");
  assert.equal(sb.getElement("cas-list").children.length, 1);
  assert.equal(sb.getElement("cas-list").scrollTop, 42);
});

test("E16 panel: 复制备份按钮把备份 JSON 写入剪贴板", async () => {
  const sb = createSandbox(SCRIPT, { gmValues: { cas_accounts: { "a@x.com": { st: "A" } } } });
  sb.cas.panel();
  sb.getElement("cas-export-copy").click();
  await waitFor(() => sb.toastTexts().some((t) => t.includes("已复制到剪贴板")));
});

test("E17 重命名:更新主键/当前账号,并校验空名、重名与取消", () => {
  const sb = createSandbox(SCRIPT, {
    promptAnswer: "新名字",
    gmValues: { cas_accounts: { "acct-1": { st: "A", email: "a@x.com" }, "b@y.com": { st: "B" } }, cas_active: "acct-1" },
  });
  assert.equal(sb.cas.renameAccount("missing"), false);
  assert.equal(sb.cas.renameAccount("acct-1"), true);
  assert.ok(!sb.cas.accounts()["acct-1"]);
  assert.equal(sb.cas.accounts()["新名字"].st, "A");
  assert.equal(sb.cas.active(), "新名字");

  const same = createSandbox(SCRIPT, {
    promptAnswer: "   ",
    gmValues: { cas_accounts: { "acct-1": { st: "A" } } },
  });
  assert.equal(same.cas.renameAccount("acct-1"), false);
  assert.ok(same.toastTexts().some((t) => t.includes("不能为空")));

  const conflict = createSandbox(SCRIPT, {
    promptAnswer: "b@y.com",
    gmValues: { cas_accounts: { "a@x.com": { st: "A" }, "b@y.com": { st: "B" } } },
  });
  assert.equal(conflict.cas.renameAccount("a@x.com"), false);
  assert.ok(conflict.toastTexts().some((t) => t.includes("已有同名")));

  const unchanged = createSandbox(SCRIPT, {
    promptAnswer: "a@x.com",
    gmValues: { cas_accounts: { "a@x.com": { st: "A" } } },
  });
  assert.equal(unchanged.cas.renameAccount("a@x.com"), false);

  const canceled = createSandbox(SCRIPT, { promptAnswer: null, gmValues: { cas_accounts: { "a@x.com": { st: "A" } } } });
  assert.equal(canceled.cas.renameAccount("a@x.com"), false);
});
