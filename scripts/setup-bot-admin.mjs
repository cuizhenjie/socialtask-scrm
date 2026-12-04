#!/usr/bin/env node
// 把现有 admin 账号接到一个「未绑定账号的作者」人员档案上，并绑定企微 UserID。
//
// 为什么需要这一步：机器人识别成员走 resolveWecomUser()，它要求
//   1) 人员档案存在且 status='ACTIVE'；
//   2) 该人员绑定的企微 UserID 唯一命中一条记录；
//   3) 该人员恰好关联一个启用中的登录账号，且账号角色在 admin/manager/... 之内。
// 现网 admin 账号的 person_id 为空（bootstrap_admin() 只写 role，不写 person_id），
// 因此它在机器人侧不可识别；createCredentials() 只能建 person_type 角色的账号，也建不出 admin。
//
// 用法（在仓库根目录执行）：
//   node scripts/setup-bot-admin.mjs doctor
//   node scripts/setup-bot-admin.mjs bind --userid <企微UserID> [--password <新密码>]
//   node scripts/setup-bot-admin.mjs bind --userid <企微UserID> --dry-run
//
// 全程只走 Supabase 的 api_exec / api_query 网关，不打印任何密钥。
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const requireWeb = createRequire(resolve(REPO, "apps/web/package.json"));
const bcrypt = requireWeb("bcryptjs");

const args = process.argv.slice(2);
const cmd = args[0] || "doctor";
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dryRun = args.includes("--dry-run");

async function loadEnv() {
  const text = await readFile(resolve(REPO, "apps/web/.env.local"), "utf8");
  const env = {};
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

const env = await loadEnv();
const URL_BASE = (env.SUPABASE_URL || "").replace(/\/+$/, "");
const KEY = env.SUPABASE_SERVICE_ROLE_KEY || "";
if (!URL_BASE || !KEY) {
  console.error("apps/web/.env.local 缺少 SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY");
  process.exit(2);
}

async function rpc(fn, sql) {
  const res = await fetch(URL_BASE + "/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: KEY,
      Authorization: "Bearer " + KEY,
    },
    body: JSON.stringify({ p_sql: sql }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(fn + " HTTP " + res.status + ": " + body.slice(0, 300));
  return body.trim() ? JSON.parse(body) : [];
}

const query = async (sql) => rpc("api_query", sql);
const exec = async (sql) => rpc("api_exec", sql);
const q1 = async (sql) => (await query(sql))[0] || {};

async function doctor() {
  const admins = await query("SELECT id,username,role,active,person_id FROM users WHERE role IN ('admin','manager') ORDER BY id");
  console.log("管理员账号：");
  for (const a of admins) console.log("  #" + a.id + " " + a.username + " role=" + a.role + " active=" + a.active + " person_id=" + (a.person_id ?? "(空)"));
  const people = await query(
    "SELECT p.id,p.person_no,p.name,p.person_type,p.status,p.wecom_userid,(SELECT count(*) FROM users u WHERE u.person_id=p.id) AS bound_users " +
    "FROM people p ORDER BY p.id"
  );
  console.log("\n人员档案：");
  for (const p of people) {
    console.log(
      "  #" + p.id + "  " + String(p.person_no).padEnd(10) + String(p.person_type).padEnd(9) +
      String(p.status).padEnd(8) + " 账号数=" + p.bound_users + "  wecom_userid=" + (p.wecom_userid || "(未绑定)")
    );
  }
  const counts = await q1(
    "SELECT (SELECT count(*)::int FROM wecom_conversations WHERE channel='WECOM_BOT') AS bot_chats," +
    "(SELECT count(*)::int FROM notifications WHERE state='PENDING') AS pending_notifications," +
    "(SELECT count(*)::int FROM notifications WHERE state='NOT_CONFIGURED') AS not_configured_notifications," +
    "(SELECT count(*)::int FROM socialtask_bot_worker_status) AS worker_status"
  );
  console.log("\n机器人现状：", JSON.stringify(counts));
}

async function bind() {
  const userid = (flag("--userid") || "").trim();
  // 密码可以走 --password-file：从文件里读第一行非注释内容，避免出现在进程列表和 shell 历史里。
  const passwordFile = flag("--password-file");
  let password = flag("--password");
  if (passwordFile) {
    const text = await readFile(passwordFile, "utf8");
    const line = text.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
    if (!line) {
      console.error("密码文件里没有找到密码行");
      process.exit(2);
    }
    password = line;
  }
  if (!/^[A-Za-z0-9_.@-]{1,64}$/.test(userid)) {
    console.error("企微 UserID 只允许字母、数字、下划线、点、@、减号（1–64 位）");
    process.exit(2);
  }
  if (password !== undefined) {
    const bytes = Buffer.byteLength(password, "utf8");
    if (password.length < 16 || bytes > 72) {
      console.error("密码需至少 16 个字符且不超过 72 字节");
      process.exit(2);
    }
    if (!/^[A-Za-z0-9!@#$%^&*._-]+$/.test(password)) {
      console.error("密码只允许字母数字与 !@#$%^&*._- （避免 SQL 转义歧义）");
      process.exit(2);
    }
  }
  const admin = await q1("SELECT id,username,role,active,person_id FROM users WHERE role='admin' AND active=TRUE ORDER BY id LIMIT 1");
  if (!admin.id) {
    console.error("库里没有 active 的 admin 账号");
    process.exit(1);
  }
  let target;
  if (admin.person_id) {
    target = await q1("SELECT id,person_no,name,person_type,status,wecom_userid FROM people WHERE id=" + admin.person_id);
    console.log("admin 已关联人员 #" + target.id + "，本次只更新该人员的企微 UserID" + (password !== undefined ? " 与密码" : ""));
  } else {
    target = await q1(
      "SELECT p.id,p.person_no,p.name,p.person_type,p.status,p.wecom_userid " +
      "FROM people p WHERE p.status='ACTIVE' AND p.person_type='author' AND NOT EXISTS(SELECT 1 FROM users u WHERE u.person_id=p.id) ORDER BY p.id LIMIT 1"
    );
    if (!target.id) {
      console.error("找不到「未绑定账号的 ACTIVE 作者」人员档案，请先在「人员与账号」页面新建一个 person_type=作者 的档案");
      process.exit(1);
    }
  }
  const clash = await q1("SELECT id,person_no,name FROM people WHERE wecom_userid='" + userid + "' AND id<>" + target.id);
  if (clash.id) {
    console.error("该企微 UserID 已绑定给人员 #" + clash.id + "（" + clash.name + "），请先解绑或改用另一个 UserID");
    process.exit(1);
  }
  const sqls = [];
  if (!admin.person_id) sqls.push("UPDATE users SET person_id=" + target.id + " WHERE id=" + admin.id);
  sqls.push("UPDATE people SET wecom_userid='" + userid + "' WHERE id=" + target.id);
  if (password !== undefined) {
    const hash = await bcrypt.hash(password, 12);
    sqls.push("UPDATE users SET password_hash='" + hash + "' WHERE id=" + admin.id);
  }
  console.log("\n目标：admin 账号 '" + admin.username + "' (#" + admin.id + ") → 人员 #" + target.id + " " + target.person_no + " (" + target.name + ")");
  console.log("企微 UserID：" + userid + (password !== undefined ? "；同时重置 admin 密码" : "；不改密码"));
  console.log("\n将执行：");
  for (const s of sqls) console.log("  " + s.replace(/password_hash='[^']+'/, "password_hash='<bcrypt hash>'"));
  if (dryRun) {
    console.log("\n--dry-run：未执行任何写入。");
    return;
  }
  for (const s of sqls) await exec(s);
  const after = await q1(
    "SELECT u.username,u.role,u.active,u.person_id,p.person_no,p.name,p.person_type,p.wecom_userid " +
    "FROM users u LEFT JOIN people p ON p.id=u.person_id WHERE u.id=" + admin.id
  );
  console.log("\n执行结果：", JSON.stringify(after));
  const resolvable = await query("SELECT u.id FROM people p LEFT JOIN users u ON u.person_id=p.id WHERE p.wecom_userid='" + userid + "'");
  console.log("resolveWecomUser 命中行数（必须为 1）：" + resolvable.length);
  if (resolvable.length !== 1) console.error("警告：命中行数不为 1，机器人仍会拒绝该身份");
}

if (cmd === "doctor") await doctor();
else if (cmd === "bind") await bind();
else {
  console.error("用法：node scripts/setup-bot-admin.mjs doctor | bind --userid <UserID> [--password <密码>] [--dry-run]");
  process.exit(2);
}
