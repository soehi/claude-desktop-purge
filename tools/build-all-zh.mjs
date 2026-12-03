// D:\Code\claude-desktop-purge\_t\build-all-zh.mjs
// 把 asar 里 resources/i18n/ 下的**每一个**语言文件都换成中文：
//   键集 = 该语言自己的键（保证不丢键）
//   值   = zh-Hans 的中文；zh-Hans 缺 → en-US；再缺 → 保留原值
// zh-Hans 本身不动（它已经是中文）。
// 用法: node _t/build-all-zh.mjs <app.asar> <outDir>
import fs from "node:fs";
import path from "node:path";

const [asarPath, outDir] = process.argv.slice(2);
const full = fs.readFileSync(asarPath);
const jsonLen = full.readUInt32LE(12);
const pad = (4 - (jsonLen % 4)) % 4;
const header = JSON.parse(full.subarray(16, 16 + jsonLen).toString("utf8"));
const dataStart = 16 + jsonLen + pad;

// 收集 resources/i18n/*.json
const files = [];
(function walk(node, prefix) {
  for (const [name, v] of Object.entries(node.files || {})) {
    const p = prefix ? `${prefix}/${name}` : name;
    if (v.files) walk(v, p);
    else if (/^resources\/i18n\/[^/]+\.json$/.test(p)) files.push({ p, off: Number(v.offset), size: Number(v.size) });
  }
})(header, "");

const read = (e) => full.subarray(dataStart + e.off, dataStart + e.off + e.size).toString("utf8");
const find = (name) => files.find((e) => e.p === `resources/i18n/${name}.json`);

const zhRaw = read(find("zh-Hans"));
const zh = JSON.parse(zhRaw);
const en = JSON.parse(read(find("en-US")));

fs.mkdirSync(outDir, { recursive: true });
const map = {};
const report = [];

for (const e of files) {
  const name = path.basename(e.p, ".json");
  if (name === "zh-Hans") continue; // 已经是中文
  const src = JSON.parse(read(e));
  const out = {};
  let a = 0,
    b = 0,
    c = 0;
  for (const k of Object.keys(src)) {
    if (typeof zh[k] === "string") {
      out[k] = zh[k];
      a++;
    } else if (typeof en[k] === "string") {
      out[k] = en[k];
      b++;
    } else {
      out[k] = src[k];
      c++;
    }
  }
  const dest = path.join(outDir, `${name}.json`);
  fs.writeFileSync(dest, JSON.stringify(out));
  map[e.p] = dest.replace(/\\/g, "/");
  report.push({ name, keys: Object.keys(out).length, zh: a, en: b, keep: c, bytes: fs.statSync(dest).size });
}

fs.writeFileSync(path.join(outDir, "map.json"), JSON.stringify(map, null, 1));
console.log(`生成 ${report.length} 个中文语言包（zh-Hans 保持原样）`);
const widths = (s, n) => String(s).padEnd(n);
console.log(`${widths("locale", 10)}${widths("键", 6)}${widths("中文", 7)}${widths("英文回落", 9)}${widths("保留原文", 9)}字节`);
for (const r of report) {
  console.log(`${widths(r.name, 10)}${widths(r.keys, 6)}${widths(r.zh, 7)}${widths(r.en, 9)}${widths(r.keep, 9)}${r.bytes}`);
}
const total = report.reduce((s, r) => s + r.bytes, 0);
console.log(`合计 ${(total / 1024 / 1024).toFixed(2)} MB，map 写入 ${path.join(outDir, "map.json")}`);
