import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const target = args[0] === "--3cool" ? (args.shift(), "3cool") : "web";
if (args.length > 1 || args[0]?.startsWith("--")) throw new Error("用法：npm run pack:desktop|pack:3cool -- <输出目录>");
const destination = resolve(args[0] ?? join(packageRoot, "dist", ...(target==="3cool"?["3cool"]:[])));
const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"),"utf8"));
const icon = readFileSync(join(packageRoot,"icon.png"));
if (manifest.icon!=="./icon.png" || icon.length < 24 ||
    icon.subarray(0,8).toString("hex")!=="89504e470d0a1a0a" || icon.subarray(12,16).toString("ascii")!=="IHDR" ||
    icon.readUInt32BE(16)<1 || icon.readUInt32BE(20)<1)
  throw new Error("插件图标必须是可验证的 PNG");
mkdirSync(destination,{recursive:true});

// npm invokes this script and provides the actual npm CLI path, portable on Windows/macos/Linux.
const npmCli=process.env.npm_execpath;
if(!npmCli) throw new Error("请通过 npm run pack:desktop 或 pack:3cool 运行");
// A 3cool package needs both a module dependency and a Cordis service dependency.
// Keep these out of the generic Web package and never mutate the source manifest.
let staging;
try {
if (target === "3cool") {
  staging = mkdtempSync(join(tmpdir(), "socialtask-3cool-"));
  for (const path of manifest.files) cpSync(join(packageRoot,path),join(staging,path),{recursive:true});
  manifest.dsh.client.inject = [...new Set([...manifest.dsh.client.inject,"dsh-desktop-workbenches"])];
  manifest.engines.dsh = "0.2.2-alpha.2 || >=0.2.2-rc.5 <0.3.0";
  const clientPath = join(staging,"lib/client.js");
  const client = readFileSync(clientPath,"utf8");
  const marker = 'const SOCIALTASK_HOST_TARGET = "web";';
  if (client.split(marker).length !== 2) throw new Error("找不到唯一的客户端打包目标标记");
  writeFileSync(clientPath,client.replace(marker,'const SOCIALTASK_HOST_TARGET = "3cool";'));
  writeFileSync(join(staging,"package.json"),JSON.stringify(manifest,null,2)+"\n");
}
const pack=spawnSync(process.execPath,[npmCli,"pack","--ignore-scripts","--json","--pack-destination",destination],
    {cwd:staging??packageRoot,encoding:"utf8",maxBuffer:1024*1024});
if (pack.error || pack.status!==0) throw new Error("npm pack 失败\n"+(pack.error?.message??pack.stderr));
const [result]=JSON.parse(pack.stdout);
const expectedFile=`${manifest.name}-${manifest.version}.tgz`;
if (result.filename!==expectedFile) throw new Error("打包文件名与插件版本不一致");
const paths=result.files.map(f=>f.path);
const required=["package.json","README.md","icon.png","cordis.patch.yml","lib/index.js","lib/client.js","lib/account.js","lib/cli.js",
  "skills/socialtask-account/SKILL.md","skills/socialtask-acceptance/SKILL.md","skills/socialtask-ticket-template/SKILL.md",
  "locale/en.json","locale/zh.json"];
for (const entry of required) if(!paths.includes(entry)) throw new Error(`缺少打包文件：${entry}`);
if (paths.some(p=>!["package.json","README.md","icon.png","cordis.patch.yml"].includes(p) &&
      !/^(lib|skills|examples|locale)\//.test(p)))
  throw new Error("包中包含非运行时文件");
const archive=join(destination,expectedFile);
console.log(JSON.stringify({target,archive,size:result.size,version:manifest.version,sha256:createHash("sha256").update(readFileSync(archive)).digest("hex"),
  files:paths},null,2));
} finally {
  if (staging) rmSync(staging,{recursive:true,force:true});
}
