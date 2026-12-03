// D:\Code\claude-desktop-purge\_t\patch-web-locale.cjs
// ion-dist.asar 的 4 处 locale 决策 patch（逐 needle 定位所在文件，替换后重打包）
//   A) 支持语言白名单 rU 首插 zh-Hans —— 系统中文 zh-CN 能匹配到（主码 zh → zh-Hans）
//   B) 主应用 cU()：无条件返回 zh-Hans（防服务端把 spa:locale 同步回 en-US）
//   C) frame-shell：locale 强制 zh-Hans（登录/外壳）
//   D) 附属 bundle（artifact pane / frame host）：locale 强制 zh-Hans
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const asar = 'E:/apps/Claude/app-18.19841.1/resources/ion-dist.asar';
const work = 'E:/apps/Claude/localization/web-locale-patch';

const PATCHES = [
  {
    id: 'A-whitelist',
    from: 'var rU=["en-US","de-DE","fr-FR","ko-KR","ja-JP","es-419","es-ES","it-IT","hi-IN","pt-BR","id-ID"]',
    to: 'var rU=["zh-Hans","en-US","de-DE","fr-FR","ko-KR","ja-JP","es-419","es-ES","it-IT","hi-IN","pt-BR","id-ID"]',
    applied: 'var rU=["zh-Hans","en-US","de-DE","fr-FR","ko-KR","ja-JP","es-419","es-ES","it-IT","hi-IN","pt-BR","id-ID"]',
  },
  {
    id: 'B-main-cU',
    from: 'function cU(){let e=null;try{e=localStorage.getItem("spa:locale")}catch{}if(!e)return iU(navigator.languages);let t=e.toLowerCase();for(let[e]of aU())if(e.toLowerCase()===t)return e;return iU([e])}',
    to: 'function cU(){return "zh-Hans"}',
    applied: 'function cU(){return "zh-Hans"}',
  },
  {
    id: 'C-frame-shell',
    from: 'v=b?d(b)||"en-US":f(navigator.languages||[],r.concat(u))||"en-US"',
    to: 'v="zh-Hans"',
    applied: 'v="zh-Hans"',
  },
  {
    id: 'D-host-bundle',
    from: 'Vy=Ly(zy,navigator.languages)',
    to: 'Vy="zh-Hans"',
    applied: 'Vy="zh-Hans"',
  },
  {
    id: 'E-bootstrap-locale',
    from: 'r=a.localeOverride??e.locale',
    to: 'r="zh-Hans"',
    applied: 'r="zh-Hans"',
  },
  {
    id: 'F-disable-locale-sync',
    // Xjt()：把服务端 bootstrap 的账户语言（en-US）写进 localeOverride，覆盖一切本地选择。
    // 禁用整个 effect：messages 用 bootstrap locale（en-US.json 已是全中文），不再被切回。
    from: 'function Xjt(){let e=ode()',
    to: 'function Xjt(){return;let e=ode()',
  },
];

fs.mkdirSync(work, { recursive: true });
const b = fs.readFileSync(asar);
const jl = b.readUInt32LE(12), ds = 16 + jl + (4 - jl % 4) % 4;
const h = JSON.parse(b.subarray(16, 16 + jl));

// 定位每个 needle 所在文件
const entries = [];
(function walk(n, p = '') {
  for (const [k, v] of Object.entries(n.files || {})) {
    const q = p ? p + '/' + k : k;
    if (v.files) walk(v, q);
    else if (!v.unpacked && !v.link && /\.(js|html)$/.test(q)) entries.push({ q, node: v });
  }
})(h);

const filePatches = new Map(); // innerPath -> [{from,to}]
for (const p of PATCHES) {
  const hit = entries.find(({ node }) => {
    const c = b.subarray(ds + Number(node.offset), ds + Number(node.offset) + Number(node.size));
    return c.indexOf(p.from) >= 0;
  });
  if (!hit) {
    // 已应用过的 patch：确认 applied 状态存在即跳过
    const done = p.applied && entries.some(({ node }) => {
      const c = b.subarray(ds + Number(node.offset), ds + Number(node.offset) + Number(node.size));
      return c.indexOf(p.applied) >= 0;
    });
    if (done) { console.log(`${p.id}  →  已应用，跳过`); continue; }
    throw new Error(`找不到 needle：${p.id}`);
  }
  console.log(`${p.id}  →  ${hit.q}`);
  const list = filePatches.get(hit.q) || [];
  list.push({ from: p.from, to: p.to });
  filePatches.set(hit.q, list);
}

// 提取 → 修改 → 写临时文件 → map
const map = {};
for (const [inner, patches] of filePatches) {
  const node = (() => { let n = h; for (const seg of inner.split('/')) n = n.files[seg]; return n; })();
  let content = b.subarray(ds + Number(node.offset), ds + Number(node.offset) + Number(node.size)).toString('utf8');
  for (const { from, to } of patches) {
    const count = content.split(from).length - 1;
    if (count !== 1) throw new Error(`${inner} 里 needle 出现 ${count} 次（预期 1）：${from.slice(0, 50)}`);
    content = content.replace(from, to);
  }
  const tmp = path.join(work, inner.split('/').pop());
  fs.writeFileSync(tmp, content);
  map[inner] = tmp.replace(/\\/g, '/');
  console.log(`patched ${inner} → ${tmp}`);
}

const mapPath = path.join(work, 'map.json');
fs.writeFileSync(mapPath, JSON.stringify(map, null, 1));
const outAsar = path.join(work, 'ion-dist.zh3.asar');
const r = spawnSync('node', ['D:/Code/claude-desktop-purge/tools/asar-patch.mjs', asar, outAsar, mapPath], { encoding: 'utf8' });
console.log(r.stdout);
if (r.status !== 0) throw new Error(r.stderr || 'asar-patch failed');

fs.copyFileSync(outAsar, asar);
console.log('已部署', asar, fs.statSync(asar).size, 'B');
