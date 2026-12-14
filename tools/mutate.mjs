// 手工变异执行器(本环境无 Stryker)。
// 每个 mutant:唯一定位串、替换次数必须恰好 1(fail-closed,防止打空枪);
// 注入后跑 --check + 全量测试;finally 内恢复,恢复后用源 sha256 校验。
// 杀死判据:测试有任何失败。全部 mutant 跑完才输出汇总;有存活/恢复失败 → exit 1。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const TARGET = path.join(ROOT, "chatgpt-account-switcher.user.js");

// 偏向本次修复的关键判定;每对 [old, new] 必须是源码内唯一出现。
const MUTANTS = [
  { id: "M1", desc: "captureCurrent 守卫取反",
    old: 'if (!p) { toast("会话字段缺失:响应缺 account 或 user,无法保存"); return null; }',
    now: 'if (p) { toast("会话字段缺失:响应缺 account 或 user,无法保存"); return null; }' },
  { id: "M2", desc: "请求超时后未实际中止",
    old: 'request?.abort();',
    now: ';' },
  { id: "M3", desc: "Stripe 协议校验放宽为 http",
    old: 'if (u.protocol !== "https:" || u.hostname !== "api.stripe.com" || u.search || u.hash) {',
    now: 'if (u.protocol !== "http:" || u.hostname !== "api.stripe.com" || u.search || u.hash) {' },
  { id: "M4", desc: "Accept-Language q 值符号反转",
    old: 'return ls.map((l, i) => (i === 0 ? l : l + ";q=" + (1 - i * 0.1).toFixed(1))).join(",");',
    now: 'return ls.map((l, i) => (i === 0 ? l : l + ";q=" + (1 + i * 0.1).toFixed(1))).join(",");' },
  { id: "M5", desc: "冷却时间差取反(冷却永不生效)",
    old: 'const waitMs = SUB_COOLDOWN_MS - (Date.now() - store.get("cas_sub_last_at", 0));',
    now: 'const waitMs = SUB_COOLDOWN_MS - (Date.now() + store.get("cas_sub_last_at", 0));' },
  { id: "M6", desc: "Stripe host 重写判定反转(不重写为 pay.openai.com)",
    old: 'const external = hosted.indexOf("checkout.stripe.com") >= 0',
    now: 'const external = hosted.indexOf("checkout.stripe.com") < 0' },
  { id: "M7", desc: "删除失败中止判定反转(静默吞错回归)",
    old: 'if (failed.length) {',
    now: 'if (!failed.length) {' },
  { id: "M8", desc: "服务端拒绝时不阻断刷新(校验形同虚设)",
    old: 'if (verdict === false) {',
    now: 'if (verdict === true) {' },
  { id: "M9", desc: "切换成功后不 reload(V3 回归护甲)",
    old: 'location.reload(); // 换 cookie 后必须刷新,页面才会以新身份重建',
    now: '; // 换 cookie 后必须刷新,页面才会以新身份重建' },
  { id: "M10", desc: "会话 cookie 名退回硬编码 next-auth",
    old: 'const isSessionCookie = (c) => SESSION_COOKIE_RE.test(c.name);',
    now: 'const isSessionCookie = (c) => c.name === COOKIE_BASE || c.name.startsWith(COOKIE_BASE + ".");' },
  { id: "M11", desc: "忽略捕获时记录的 cookie 名,一律用默认名写回",
    old: 'const set = (acct.cookieSet && acct.cookieSet.length) ? acct.cookieSet : null;',
    now: 'const set = null;' },
  { id: "M12", desc: "切换结果回读判定反转(拒/吊销混为一谈)",
    old: 'if (last.verdict === "rejected") {',
    now: 'if (last.verdict !== "rejected") {' },
  { id: "M13", desc: "备份版本号退回 1",
    old: "version: BACKUP_VERSION,",
    now: "version: 1," },
  { id: "M14", desc: "搜索变成大小写敏感",
    old: 'const t = String(q || "").trim().toLowerCase();',
    now: 'const t = String(q || "").trim();' },
  { id: "M15", desc: "导入新增/更新计数互换",
    old: 'if (existed) updated++; else added++;',
    now: 'if (existed) added++; else updated++;' },
  { id: "M16", desc: "列表渲染忽略搜索词",
    old: 'const shown = filterNames(names, q, all);',
    now: 'const shown = names;' },
  { id: "M17", desc: "导入丢弃 cookieSet(备份往返退化)",
    old: 'planType: f.planType, cookieSet: f.cookieSet, addedAt: f.addedAt,',
    now: 'planType: f.planType, cookieSet: [], addedAt: f.addedAt,' },
  { id: "M18", desc: "不从 session.account.id 提取工作区 UUID",
    old: '(acctObj && typeof acctObj.id === "string" ? acctObj.id : "");',
    now: '"";' },
  { id: "M19", desc: "多行 JSONL 只导入第一行",
    old: 'if (items.length) parsed = items.length === 1 ? items[0] : items;',
    now: 'if (items.length) parsed = items[0];' },
];

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const original = fs.readFileSync(TARGET, "utf8");
const originalSha = sha256(original);

// ---- 负向对照:定位串不存在时替换计数=0,必须硬失败,不允许继续跑 ----
function proveReplacementGuard() {
  const probe = "THIS_STRING_MUST_NOT_EXIST_IN_SOURCE_42";
  if (original.includes(probe)) { console.error("NEGATIVE CONTROL BROKEN: probe unexpectedly present"); process.exit(1); }
  const count = original.split(probe).length - 1;
  if (count !== 0) { console.error("NEGATIVE CONTROL BROKEN: expected 0 matches"); process.exit(1); }
  console.log("negative control: absent-marker → 0 replacements (guard path exercised)");
}
proveReplacementGuard();

function run(cmd, args) {
  return spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

const results = [];
for (const m of MUTANTS) {
  const count = original.split(m.old).length - 1;
  if (count !== 1) {
    console.error(`MUTANT ${m.id} ABORTED: expected exactly 1 anchor, found ${count} (fail-closed)`);
    fs.writeFileSync(TARGET, original);
    process.exit(1);
  }
  const mutated = original.replace(m.old, m.now);
  let killed = null;
  let errorNote = "";
  try {
    fs.writeFileSync(TARGET, mutated);
    const check = run(process.execPath, ["--check", "chatgpt-account-switcher.user.js"]);
    if (check.status !== 0) { killed = true; errorNote = "syntax error"; }
    else {
      const t = run(process.execPath, ["--test", "--test-timeout=10000", path.join("tools", "run-tests.mjs")]);
      killed = t.status !== 0;
    }
  } finally {
    fs.writeFileSync(TARGET, original);
  }
  const restoredSha = sha256(fs.readFileSync(TARGET, "utf8"));
  if (restoredSha !== originalSha) {
    console.error(`MUTANT ${m.id} RESTORE FAILED: sha mismatch`);
    process.exit(1);
  }
  results.push({ id: m.id, desc: m.desc, killed, errorNote });
  console.log(`${killed ? "KILLED " : "SURVIVED"} ${m.id}: ${m.desc}${errorNote ? " (" + errorNote + ")" : ""}`);
}

const survivors = results.filter((r) => !r.killed);
console.log(`\nmutation: ${results.length - survivors.length}/${results.length} killed`);
if (survivors.length) { console.error("SURVIVORS: " + survivors.map((s) => s.id).join(",")); process.exit(1); }
console.log("MUTATION PASS");
