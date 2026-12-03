// D:\Code\claude-desktop-purge\_t\asar-patch.mjs
// 重写 asar：把指定内部路径的文件内容替换掉，并重排所有 offset。
// 用法: node _t/asar-patch.mjs <src.asar> <out.asar> <map.json>
//   map.json: { "resources/i18n/ja-JP.json": "C:/path/to/new.json", ... }
import fs from "node:fs";
import crypto from "node:crypto";

const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

/** 重算 electron asar 的 per-file integrity（算法 SHA256，按 blockSize 分块） */
function computeIntegrity(buf, blockSize = 4194304) {
  const blocks = [];
  for (let i = 0; i < buf.length; i += blockSize) blocks.push(sha256(buf.subarray(i, i + blockSize)));
  return { algorithm: "SHA256", hash: sha256(buf), blockSize, blocks };
}

const [src, out, mapPath] = process.argv.slice(2);
const map = JSON.parse(fs.readFileSync(mapPath, "utf8"));

const full = fs.readFileSync(src);

// --- 读头（实测规律：16 字节 = 4 个 uint32；见下）
const b0 = full.readUInt32LE(0);
const b4 = full.readUInt32LE(4);
const b8 = full.readUInt32LE(8);
const jsonLen = full.readUInt32LE(12);
if (b0 !== 4) throw new Error(`header 前缀异常 b0=${b0}`);
const pad0 = (4 - (jsonLen % 4)) % 4;
if (b8 !== 4 + jsonLen + pad0 || b4 !== 8 + jsonLen + pad0)
  throw new Error(`header 前缀规律不符 b4=${b4} b8=${b8} jsonLen=${jsonLen} pad=${pad0}`);
const header = JSON.parse(full.subarray(16, 16 + jsonLen).toString("utf8"));
const dataStart = 16 + jsonLen + pad0;

// --- 遍历收集所有实体文件（有 offset 的）
const entries = [];
function walk(node, prefix) {
  for (const [name, v] of Object.entries(node.files || {})) {
    const p = prefix ? `${prefix}/${name}` : name;
    if (v.files) walk(v, p);
    else if (v.link !== undefined) continue; // symlink 不计
    else if (v.unpacked) continue; // 数据在 app.asar.unpacked
    else entries.push({ path: p, node: v, offset: Number(v.offset), size: Number(v.size) });
  }
}
walk(header, "");
entries.sort((a, b) => a.offset - b.offset);

// --- 替换内容
const replaceBuf = new Map();
for (const [inner, file] of Object.entries(map)) {
  replaceBuf.set(inner, fs.readFileSync(file));
  if (!entries.some((e) => e.path === inner)) throw new Error(`asar 里没有该路径：${inner}`);
}

// --- 逐条重排（相同 (offset,size) 复用同一份数据，保留 asar 的共享语义）
const chunks = [];
let cursor = 0;
let changed = 0;
let shared = 0;
const seen = new Map(); // "off:size" -> newOffset
for (const e of entries) {
  const nb = replaceBuf.get(e.path);
  if (nb) {
    e.node.size = nb.length;
    e.node.offset = String(cursor);
    // integrity 必须跟着内容走，否则 Electron 的 asar integrity 校验会拒绝加载
    const bs = e.node.integrity?.blockSize || 4194304;
    e.node.integrity = computeIntegrity(nb, bs);
    chunks.push(nb);
    cursor += nb.length;
    changed++;
    continue;
  }
  const key = `${e.offset}:${e.size}`;
  if (seen.has(key)) {
    e.node.offset = String(seen.get(key));
    shared++;
    continue;
  }
  const orig = full.subarray(dataStart + e.offset, dataStart + e.offset + e.size);
  e.node.offset = String(cursor);
  seen.set(key, cursor);
  chunks.push(orig);
  cursor += e.size;
}

// --- 新头
const newHeaderBuf = Buffer.from(JSON.stringify(header), "utf8");
const njl = newHeaderBuf.length;
const padLen = (4 - (njl % 4)) % 4;
const b8v = 4 + njl + padLen;
const b4v = 4 + b8v;
const prefix = Buffer.alloc(16);
prefix.writeUInt32LE(4, 0);
prefix.writeUInt32LE(b4v, 4);
prefix.writeUInt32LE(b8v, 8);
prefix.writeUInt32LE(njl, 12);
const pad = Buffer.alloc(padLen);

fs.writeFileSync(out, Buffer.concat([prefix, newHeaderBuf, pad, ...chunks]));
const st = fs.statSync(out);
console.log(`写入 ${out}  ${st.size} B（原 ${full.length} B，Δ ${st.size - full.length}）`);
console.log(`替换 ${changed} 个文件，共 ${entries.length} 个实体文件`);
