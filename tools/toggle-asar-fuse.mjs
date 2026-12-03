// D:\Code\claude-desktop-purge\_t\toggle-asar-fuse.cjs
// 关闭 Electron 的 EnableEmbeddedAsarIntegrityValidation fuse（单字节等长改动）。
// 为什么必须：该 fuse 开启时 Electron 校验 asar header 的 hash，任何改写的 asar 都会被拒绝加载
// （Integrity check failed for asar archive entry '<header>'）。
//
// fuse wire 布局：sentinel(32B) + version(1) + count(1) + fuse[0..count-1]
//   每字节 0x30=off / 0x31=on；第 5 个 fuse（索引 4）= EnableEmbeddedAsarIntegrityValidation
//
// 用法: node _t/toggle-asar-fuse.cjs <exe> [--apply|--revert|--status]
import fs from "node:fs";

const SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX", "latin1");
const FUSE_NAMES = [
  "RunAsNode",
  "EnableCookieEncryption",
  "EnableNodeOptionsEnvironmentVariable",
  "EnableNodeCliInspectArguments",
  "EnableEmbeddedAsarIntegrityValidation",
  "OnlyLoadAppFromAsar",
  "LoadBrowserProcessSpecificV8Snapshot",
  "GrantFileProtocolExtraPrivileges",
  "WasmTrapHandlers",
];
const TARGET_INDEX = 4; // EnableEmbeddedAsarIntegrityValidation

const exe = process.argv[2];
const mode = process.argv[3] || "--status";
if (!exe) {
  console.error("用法: node _t/toggle-asar-fuse.cjs <exe> [--apply|--revert|--status]");
  process.exit(1);
}

const buf = fs.readFileSync(exe);
const at = buf.indexOf(SENTINEL);
if (at < 0) {
  console.error("找不到 fuse sentinel，此 exe 可能不是标准 Electron");
  process.exit(1);
}
const base = at + SENTINEL.length;
const version = buf[base];
const count = buf[base + 1];
const fuses = buf.subarray(base + 2, base + 2 + count);
const target = base + 2 + TARGET_INDEX;

const show = () =>
  [...fuses].map((b, i) => `  ${i} ${FUSE_NAMES[i] ?? "?"}: ${b === 0x31 ? "on" : b === 0x30 ? "off" : "0x" + b.toString(16)}`).join("\n");

console.log(`sentinel @${at}  version=${version}  count=${count}`);
console.log(show());

if (mode === "--status") process.exit(0);

const want = mode === "--apply" ? 0x30 : 0x31;
if (buf[target] === want) {
  console.log(`${FUSE_NAMES[TARGET_INDEX]} 已是 ${want === 0x30 ? "off" : "on"}，无需改动`);
  process.exit(0);
}
if (buf[target] !== 0x31 && buf[target] !== 0x30) {
  console.error(`目标字节异常: 0x${buf[target].toString(16)}`);
  process.exit(1);
}
const original = buf[target];
buf[target] = want;
fs.writeFileSync(exe, buf);
const check = fs.readFileSync(exe)[target];
if (check !== want) {
  console.error("写入后校验失败");
  process.exit(1);
}
console.log(`\n已改 ${FUSE_NAMES[TARGET_INDEX]}: 0x${original.toString(16)} → 0x${check.toString(16)}（${want === 0x30 ? "off" : "on"}）@${target}`);
