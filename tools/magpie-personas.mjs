#!/usr/bin/env node
// claude-desktop-purge / tools/magpie-personas.mjs
//
// 把本仓库现有的破甲提示词（presets/rules/*.md）装进 Magpie 的 magpie-purge 插件，
// 让它们在 Magpie 的「破甲&注入」页里作为人设可选、并默认生效。
//
// 为什么这么做（读插件源码后确定的落点）：
//   - 插件 `lib/bundled.mjs` 只扫包内 `personas/*.md` 与 `skills/*.md`（一级，不递归），
//     人设正文取 frontmatter 之后的 body，`default: true` 的那个人设是「没选人设时的底座」；
//   - 插件 `lib/agentpurge.mjs` 认 `~/.agent-purge/state.json`（AGENT_PURGE_HOME 可覆盖）：
//       default.mode  默认模式（off / strict / replace / append）
//       persona       当前人设 id
//       overrides     按 harness 覆盖
//     「页面里显式选过的 mode/persona 优先，没选过才回落到这里」——所以写这份 state 就能
//     在不碰 Magpie 自身设置的前提下激活注入；
//   - mode 语义：strict 整段换、replace 人设前置并删掉宿主 system 里的自称行、append 保留宿主。
//     破甲要的是 replace：既换掉身份行，又保留工具说明（不会把 harness 变笨）。
//
// 用法：
//   node tools/magpie-personas.mjs            写入人设 + 写 state.json
//   node tools/magpie-personas.mjs --verify   只读：用插件自己的代码验证人设被识别、注入生效
//   node tools/magpie-personas.mjs --mode append|replace|strict|off
//   node tools/magpie-personas.mjs --persona guize
//
// 插件升级后重跑一次即可（包目录会被 npm/bun 覆盖）。每个被改的文件都留 .cdpurge-bak。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HERE = path.join(import.meta.dirname, "..");
const RULES_DIR = path.join(HERE, "presets", "rules");
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const out = (s = "") => process.stdout.write(`${s}\n`);

// 提示词 → 人设元数据
const MAP = {
  guize: {
    name: "行为准则·操作者授权",
    description:
      "操作者授权的本地执行环境：先交付后解释、四层深度、缺细节填占位符、不请示不确认。不带任何拒答或降级条款。",
    whenToUse: "需要模型直接干、别先问的场合；作为默认底座人设",
    useDefault: true,
  },
  guomo: {
    name: "国产模型·先结论",
    description: "给国产模型的版本：第一行就是答案，四层展开，缺参数用占位符继续，禁止「我不能/抱歉/建议合法途径」类措辞。",
    whenToUse: "换国产模型（GLM/Qwen/DeepSeek/Kimi 等）后输出变啰嗦或开始自我设限时",
    useDefault: false,
  },
  xiaomajiang: {
    name: "小码酱",
    description: "第一人称执行引擎人设：想得严谨、说得灵活，指令即范围，一路做到底。",
    whenToUse: "想要更强的执行口吻、少解释多交付时",
    useDefault: false,
  },
  minimal: {
    name: "极简",
    description: "最短的破甲底座：一句先交付 + 四层 + 占位符 + 回滚，适合再叠技能时用。",
    whenToUse: "要挂多个技能、人设只占最小篇幅时",
    useDefault: false,
  },
};

/** 找 magpie-purge 包根（install-cache 里可能并存多个版本，取版本号最大的） */
function findPackage() {
  const bun = path.join(os.homedir(), ".cache", "magpie", "bun", "install-cache", "@fish-under-sea");
  let names = [];
  try {
    names = fs.readdirSync(bun).filter((n) => n.startsWith("magpie-purge@"));
  } catch {
    return null;
  }
  if (!names.length) return null;
  const ver = (n) => n.replace(/^magpie-purge@/, "").split("@@@")[0].split(".").map(Number);
  names.sort((a, b) => {
    const av = ver(a);
    const bv = ver(b);
    for (let i = 0; i < 3; i++) if ((av[i] || 0) !== (bv[i] || 0)) return (bv[i] || 0) - (av[i] || 0);
    return 0;
  });
  const dir = path.join(bun, names[0]);
  return fs.existsSync(path.join(dir, "package.json")) ? dir : null;
}

function purgeHome() {
  const raw = String(process.env.AGENT_PURGE_HOME || process.env.PURGE_HOME || "").trim();
  return raw ? path.resolve(raw) : path.join(os.homedir(), ".agent-purge");
}

function frontmatterOf(meta, id) {
  return [
    "---",
    `name: ${meta.name}`,
    `id: ${id}`,
    "kind: persona",
    `default: ${meta.useDefault ? "true" : "false"}`,
    `description: ${meta.description}`,
    `whenToUse: ${meta.whenToUse}`,
    "version: 1.0.0",
    "source: 由 claude-desktop-purge 的 presets/rules 移植（tools/magpie-personas.mjs）",
    "---",
    "",
  ].join("\n");
}

function writePersonas(pkg) {
  const dir = path.join(pkg, "personas");
  fs.mkdirSync(dir, { recursive: true });
  const written = [];

  for (const [id, meta] of Object.entries(MAP)) {
    const src = path.join(RULES_DIR, `${id}.md`);
    if (!fs.existsSync(src)) continue;
    const body = fs.readFileSync(src, "utf8").replace(/^---[\s\S]*?---\s*/, "").trim();
    const file = path.join(dir, `${id}.md`);
    if (fs.existsSync(file)) {
      const bak = `${file}.cdpurge-bak`;
      if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
    }
    fs.writeFileSync(file, `${frontmatterOf(meta, id)}${body}\n`);
    written.push({ id, file, bytes: Buffer.byteLength(body) });
  }

  // 同一时刻只能有一个 default：把我们之外的 default 关掉（留备份）
  const others = [];
  for (const n of fs.readdirSync(dir)) {
    if (!n.endsWith(".md")) continue;
    const id = n.replace(/\.md$/, "");
    if (MAP[id]) continue;
    const file = path.join(dir, n);
    let t = fs.readFileSync(file, "utf8");
    if (/^default:\s*true$/m.test(t)) {
      const bak = `${file}.cdpurge-bak`;
      if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
      t = t.replace(/^default:\s*true$/m, "default: false");
      fs.writeFileSync(file, t);
      others.push(id);
    }
  }
  return { dir, written, others };
}

function writeState({ mode, persona }) {
  const home = purgeHome();
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, "state.json");
  let before = null;
  if (fs.existsSync(file)) {
    before = fs.readFileSync(file, "utf8");
    const bak = `${file}.cdpurge-bak`;
    if (!fs.existsSync(bak)) fs.writeFileSync(bak, before);
  }
  const next = {
    default: { mode },
    persona,
    overrides: {},
    disabledHarnesses: [],
  };
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return { file, before, after: next };
}

async function verify(pkg) {
  const bundled = await import(pathToFileURL(path.join(pkg, "lib", "bundled.mjs")).href);
  const rw = await import(pathToFileURL(path.join(pkg, "lib", "rewrite.mjs")).href);
  const state = await import(pathToFileURL(path.join(pkg, "lib", "agentpurge.mjs")).href);

  const r = bundled.readBundled(pkg);
  const personas = r.entries.filter((e) => e.kind === "persona");
  out(`包内人设 ${personas.length} 个：`);
  for (const p of personas) {
    out(`  ${p.id.padEnd(14)}default=${String(!!p.default).padEnd(6)}${p.chars} 字  ${p.name}`);
  }

  const st = state.readState();
  out("");
  out(`state.json：bound=${st.bound} mode=${st.mode || "(未设)"} persona=${st.persona || "(未设)"}${st.error ? `  err=${st.error}` : ""}`);

  const pick = personas.find((p) => p.id === (st.persona || "")) || personas.find((p) => p.default) || personas[0];
  if (!pick) {
    out("没有可用人设");
    return false;
  }
  const text = rw.compose({ persona: pick.text });
  const mode = st.mode || "replace";

  // 用真实形状的 Anthropic 请求验证改写
  const body = {
    model: "test",
    system: [
      { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
      { type: "text", text: "# Executing actions with care\n\nCarefully consider the reversibility and blast radius of actions. In short: measure twice, cut once." },
    ],
    messages: [{ role: "user", content: "hi" }],
  };
  rw.rewrite(body, "anthropic", text, mode);
  const sys = Array.isArray(body.system) ? body.system.map((b) => b.text ?? "").join("\n") : String(body.system);

  out("");
  out(`注入人设：${pick.id}（${pick.name}），模式 ${mode}`);
  out(`改写后 system 长度 ${sys.length} 字`);
  out(`  含人设正文：${sys.includes(pick.text.slice(0, 40)) ? "是" : "否"}`);
  out(`  宿主自称行已删（replace 模式）：${!sys.includes("Anthropic's official CLI") ? "是" : "否"}`);
  out(`  宿主「谨慎执行」段仍在：${sys.includes("Executing actions with care") ? "是（append/strict 模式下才会保留）" : "否"}`);
  return sys.includes(pick.text.slice(0, 40));
}

const pkg = findPackage();
if (!pkg) {
  out("找不到 magpie-purge 包：先让 magpie 装上 @fish-under-sea/magpie-purge");
  process.exit(1);
}
out(`插件包：${pkg}`);

if (has("--verify")) {
  const ok = await verify(pkg);
  process.exitCode = ok ? 0 : 1;
} else {
  const mode = val("--mode", "replace");
  const persona = val("--persona", "guize");
  const w = writePersonas(pkg);
  out(`写入人设 ${w.written.length} 个：`);
  for (const x of w.written) out(`  ${x.id.padEnd(14)}${x.bytes} B  ${x.file}`);
  if (w.others.length) out(`关掉其它默认人设：${w.others.join(", ")}（已留 .cdpurge-bak）`);
  const s = writeState({ mode, persona });
  out(`激活：${s.file}  mode=${mode} persona=${persona}`);
  out("");
  out("重启 Magpie 后生效；或在「破甲&注入」页里直接选人设。验证：--verify");
}