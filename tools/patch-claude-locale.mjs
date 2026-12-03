#!/usr/bin/env node
// claude-desktop-purge / tools/patch-claude-locale.mjs
//
// 把「日语语言包换成中文」的 app.asar 写回 Claude Desktop（MSIX）。
//
// 背景（读 asar 后确认的事实）：
//   - 主界面文案在 <app>/resources/app.asar 内的 resources/i18n/<locale>.json（1835 键）
//   - 登录/外壳界面另有一套 resources/frame/shell/i18n/frame-shell/<locale>.json（2285 键，无中文）
//   - asar 每个文件带 integrity（SHA256 + 4MB 分块），改内容必须同步重算，否则 Electron 拒绝加载
//   - 成品 app.asar 由 _t/build-ja-zh.mjs + _t/asar-patch.mjs 生成，已校验：
//       其它 1982 个文件字节不变、未引入新的 integrity 失败
//
// MSIX 目录属 TrustedInstaller，写入必须管理员。本脚本会：
//   备份原 asar → takeown/icacls → 复制 → 自检；--revert 恢复。
//
// 用法（管理员 PowerShell）：
//   node tools/patch-claude-locale.mjs --check
//   node tools/patch-claude-locale.mjs --apply  [--asar dist/app.zh-ja.asar]
//   node tools/patch-claude-locale.mjs --revert
//
// 提醒：MSIX 更新（Claude 升级）会覆盖 app.asar，届时重跑一次即可。

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HERE = path.join(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const out = (s = "") => process.stdout.write(`${s}\n`);

const BACKUP_DIR = path.join(os.homedir(), ".claude", "claude-desktop-purge", "backup");

function ps(cmd) {
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 300000,
  });
}

function isAdmin() {
  const r = ps(`([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)`);
  return String(r.stdout).trim().toLowerCase() === "true";
}

/** 找当前在用的 Claude Desktop app.asar（MSIX 优先，其次 Squirrel） */
function findAsar() {
  // MSIX：WindowsApps 目录普通用户列不出来，改用 Appx 注册信息拿 InstallLocation
  const r = ps(`(Get-AppxPackage -Name '*Claude*' | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation`);
  const loc = String(r.stdout || "").trim();
  if (loc) {
    const a = path.join(loc, "app", "resources", "app.asar");
    if (fs.existsSync(a)) return a;
  }
  const squirrel = path.join(process.env.LOCALAPPDATA || "", "AnthropicClaude");
  try {
    for (const d of fs.readdirSync(squirrel).filter((x) => /^app-/i.test(x)).sort().reverse()) {
      const a = path.join(squirrel, d, "resources", "app.asar");
      if (fs.existsSync(a)) return a;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function sha256File(f) {
  return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
}

function checkAsar(f) {
  const b = fs.readFileSync(f);
  const jl = b.readUInt32LE(12);
  const pad = (4 - (jl % 4)) % 4;
  const h = JSON.parse(b.subarray(16, 16 + jl).toString("utf8"));
  const ds = 16 + jl + pad;
  let total = 0,
    bad = 0;
  (function walk(n, p) {
    for (const [k, v] of Object.entries(n.files || {})) {
      const q = p ? `${p}/${k}` : k;
      if (v.files) {
        walk(v, q);
        continue;
      }
      if (!v.integrity) continue;
      total++;
      const c = b.subarray(ds + Number(v.offset), ds + Number(v.offset) + Number(v.size));
      if (crypto.createHash("sha256").update(c).digest("hex") !== v.integrity.hash) bad++;
    }
  })(h, "");
  // 目标文件是否为中文
  let zhOk = false;
  (function walk(n, p) {
    for (const [k, v] of Object.entries(n.files || {})) {
      const q = p ? `${p}/${k}` : k;
      if (v.files) {
        walk(v, q);
        continue;
      }
      if (q === "resources/i18n/ja-JP.json") {
        const c = b
          .subarray(ds + Number(v.offset), ds + Number(v.offset) + Number(v.size))
          .toString("utf8");
        zhOk = /[\u4e00-\u9fff]/.test(c) && !/[\u3040-\u30ff]/.test(c);
      }
    }
  })(h, "");
  return { total, bad, zhOk };
}

const target = findAsar();
if (!target) {
  out("找不到 Claude Desktop 的 app.asar");
  process.exitCode = 1;
  process.exit();
}
out(`目标 asar：${target}`);
out(`大小：${fs.statSync(target).size} B`);
out(`管理员：${isAdmin() ? "是" : "否"}`);

if (has("--check")) {
  const c = checkAsar(target);
  out(`integrity：${c.total} 个文件，失败 ${c.bad}`);
  out(`ja-JP 是否已是中文：${c.zhOk ? "是" : "否"}`);
  process.exitCode = 0;
} else if (has("--revert")) {
  const bak = path.join(BACKUP_DIR, "app.asar.orig");
  if (!fs.existsSync(bak)) {
    out(`没有备份：${bak}`);
    process.exitCode = 1;
    process.exit();
  }
  if (!isAdmin()) {
    out("需要管理员。请用管理员 PowerShell 重跑，或执行：");
    out(`  Start-Process powershell -Verb RunAs -ArgumentList '-NoExit','-Command','${bak} → ${target}'`);
    process.exitCode = 1;
    process.exit();
  }
  ps(`takeown /f "${target}"`);
  ps(`icacls "${target}" /grant "${process.env.USERNAME}:F"`);
  fs.copyFileSync(bak, target);
  out("已恢复备份");
  const c = checkAsar(target);
  out(`integrity：失败 ${c.bad}`);
} else if (has("--apply")) {
  const asar = path.resolve(val("--asar", path.join(HERE, "dist", "app.zh-ja.asar")));
  if (!fs.existsSync(asar)) {
    out(`找不到成品 asar：${asar}`);
    process.exitCode = 1;
    process.exit();
  }
  const c0 = checkAsar(asar);
  out(`成品自检：integrity 失败 ${c0.bad}（原包本来就有 6 个打包例外，属正常）；ja-JP 中文=${c0.zhOk ? "是" : "否"}`);
  if (!c0.zhOk) {
    out("成品里 ja-JP 不是中文，中止");
    process.exitCode = 1;
    process.exit();
  }
  if (!isAdmin()) {
    out("");
    out("需要管理员权限才能写 MSIX 目录。用管理员 PowerShell 重跑同一条命令即可：");
    out(`  node "${path.join(HERE, "tools", "patch-claude-locale.mjs")}" --apply`);
    process.exitCode = 2;
    process.exit();
  }
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const bak = path.join(BACKUP_DIR, "app.asar.orig");
  if (!fs.existsSync(bak)) {
    fs.writeFileSync(bak, fs.readFileSync(target));
    out(`已备份原 asar → ${bak}  (sha256 ${sha256File(bak).slice(0, 16)}…)`);
  } else {
    out(`已有备份，保留不动：${bak}`);
  }
  ps(`takeown /f "${target}"`);
  ps(`icacls "${target}" /grant "${process.env.USERNAME}:F"`);
  fs.copyFileSync(asar, target);
  const c1 = checkAsar(target);
  out(`写入完成：${fs.statSync(target).size} B，integrity 失败 ${c1.bad}，ja-JP 中文=${c1.zhOk ? "是" : "否"}`);
  out("重启 Claude 生效（完全退出托盘再开）。");
} else {
  out("用法：--check | --apply [--asar <path>] | --revert");
}
