// D:\Code\claude-desktop-purge\_t\patch-default-messages.cjs
// 把 ion-dist.asar 所有 JS 里的 react-intl defaultMessage 替换为中文。
//   映射来源：ion en-US.json(49012 中文) + dynamic(51) + frame-shell zh(2285) + app 合并 zh(50832)
//   规则：映射里有该 id 且中文 → 替换；否则保留原值（品牌词/未翻条目/纯占位符）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const asar = 'E:/apps/Claude/app-18.19841.1/resources/ion-dist.asar';
const work = 'E:/apps/Claude/localization/dm-patch';
fs.mkdirSync(work, { recursive: true });

// 1) 组装 id → 中文 映射
function readJson(file, inner) {
  const b = fs.readFileSync(file);
  const jl = b.readUInt32LE(12), ds = 16 + jl + (4 - jl % 4) % 4;
  const h = JSON.parse(b.subarray(16, 16 + jl));
  let n = h;
  for (const seg of inner.split('/')) n = n.files[seg];
  return JSON.parse(b.subarray(ds + Number(n.offset), ds + Number(n.offset) + Number(n.size)).toString('utf8'));
}
const zh = readJson(asar, 'i18n/zh-Hans.json');
const dyn = readJson(asar, 'i18n/dynamic/zh-Hans.json');
const fsZh = readJson(asar, 'i18n/frame-shell/zh-Hans.json');
const appZh = JSON.parse(fs.readFileSync('E:/apps/Claude/localization/app-zh-merge/zh-Hans.json', 'utf8'));
const translated = JSON.parse(fs.readFileSync('E:/apps/Claude/localization/ui-strings/translated-web.json', 'utf8'));
const M = new Map();
for (const src of [zh, dyn, fsZh, appZh, translated]) for (const [k, v] of Object.entries(src)) if (typeof v === 'string' && /[\u4e00-\u9fff]/.test(v) && !M.has(k)) M.set(k, v);
console.log('映射键数', M.size);

// 2) 转义中文为 JS 字符串字面量内部文本（JSON.stringify 的转义规则一致）
const esc = s => JSON.stringify(s).slice(1, -1);

// 3) 正则
const idFirst = /\{id:"((?:[^"\\]|\\.)*)",(description:"(?:[^"\\]|\\.)*",)?defaultMessage:"((?:[^"\\]|\\.)*)"\}/g;
const dmFirst = /\{defaultMessage:"((?:[^"\\]|\\.)*)",id:"((?:[^"\\]|\\.)*)"(,description:"(?:[^"\\]|\\.)*")?\}/g;

let replaced = 0, kept = 0;
const replaceIn = content => content
  .replace(idFirst, (m, id, desc, dm) => {
    const zh = M.get(id);
    if (zh === undefined || zh === dm) return m;
    replaced++;
    return `{id:"${id}",${desc ?? ''}defaultMessage:"${esc(zh)}"}`;
  })
  .replace(dmFirst, (m, dm, id, desc) => {
    const zh = M.get(id);
    if (zh === undefined || zh === dm) return m;
    replaced++;
    return `{defaultMessage:"${esc(zh)}",id:"${id}"${desc ?? ''}}`;
  });

// 4) 遍历替换
const b = fs.readFileSync(asar);
const jl = b.readUInt32LE(12), ds = 16 + jl + (4 - jl % 4) % 4;
const h = JSON.parse(b.subarray(16, 16 + jl));
const map = {};
let touched = 0;
(function walk(n, p = '') {
  for (const [k, v] of Object.entries(n.files || {})) {
    const q = p ? p + '/' + k : k;
    if (v.files) { walk(v, q); continue; }
    if (v.unpacked || v.link || !q.endsWith('.js')) continue;
    const size = Number(v.size);
    if (size > 60 * 1024 * 1024) continue;
    const before = replaced + kept;
    const content = b.subarray(ds + Number(v.offset), ds + Number(v.offset) + size).toString('utf8');
    const after = replaceIn(content);
    if (after !== content) {
      const tmp = path.join(work, path.basename(q));
      fs.writeFileSync(tmp, after);
      map[q] = tmp.replace(/\\/g, '/');
      touched++;
    }
  }
})(h);
console.log(`替换 ${replaced} 条 defaultMessage，改动 ${touched} 个文件`);

// 5) 打包部署
const mapPath = path.join(work, 'map.json');
fs.writeFileSync(mapPath, JSON.stringify(map, null, 1));
const out = path.join(work, 'ion-dist.zh4.asar');
const r = spawnSync('node', ['D:/Code/claude-desktop-purge/tools/asar-patch.mjs', asar, out, mapPath], { encoding: 'utf8' });
console.log(r.stdout);
if (r.status !== 0) throw new Error(r.stderr || 'asar-patch failed');
fs.copyFileSync(out, asar);
console.log('已部署', asar, fs.statSync(asar).size, 'B');
