#!/usr/bin/env node
// claude-desktop-purge / tools/install-magpie-plugin.mjs
//
// 把仓库里的 plugin 目录（magpie-purge-cdp 插件包）装进 Magpie 并设为当前破甲插件。
//
// 为什么需要它：Magpie 的插件按「包」加载，装好后要同时满足三件事才真正生效——
//   1. 包被 magpie 登记并 on（magpie plugin add / on）
//   2. 包内 magpie.options.mode / persona 有默认值（否则页面没选过就不注入）
//   3. 网关的 system 改写由 hooks.js + middleware.js 执行（包内自带，无需另配）
//
// 用法：
//   node tools/install-magpie-plugin.mjs            同步插件目录 + 装进 magpie + on
//   node tools/install-magpie-plugin.mjs --check    只检查，不改
//   node tools/install-magpie-plugin.mjs --off      停用本插件（原 magpie-purge 不动）
//   node tools/install-magpie-plugin.mjs --remove   从 magpie 移除登记
//   node tools/install-magpie-plugin.mjs --from-zip <zip> [--dest <dir>]
//                                                   先解压再装（**zip 不能直接 add**）
//
// 为什么强调 zip：`magpie plugin add foo.zip` 会把 zip 当成插件目录去 import，
// 得到的是 `Error: exports no OpenCode plugin function`（host 里 entries() 把它当单文件）。
// 必须解压成目录再 add。
//
// 幂等：重复跑只会重新同步文件与重新 on。

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HERE = path.join(import.meta.dirname, "..");
const MAGPIE = process.env.CDP_MAGPIE_EXE || "E:\\apps\\magpie\\magpie.exe";
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const out = (s = "") => process.stdout.write(`${s}\n`);

/** 从 zip 解压出的目录安装；返回包目录 */
function prepareFromZip(zip) {
  const abs = path.resolve(zip);
  if (!fs.existsSync(abs)) throw new Error(`zip 不存在：${abs}`);
  const dest = path.resolve(val("--dest", path.join(path.dirname(abs), "magpie-purge-cdp")));
  out(`解压：${abs}`);
  out(`  到：${dest}`);
  fs.rmSync(dest, { recursive: true, force: true });
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${abs}' -DestinationPath '${path.dirname(dest)}' -Force`],
    { encoding: "utf8", windowsHide: true, timeout: 180000 },
  );
  if (r.status !== 0) throw new Error(`解压失败：${r.stderr || r.stdout}`);
  if (!fs.existsSync(path.join(dest, "package.json"))) throw new Error(`解压后找不到 package.json：${dest}`);
  return dest;
}

const SRC = has("--from-zip") ? prepareFromZip(val("--from-zip")) : path.join(HERE, "plugin");

function run(args) {
  const r = spawnSync(MAGPIE, args, { encoding: "utf8", windowsHide: true, timeout: 180000 });
  return { ok: r.status === 0, status: r.status, stdout: (r.stdout || "").trim(), stderr: (r.stderr || "").trim() };
}

/** 已登记的 spec：本地路径插件登记的是目录本身，不是包名，两种都要认 */
function findInstalled() {
  const r = run(["plugin", "list", "--json"]);
  if (!r.ok) return null;
  try {
    const j = JSON.parse(r.stdout);
    const loaded = (j.loaded || []).map((x) => String(x.spec));
    const norm = (s) => path.resolve(s).toLowerCase();
    return (
      loaded.find((s) => norm(s) === norm(SRC)) ??
      loaded.find((s) => s.includes("magpie-purge-cdp")) ??
      null
    );
  } catch {
    return null;
  }
}

/** 仓库 plugin/ → 插件包目录（就地加载，不复制到 magpie 的 install-cache） */
function ensurePackage() {
  const pkgJson = path.join(SRC, "package.json");
  if (!fs.existsSync(pkgJson)) throw new Error(`缺插件清单：${pkgJson}`);
  const j = JSON.parse(fs.readFileSync(pkgJson, "utf8"));
  if (!j.magpie?.hooks || !j.magpie?.middleware) throw new Error("package.json 的 magpie 字段不完整");
  return { dir: SRC, name: j.name, version: j.version, options: j.magpie.options };
}

function main() {
  if (!fs.existsSync(MAGPIE)) {
    out(`找不到 Magpie：${MAGPIE}`);
    process.exitCode = 1;
    return;
  }
  const pkg = ensurePackage();
  out(`插件包：${pkg.dir}  ${pkg.name}@${pkg.version}`);
  out(`默认 options：mode=${pkg.options?.mode || "(空)"} persona=${pkg.options?.persona || "(空)"}`);

  const installed = findInstalled();
  out(`magpie 已登记：${installed ?? "否"}`);

  if (has("--check")) {
    const okMode = !!pkg.options?.mode;
    const okPersona = !!pkg.options?.persona;
    out(`默认 mode 已设：${okMode ? "是" : "否"}   默认 persona 已设：${okPersona ? "是" : "否"}`);
    out(`已登记并 on：${installed ? "是" : "否"}`);
    process.exitCode = installed && okMode && okPersona ? 0 : 1;
    return;
  }

  if (has("--remove")) {
    const r = run(["plugin", "rm", installed || pkg.dir]);
    out(r.stdout || r.stderr);
    return;
  }

  if (has("--off")) {
    const r = run(["plugin", "off", installed || pkg.dir]);
    out(r.stdout || r.stderr);
    return;
  }

  if (!installed) {
    const r = run(["plugin", "add", pkg.dir]);
    out(r.stdout || r.stderr);
    if (!r.ok) {
      process.exitCode = 1;
      return;
    }
  } else {
    // 已装：off → on 让 magpie 重新读 package.json（改了 options 必须重载）
    run(["plugin", "off", installed]);
    const r = run(["plugin", "on", installed]);
    out(r.stdout || r.stderr);
  }

  const list = run(["plugin", "list", "--json"]);
  if (list.ok) {
    try {
      const j = JSON.parse(list.stdout);
      const mine = (j.loaded || []).find((x) => String(x.spec).includes("magpie-purge-cdp"));
      out("");
      out(`已加载：${mine ? mine.spec : "（未出现在 loaded 里，检查 magpie 日志）"}`);
    } catch {
      /* 忽略 */
    }
  }

  out("");
  out("生效方式：Magpie 里发下一条消息即走改写（hooks 每请求执行）。");
  out("页面上可在「破甲&注入」里换人设/模式；命令行改默认值：改 plugin/package.json 的 magpie.options 后重跑本脚本。");
}

main();
