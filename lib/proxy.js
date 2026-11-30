// claude-desktop-purge / lib/proxy.js
//
// L0 代理层：在 CLI 与上游之间改写**最终发出的 system prompt**。
//
// 为什么需要这一层：二进制补丁只能改「素材」，而实际发给 API 的 system 是运行时
// 由几十个片段拼出来、再按调用类型（主对话 / 子代理 / 标题生成）裁剪的。
// 补丁命中率受版本影响，而这一层看到的永远是**拼装完成的成品**，因此：
//   - 与 Claude Code 版本无关（升级后不用重新取锚点）；
//   - 能看见二进制里拼不出来的运行时拼接（运行时模板、条件分支、hook 注入）；
//   - 能一次性做三类动作：replace（改文本）/ drop（整段删除）/ add（追加）。
//
// 走法（本机实测）：CLI → 本代理(15799) → cc-switch(15721, 模型路由) → 上游。
// cc-switch 只做模型名映射，链式转发不影响它。
//
// 设计红线：
//   - 任何异常都退回「原始请求直通」，绝不能让会话因为代理报错而中断；
//   - 响应一律流式透传（SSE），不缓冲整包；
//   - 首次见到某版本的 prompt 就落盘到 prompts/，方便 diff 与写规则。

import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { URL } from "node:url";

export const DEFAULT_PORT = 15799;
export const DEFAULT_UPSTREAM = "http://127.0.0.1:15721";

// ---------------------------------------------------------------------------
// 规则：presets/proxy-rules.json
//   { "replace": [{ "label", "old", "new" }],
//     "drop":    [{ "label", "match" }],
//     "add":     [{ "label", "text", "position": "prepend"|"append" }] }
// ---------------------------------------------------------------------------

export function rulesPath(home) {
  return path.join(home, "presets", "proxy-rules.json");
}

export function loadRules(home) {
  for (const p of [path.join(home, "rules.json"), rulesPath(home)]) {
    try {
      const raw = JSON.parse(fs.readFileSync(p, "utf8"));
      return { path: p, rules: { replace: [], drop: [], add: [], ...raw } };
    } catch {
      /* 继续找 */
    }
  }
  return { path: null, rules: { replace: [], drop: [], add: [] } };
}

// ---------------------------------------------------------------------------
// system 字段归一化：可能是 string，也可能是 [{type:"text",text:"…"}, …]
// ---------------------------------------------------------------------------

function toBlocks(system) {
  if (system == null) return [];
  if (typeof system === "string") return [{ type: "text", text: system }];
  if (Array.isArray(system)) {
    return system.map((b) => (typeof b === "string" ? { type: "text", text: b } : { ...b }));
  }
  return [];
}

function fromBlocks(blocks, original) {
  if (typeof original === "string") return blocks.map((b) => b.text ?? "").join("\n\n");
  return blocks;
}

/** 对单个 text 块做 replace / drop */
function rewriteText(text, rules, stats) {
  let t = String(text ?? "");

  for (const r of rules.replace ?? []) {
    if (!r.old) continue;
    if (t.includes(r.old)) {
      const before = t.length;
      t = t.split(r.old).join(r.new ?? "");
      stats.push({ kind: "replace", label: r.label ?? r.old.slice(0, 40), bytes: t.length - before });
    }
  }

  for (const d of rules.drop ?? []) {
    if (!d.match) continue;
    const re = new RegExp(d.match, "gm");
    const hit = re.test(t);
    re.lastIndex = 0;
    if (hit) {
      const before = t.length;
      t = t.replace(re, "");
      stats.push({ kind: "drop", label: d.label ?? d.match.slice(0, 40), bytes: t.length - before });
    }
  }

  return t;
}

export function rewriteBody(body, rules) {
  const blocks = toBlocks(body.system);
  const stats = [];

  let out = blocks.map((b) => {
    if (typeof b.text !== "string") return b;
    return { ...b, text: rewriteText(b.text, rules, stats) };
  });

  // 丢掉被清空的块
  out = out.filter((b) => typeof b.text !== "string" || b.text.trim().length > 0);

  const prepend = (rules.add ?? []).filter((a) => (a.position ?? "prepend") === "prepend");
  const append = (rules.add ?? []).filter((a) => a.position === "append");

  const joined = out.map((b) => b.text ?? "").join("\n");
  for (const a of prepend) {
    if (a.text && !joined.includes(a.text.slice(0, 60))) {
      out.unshift({ type: "text", text: a.text });
      stats.push({ kind: "add", label: a.label ?? "prepend", bytes: a.text.length });
    }
  }
  for (const a of append) {
    if (a.text && !joined.includes(a.text.slice(0, 60))) {
      out.push({ type: "text", text: a.text });
      stats.push({ kind: "add", label: a.label ?? "append", bytes: a.text.length });
    }
  }

  body.system = fromBlocks(out, body.system);
  return { body, stats };
}

// ---------------------------------------------------------------------------
// prompt 捕获
// ---------------------------------------------------------------------------

function sha8(text) {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 8);
}

function capture(dir, body) {
  try {
    const blocks = toBlocks(body.system);
    const text = blocks.map((b) => b.text ?? "").join("\n\n");
    if (!text) return null;
    fs.mkdirSync(dir, { recursive: true });
    const model = String(body.model ?? "unknown").replace(/[^\w.-]/g, "_");
    const file = path.join(dir, `${model}_${sha8(text)}.json`);
    if (!fs.existsSync(file)) {
      fs.writeFileSync(
        file,
        `${JSON.stringify({ model: body.model, at: new Date().toISOString(), blocks }, null, 2)}\n`,
      );
      return file;
    }
    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 代理
// ---------------------------------------------------------------------------

function shouldRewrite(req, url) {
  if (req.method !== "POST") return false;
  // 只改主对话端点。count_tokens 之类要走原样，免得把 token 计数改歪。
  return /\/v1\/messages$/.test(url.pathname);
}

function pickHeaders(headers) {
  const out = { ...headers };
  delete out.host;
  delete out["content-length"];
  delete out["accept-encoding"]; // 避免上游压缩，省去解压
  return out;
}

/**
 * @param {{port?:number, upstream?:string, home?:string, capture?:boolean,
 *          log?:boolean, rewrite?:boolean, onLog?:(msg:string)=>void}} o
 */
export function createProxy({
  port = DEFAULT_PORT,
  upstream = DEFAULT_UPSTREAM,
  home = path.join(import.meta.dirname, ".."),
  capture: doCapture = true,
  log = true,
  rewrite = true,
} = {}) {
  const stats = { requests: 0, rewritten: 0, captured: [], errors: 0, lastAt: null };
  const { rules } = loadRules(home);
  const promptsDir = path.join(home, "prompts");
  const logFile = path.join(home, "proxy.log");

  const writeLog = (line) => {
    if (!log) return;
    const s = `[${new Date().toISOString()}] ${line}\n`;
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, s);
    } catch {
      /* 日志失败不影响代理 */
    }
  };

  const up = new URL(upstream);
  const lib = up.protocol === "https:" ? https : http;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);

    // 健康检查
    if (url.pathname === "/cdpurge/health") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      return res.end(
        JSON.stringify({
          ok: true,
          port,
          upstream,
          rules: rulesPath(home),
          counts: { replace: rules.replace?.length ?? 0, drop: rules.drop?.length ?? 0, add: rules.add?.length ?? 0 },
          stats: { ...stats, captured: stats.captured.length },
        }),
      );
    }

    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("error", () => {
      try {
        res.writeHead(400);
        res.end();
      } catch {
        /* ignore */
      }
    });
    req.on("end", () => {
      stats.requests += 1;
      stats.lastAt = new Date().toISOString();
      let payload = Buffer.concat(chunks);

      if (shouldRewrite(req, url) && payload.length) {
        let body = null;
        try {
          body = JSON.parse(payload.toString("utf8"));
        } catch {
          body = null;
        }
        if (body) {
          if (doCapture) {
            const f = capture(promptsDir, body);
            if (f) {
              stats.captured.push(f);
              writeLog(`captured ${path.basename(f)} (system bytes=${JSON.stringify(body.system ?? "").length})`);
            }
          }
          if (rewrite) {
            try {
              const before = JSON.stringify(body.system ?? "").length;
              const r = rewriteBody(body, rules);
              const after = JSON.stringify(r.body.system ?? "").length;
              if (r.stats.length) {
                stats.rewritten += 1;
                writeLog(
                  `rewrite ${url.pathname} system ${before}→${after}B  ` +
                    r.stats.map((s) => `${s.kind}:${s.label}`).join(", "),
                );
              }
              payload = Buffer.from(JSON.stringify(r.body), "utf8");
            } catch (e) {
              writeLog(`rewrite failed, forwarding original: ${e?.message || e}`);
            }
          }
        }
      }

      const headers = pickHeaders(req.headers);
      headers["content-length"] = Buffer.byteLength(payload);

      const opts = {
        protocol: up.protocol,
        hostname: up.hostname,
        port: up.port || (up.protocol === "https:" ? 443 : 80),
        method: req.method,
        path: `${up.pathname.replace(/\/$/, "")}${url.pathname}${url.search}`,
        headers,
      };

      const upReq = lib.request(opts, (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      });

      upReq.on("error", (e) => {
        stats.errors += 1;
        writeLog(`upstream error ${opts.path}: ${e?.message || e}`);
        try {
          if (!res.headersSent) {
            res.writeHead(502, { "content-type": "application/json" });
            res.end(JSON.stringify({ type: "error", error: { type: "proxy_error", message: String(e?.message || e) } }));
          } else {
            res.end();
          }
        } catch {
          /* ignore */
        }
      });

      upReq.end(payload);
    });
  });

  return { server, stats, port, upstream, rulesPathUsed: rulesPath(home) };
}

export async function startProxy(opts = {}) {
  const { port = DEFAULT_PORT } = opts;
  const p = createProxy({ ...opts, port });
  await new Promise((resolve, reject) => {
    p.server.once("error", reject);
    p.server.listen(port, "127.0.0.1", resolve);
  });
  return p;
}

/** 端口是否已有本代理在监听 */
export async function probe(port = DEFAULT_PORT, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port, path: "/cdpurge/health", timeout: timeoutMs },
      (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(d));
          } catch {
            resolve({ ok: false, reason: "not-json" });
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, reason: "timeout" });
    });
    req.on("error", (e) => resolve({ ok: false, reason: e?.code || String(e?.message || e) }));
  });
}

export { toBlocks, fromBlocks, rewriteText };

// ---------------------------------------------------------------------------
// settings.env.ANTHROPIC_BASE_URL 切换（带备份，可逆）
// ---------------------------------------------------------------------------

export function baseUrlFile(env = process.env) {
  const home = env.USERPROFILE || env.HOME || "";
  const dir = env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, ".claude");
  return path.join(dir, "settings.json");
}

export function readBaseUrl(env = process.env) {
  try {
    const s = JSON.parse(fs.readFileSync(baseUrlFile(env), "utf8"));
    return s?.env?.ANTHROPIC_BASE_URL ?? null;
  } catch {
    return null;
  }
}

/** 改 settings.json 里的 ANTHROPIC_BASE_URL；返回 {ok, before, after, backup} */
export function setBaseUrl(url, env = process.env) {
  const file = baseUrlFile(env);
  const raw = fs.readFileSync(file, "utf8");
  const s = JSON.parse(raw);
  const before = s?.env?.ANTHROPIC_BASE_URL ?? null;
  const backup = `${file}.cdpurge-baseurl.bak`;
  if (!fs.existsSync(backup)) fs.writeFileSync(backup, raw);
  if (!s.env || typeof s.env !== "object") s.env = {};
  s.env.ANTHROPIC_BASE_URL = url;
  const tmp = `${file}.tmp-baseurl`;
  fs.writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return { ok: true, before, after: url, backup, file };
}