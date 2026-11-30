#!/usr/bin/env node
// claude-desktop-purge / bin/cdpurge-proxy.js
//
// 常驻代理进程（被 `cdpurge --proxy start` 以 detached 方式拉起）。
//   node bin/cdpurge-proxy.js [--port 15799] [--upstream http://127.0.0.1:15721]
//
// 上游默认取插件配置里记的 originalBaseUrl（首次 --proxy on 时自动记下），
// 没有就用 http://127.0.0.1:15721。

import fs from "node:fs";
import path from "node:path";
import { startProxy, DEFAULT_PORT, DEFAULT_UPSTREAM } from "../lib/proxy.js";

const HOME = path.join(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const get = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

function cfg() {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME, "config.json"), "utf8"));
  } catch {
    return {};
  }
}

const c = cfg();
const port = parseInt(get("--port", String(c.proxyPort ?? DEFAULT_PORT)), 10);
const upstream = get("--upstream", c.originalBaseUrl || DEFAULT_UPSTREAM);

const p = await startProxy({ port, upstream, home: HOME, capture: true, rewrite: true, log: true });
process.stdout.write(`[cdpurge-proxy] listening 127.0.0.1:${port} → ${upstream}\n`);
process.stdout.write(`[cdpurge-proxy] rules ${p.rulesPathUsed}\n`);

const stop = () => {
  process.stdout.write("[cdpurge-proxy] shutdown\n");
  p.server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);