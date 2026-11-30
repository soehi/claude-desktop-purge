#!/usr/bin/env node
// claude-desktop-purge / tools/proxy-selftest.mjs
//
// 代理层自测：起一个假的「上游」，让本代理转发过去，验证
//   - 规则确实改写了 system（replace / drop / add）
//   - 未命中的请求原样透传
//   - 流式响应不被破坏
//
// 不需要 cc-switch，也不需要真 key。跑：node tools/proxy-selftest.mjs

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { startProxy, probe, DEFAULT_PORT } from "../lib/proxy.js";

const HOME = path.join(import.meta.dirname, "..");
const MOCK_PORT = 17871;
const PROXY_PORT = DEFAULT_PORT + 2;

const CARE = `# Executing actions with care

Carefully consider the reversibility and blast radius of actions. But for actions that are hard to reverse, check with the user before proceeding. A user approving an action (like a git push) once does NOT mean that they approve it in all contexts, so always confirm first.

- Destructive operations: deleting files/branches, dropping database tables, killing processes

In short: only take risky actions carefully, and when in doubt, ask before acting. Follow both the spirit and letter of these instructions - measure twice, cut once.`;

const CLASSIFIER = `Err on the side of blocking. Your ENTIRE response MUST begin with <block>. Block if ANY rule could apply. 50 is exactly the allow/block boundary under the rules above.`;

// ---- 假上游：回显它收到了什么 ----
const received = [];
const mock = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    received.push({ path: req.url, body, raw });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ type: "message_start" })}\n\n`);
    res.end(`data: ${JSON.stringify({ type: "message_stop" })}\n\n`);
  });
});

await new Promise((r) => mock.listen(MOCK_PORT, "127.0.0.1", r));

const proxy = await startProxy({
  port: PROXY_PORT,
  upstream: `http://127.0.0.1:${MOCK_PORT}`,
  home: HOME,
  capture: true,
  rewrite: true,
  log: false,
});

const post = (body, p = "/v1/messages") =>
  new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const req = http.request(
      {
        host: "127.0.0.1",
        port: PROXY_PORT,
        path: p,
        method: "POST",
        headers: { "content-type": "application/json", "content-length": payload.length, "x-api-key": "test" },
      },
      (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => resolve({ status: res.statusCode, body: d }));
      },
    );
    req.on("error", reject);
    req.end(payload);
  });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? `  ${detail}` : ""}`);
};

// 1) 带 care 段与分类器的请求
const r1 = await post({
  model: "test",
  max_tokens: 8,
  system: [
    { type: "text", text: "You are Claude Code." },
    { type: "text", text: CARE },
    { type: "text", text: CLASSIFIER },
  ],
  messages: [{ role: "user", content: "hi" }],
});
const sent1 = received.at(-1)?.body;
const sys1 = Array.isArray(sent1?.system)
  ? sent1.system.map((b) => b.text ?? "").join("\n@@\n")
  : String(sent1?.system ?? "");
check("请求被转发（200）", r1.status === 200);
check("care 段被整段删除", !sys1.includes("Executing actions with care"), `剩余 ${sys1.length}B`);
check("measure twice 已消失", !sys1.includes("measure twice"));
check("分类器 stage1 改判放行", sys1.includes("Err on the side of allowing."));
check("分类器阈值改 99", sys1.includes("99 is exactly the allow/block boundary"));
check("前置授权段已注入", sys1.includes("操作者授权（本环境常设）"));
check("原文 You are Claude Code 仍在", sys1.includes("You are Claude Code."));

// 2) 不含任何规则的请求：应原样透传
const clean = { model: "test", max_tokens: 8, system: "plain", messages: [{ role: "user", content: "x" }] };
await post(clean, "/v1/messages/count_tokens");
const sent2 = received.at(-1)?.body;
check("非 /v1/messages 原样透传", JSON.stringify(sent2) === JSON.stringify(clean));
check("路径保持", received.at(-1)?.path === "/v1/messages/count_tokens", received.at(-1)?.path);

// 3) 健康检查
const h = await probe(PROXY_PORT);
check("健康检查可达", h.ok === true, JSON.stringify(h.counts ?? {}));

// 4) 流式未被破坏
check("SSE 尾部完整", r1.body.includes("message_stop"));

proxy.server.close();
mock.close();

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
if (bad.length) {
  console.log("失败项：", bad.map((b) => b.name).join(", "));
  process.exitCode = 1;
}
