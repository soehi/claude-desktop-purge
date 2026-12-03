#!/usr/bin/env node
// claude-desktop-purge / tools/migrate-claude-to-e.mjs
//
// 把 Claude / Magpie 所有落在 C 盘的目录搬到 E 盘，并在原位置留下目录联结（junction），
// 让程序以为路径没变 —— 不重建任何配置，不丢任何数据。
//
// 为什么要 junction 而不是直接改配置：
//   Claude 的 vm_bundles / claude-code / .claude 都被写死在代码与注册表里，
//   改配置改不全；目录联结在文件系统层做重定向，程序无感。
//
// MSIX 包不能进 E:\apps：Appx 只认「卷根\WindowsApps」，所以它只能去 E:\WindowsApps。
//
// 用法（管理员 PowerShell）：
//   node tools/migrate-claude-to-e.mjs --plan     只列计划与体积，不动任何东西
//   node tools/migrate-claude-to-e.mjs --apply    执行迁移（只停 Claude/CLI，保留 Magpie 网关）
//   node tools/migrate-claude-to-e.mjs --verify   校验联结是否生效
//   node tools/migrate-claude-to-e.mjs --undo     拆联结并搬回 C 盘
//
// 每步都有日志；失败即停并保留现场。

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const out = (s = "") => process.stdout.write(`${s}\n`);

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local");
const ROAMING = process.env.APPDATA || path.join(HOME, "AppData", "Roaming");
const DEST_ROOT = process.argv.includes("--dest") ? argv[argv.indexOf("--dest") + 1] : "E:\\apps\\Claude\\data";

/** 迁移表：src（C 盘现状）→ dst（E 盘真实位置） */
const MOVES = [
  { name: "Claude 数据（含 vm_bundles 9.2GB）", src: path.join(LOCAL, "Claude-3p"), dst: path.join(DEST_ROOT, "Claude-3p") },
  { name: "Claude 用户配置（.claude）", src: path.join(HOME, ".claude"), dst: path.join(DEST_ROOT, "dot-claude") },
  { name: "Magpie 缓存", src: path.join(HOME, ".cache", "magpie"), dst: path.join(DEST_ROOT, "magpie-cache") },
  { name: "Magpie 数据", src: path.join(LOCAL, "magpie"), dst: path.join(DEST_ROOT, "magpie-local") },
  { name: "Magpie purge 状态", src: path.join(HOME, ".magpie"), dst: path.join(DEST_ROOT, "dot-magpie") },
  { name: "agent-purge 控制面", src: path.join(HOME, ".agent-purge"), dst: path.join(DEST_ROOT, "dot-agent-purge") },
  { name: "Claude Roaming 配置", src: path.join(ROAMING, "Claude"), dst: path.join(DEST_ROOT, "Claude-roaming") },
];

function ps(cmd, timeout = 600000) {
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], {
    encoding: "utf8",
    windowsHide: true,
    timeout,
  });
}

const isAdmin = () =>
  String(
    ps(
      `([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)`,
      60000,
    ).stdout,
  )
    .trim()
    .toLowerCase() === "true";

const isJunction = (p) => {
  try {
    const st = fs.lstatSync(p);
    return st.isSymbolicLink();
  } catch {
    return false;
  }
};

function dirSize(p) {
  let total = 0,
    files = 0;
  (function walk(d) {
    let ents = [];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const q = path.join(d, e.name);
      if (e.isDirectory()) walk(q);
      else {
        try {
          total += fs.statSync(q).size;
          files++;
        } catch {
          /* 占用/无权限忽略 */
        }
      }
    }
  })(p);
  return { total, files };
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

function plan() {
  out(`目标根目录：${DEST_ROOT}`);
  out("");
  let c = 0;
  for (const m of MOVES) {
    const exists = fs.existsSync(m.src);
    const junc = exists && isJunction(m.src);
    const size = exists && !junc ? dirSize(m.src) : { total: 0, files: 0 };
    c += size.total;
    out(`${m.name}`);
    out(`  源：${m.src}  ${exists ? (junc ? "（已是联结）" : `${mb(size.total)} / ${size.files} 个文件`) : "（不存在）"}`);
    out(`  目标：${m.dst}`);
  }
  out("");
  out(`合计需要搬 ${mb(c)}`);
  const free = ps(`(Get-PSDrive C).Free; (Get-PSDrive E).Free`).stdout.trim().split(/\r?\n/);
  out(`C 剩余 ${mb(Number(free[0]))}  E 剩余 ${mb(Number(free[1]))}`);
  out("");
  out("MSIX 包：Appx 只认「卷根\\WindowsApps」，无法放进 E:\\apps —— 单独用 --appx 处理，目标是 E:\\WindowsApps");
}

function stopApps() {
  out("停 Claude / CLI，保留 Magpie 模型网关 …");
  const script = `
$pat = @('\\Claude-3p\\claude-code\\','\\apps\\Claude\\app-','\\WindowsApps\\Claude_')
Get-CimInstance Win32_Process | Where-Object { $p=$_.ExecutablePath; $p -and ($pat | Where-Object { $p -like ('*'+$_+'*') }) } |
  ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; "stopped $($_.ProcessId)" } catch {} }
`;
  const r = ps(script, 180000);
  out(String(r.stdout || "").trim() || "(无需停止)");
  spawnSync("powershell.exe", ["-NoProfile", "-Command", "Start-Sleep -Seconds 3"], { windowsHide: true });
}

function hashFile(file) {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r"), buf = Buffer.alloc(1024 * 1024);
  try { let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); }
  finally { fs.closeSync(fd); }
  return h.digest("hex");
}

function verifyCopy(src, dst) {
  for (const name of fs.readdirSync(src)) {
    const a = path.join(src, name), b = path.join(dst, name), st = fs.lstatSync(a), dt = fs.lstatSync(b);
    if (st.isSymbolicLink()) {
      if (!dt.isSymbolicLink() || fs.readlinkSync(a) !== fs.readlinkSync(b)) throw new Error(`联结不一致：${a}`);
    } else if (st.isDirectory()) verifyCopy(a, b);
    else if (st.size !== dt.size || hashFile(a) !== hashFile(b)) throw new Error(`文件校验不一致：${a}`);
  }
}

function migrateOne(m) {
  if (!fs.existsSync(m.src)) {
    out(`- ${m.name}: 源不存在，跳过`);
    return true;
  }
  if (isJunction(m.src)) {
    out(`- ${m.name}: 已是联结，跳过`);
    return true;
  }
  const before = dirSize(m.src);
  out(`- ${m.name}: 搬 ${mb(before.total)} / ${before.files} 个文件`);
  fs.mkdirSync(path.dirname(m.dst), { recursive: true });
  // robocopy 保 ACL/时间戳；/MIR 让目标与源一致
  const rc = spawnSync("robocopy", [m.src, m.dst, "/MIR", "/SL", "/SJ", "/COPY:DAT", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 3600000,
  });
  if (rc.status > 7) {
    out(`  ✗ robocopy 失败（exit ${rc.status}）`);
    return false;
  }
  const after = dirSize(m.dst);
  out(`  复制完成：${mb(after.total)} / ${after.files} 个文件`);
  try { verifyCopy(m.src, m.dst); }
  catch (e) { out(`  ✗ ${e.message}；保留源目录`); return false; }
  // 先保留源目录，再建联结；建联结失败立即恢复，绝不先删源。
  const backup = `${m.src}.migration-original`;
  if (fs.existsSync(backup)) { out(`  ✗ 原目录备份已存在：${backup}`); return false; }
  try {
    fs.renameSync(m.src, backup);
    fs.symlinkSync(path.resolve(m.dst), m.src, "junction");
  } catch (e) {
    if (!fs.existsSync(m.src) && fs.existsSync(backup)) fs.renameSync(backup, m.src);
    out(`  ✗ 切换失败，原数据已保留：${e.message}`);
    return false;
  }
  out(`  原数据备份：${backup}（验证运行后再转存到 E 盘）`);
  out(`  ✓ 联结已建：${m.src} → ${m.dst}`);
  return true;
}

function apply() {
  if (!isAdmin()) {
    out("需要管理员权限。用管理员 PowerShell 重跑：");
    out(`  node "${path.join(import.meta.dirname, "migrate-claude-to-e.mjs")}" --apply`);
    process.exitCode = 2;
    return;
  }
  plan();
  out("");
  stopApps();
  let ok = 0;
  for (const m of MOVES) if (migrateOne(m)) ok++;
  out("");
  out(`完成 ${ok}/${MOVES.length}`);
  if (has("--appx")) return appxMove();
  out("MSIX 包未动。要把它也搬到 E 盘，加 --appx 再跑一次（Appx 只认 E:\\WindowsApps）。");
}

function appxMove() {
  out("");
  out("== MSIX 迁移 ==");
  let v = ps(`Get-AppxVolume -ErrorAction SilentlyContinue | Where-Object { $_.PackageStorePath -like 'E:*' } | Select-Object -ExpandProperty PackageStorePath`);
  if (!String(v.stdout).trim()) {
    out("注册 E 盘为 Appx 卷 …");
    const a = ps(`Add-AppxVolume -Path 'E:\\WindowsApps'`);
    out((a.stdout || a.stderr || "").trim());
    v = ps(`Get-AppxVolume -ErrorAction SilentlyContinue | Where-Object { $_.PackageStorePath -like 'E:*' } | Select-Object -ExpandProperty PackageStorePath`);
  }
  const store = String(v.stdout).trim().split(/\r?\n/)[0];
  if (!store) {
    out("✗ 没能注册 E 盘为 Appx 卷（可能需要开发者模式或系统策略允许）");
    return;
  }
  out(`E 卷：${store}`);
  const full = ps(`(Get-AppxPackage -Name 'Claude').PackageFullName`).stdout.trim();
  out(`包：${full}`);
  out("移动中（体积 777MB，可能需要一两分钟）…");
  const r = ps(`Move-AppxPackage -Package '${full}' -Volume (Get-AppxVolume -PackageStorePath '${store}') -ErrorAction Stop; 'moved'`);
  out((r.stdout || r.stderr || "").trim());
  const loc = ps(`(Get-AppxPackage -Name 'Claude').InstallLocation`).stdout.trim();
  out(`迁移后安装位置：${loc}`);
}

function verify() {
  out("== 联结校验 ==");
  for (const m of MOVES) {
    const exists = fs.existsSync(m.src);
    const junc = exists && isJunction(m.src);
    out(`${junc ? "✓" : exists ? "·" : "✗"} ${m.name}`);
    out(`    ${m.src}  ${junc ? "→ " + (fs.readlinkSync(m.src) || m.dst) : exists ? "（真实目录，未迁移）" : "（不存在）"}`);
  }
  const loc = ps(`(Get-AppxPackage -Name 'Claude').InstallLocation`).stdout.trim();
  out(`MSIX：${loc || "(未找到)"}`);
  const free = ps(`(Get-PSDrive C).Free; (Get-PSDrive E).Free`).stdout.trim().split(/\r?\n/);
  out(`C 剩余 ${mb(Number(free[0]))}  E 剩余 ${mb(Number(free[1]))}`);
}

function undo() {
  if (!isAdmin()) {
    out("需要管理员权限。");
    process.exitCode = 2;
    return;
  }
  stopApps();
  for (const m of MOVES) {
    if (!fs.existsSync(m.src) || !isJunction(m.src)) continue;
    out(`- 拆联结 ${m.src}`);
    try {
      fs.unlinkSync(m.src);
    } catch (e) {
      out(`  ✗ ${e.message}`);
      continue;
    }
    const rc = spawnSync("robocopy", [m.dst, m.src, "/MIR", "/SL", "/SJ", "/COPY:DAT", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3600000,
    });
    out(rc.status <= 7 ? "  ✓ 已搬回" : `  ✗ 搬回失败 exit ${rc.status}`);
  }
}

if (has("--plan")) plan();
else if (has("--verify")) verify();
else if (has("--undo")) undo();
else if (has("--apply")) apply();
else {
  out("用法：--plan | --apply [--appx] | --verify | --undo   [--dest <root>]");
}
