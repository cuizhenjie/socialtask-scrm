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
  const text = await readFile(resolve(flag("--env-file") || resolve(REPO, "apps/web/.env.local")), "utf8");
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
const corp = (env.WECOM_CORP_ID || "").trim();
const literal = value => value == null ? "NULL" : "'" + String(value).replaceAll("'", "''") + "'";
const q1 = async (sql) => (await query(sql))[0] || {};

async function doctor() {
  const admins = await query("SELECT id,username,role,active,person_id FROM users WHERE role IN ('admin','manager') ORDER BY id");
  console.log("管理员账号：");
  for (const a of admins) console.log("  #" + a.id + " " + a.username + " role=" + a.role + " active=" + a.active + " person_id=" + (a.person_id ?? "(空)"));
  const people = await query(
    "SELECT p.id,p.person_no,p.name,p.person_type,p.status,p.wecom_userid,p.wecom_directory_corp,(SELECT count(*) FROM users u WHERE u.person_id=p.id) AS bound_users " +
    "FROM people p WHERE p.wecom_directory_corp IS NULL OR p.wecom_directory_corp=" + literal(corp) + " ORDER BY p.id"
  );
  console.log("\n人员档案：");
  for (const p of people) {
    console.log(
      "  #" + p.id + "  " + String(p.person_no).padEnd(10) + String(p.person_type).padEnd(9) +
      String(p.status).padEnd(8) + " 企业=" + (p.wecom_directory_corp || "(未记录)") + " 账号数=" + p.bound_users + "  wecom_userid=" + (p.wecom_userid || "(未绑定)")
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
  if (!/^[A-Za-z0-9_.@-]{1,64}$/.test(userid) || userid.toLowerCase()==="@all") {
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
  const username = flag("--username"), personNo = flag("--person-no");
  const admins = await query("SELECT id,username,person_id FROM users WHERE role='admin' AND active=TRUE" +
    (username ? " AND username="+literal(username) : "") + " ORDER BY id LIMIT 2");
  if (admins.length !== 1) throw new Error("请用 --username 明确选择一个在用的管理员账号");
  const admin = admins[0];
  const base = "SELECT p.id,p.person_no,p.wecom_userid,p.wecom_directory_corp FROM people p ";
  let target;
  if (admin.person_id != null) {
    target = await q1(base + "WHERE p.id=" + Number(admin.person_id));
    if (personNo && target.person_no !== personNo) throw new Error("管理员现有人员编号与 --person-no 不符");
  } else {
    const filter = "p.status='ACTIVE' AND NOT EXISTS(SELECT FROM users u WHERE u.person_id=p.id)";
    const verified = await query(base + "WHERE " + filter + " AND p.wecom_userid=" + literal(userid) +
      " AND coalesce(p.wecom_directory_corp,'')=" + literal(corp) + (personNo ? " AND p.person_no=" + literal(personNo) : "") + " LIMIT 2");
    if (verified.length > 1) throw new Error("当前企业存在重复绑定，请在组织通讯录核对");
    target = verified[0];
    if (!target) {
      const legacy = corp && await q1(base + "WHERE p.wecom_directory_corp IS NULL AND p.wecom_userid=" + literal(userid) + " LIMIT 1");
      if (legacy?.id) throw new Error("历史 UserID 缺少企业来源，请先在组织通讯录核验企业归属");
      const free = await query(base + "WHERE " + filter + " AND p.wecom_userid IS NULL AND p.wecom_directory_corp IS NULL" +
        (personNo ? " AND p.person_no=" + literal(personNo) : " AND p.person_type='author'") + " ORDER BY p.id LIMIT 2");
      if (free.length !== 1) throw new Error("请用 --person-no 选择一份未绑定的人员档案，或在组织通讯录核验目标成员");
      target = free[0];
    }
  }
  const hash = password === undefined || dryRun ? null : await bcrypt.hash(password,12);
  const receipt = await q1("SELECT public.socialtask_bind_bot_admin(" + [Number(admin.id), Number(target.id), literal(corp), literal(userid),
    literal(hash), dryRun ? "TRUE" : "FALSE"].join(",") + ") AS state");
  const errors = {SCOPE:"档案已属于其他企业或通讯录成员标识不符", LEGACY:"请先在组织通讯录核验旧档案的企业归属",
    INACTIVE:"人员已停用或已移出企微可见范围", CONFLICT:"人员、UserID 或登录账号已被绑定", ADMIN:"管理员已停用",
    DIRECTORY:"当前企业已完成通讯录同步，请选择已同步的在用成员"};
  if (!["OK","READY"].includes(receipt.state)) throw new Error(errors[receipt.state] || "企业绑定未完成");
  console.log((dryRun ? "核验通过（仅预览）" : "已绑定") + "，企业 " + (corp || "独立机器人") + "，管理员 " +
    admin.username + "，人员 " + target.person_no + "，UserID " + userid);

}

if (cmd === "doctor") await doctor();
else if (cmd === "bind") await bind();
else {
  console.error("用法：node scripts/setup-bot-admin.mjs doctor | bind --userid <UserID> [--username <管理员>] [--person-no <人员编号>] [--password <密码>] [--dry-run]");
  process.exit(2);
}
