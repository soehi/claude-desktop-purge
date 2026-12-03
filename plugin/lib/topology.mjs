// 安全读取本机 magpie 路由拓扑（groups / providers）及持久化近期路由命中轨迹。
//
// 严格白名单约束：绝不读取或透传任何 apiKey / token / secret / baseUrl / email / headers，
// 也绝不在 routing-trace.json 里写入 prompt 正文。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const readJsonSafe = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

const cleanStr = (v, limit = 128) => (typeof v === 'string' ? v.trim().slice(0, limit) : '')

function allowProvider(p) {
  if (!p || typeof p !== 'object') return null
  const id = cleanStr(p.id)
  const name = cleanStr(p.name) || id
  const preset = cleanStr(p.preset || p.type)
  const disabled = Boolean(p.disabled || p.off)
  const rawModels = Array.isArray(p.models) ? p.models : p.model ? [p.model] : []
  const models = []
  for (const m of rawModels.slice(0, 64)) {
    if (typeof m === 'string' && m.trim()) {
      const mid = cleanStr(m)
      models.push({ id: mid, name: mid })
    } else if (m && typeof m === 'object') {
      const mid = cleanStr(m.id || m.name)
      if (mid) models.push({ id: mid, name: cleanStr(m.name) || mid })
    }
  }
  if (!id && !name) return null
  return { id: id || name, name, preset, disabled, models }
}

function allowMember(m) {
  if (typeof m === 'string') {
    const raw = cleanStr(m, 192)
    if (!raw) return null
    const slash = raw.indexOf('/')
    const providerId = slash >= 0 ? raw.slice(0, slash).trim() : raw
    const model = slash >= 0 ? raw.slice(slash + 1).trim() : ''
    if (!providerId && !model) return null
    return { providerId, model, disabled: false, weight: 1 }
  }
  if (!m || typeof m !== 'object') return null
  const providerId = cleanStr(m.providerId || m.provider || m.id)
  const model = cleanStr(m.model)
  if (!providerId && !model) return null
  return {
    providerId,
    model,
    disabled: Boolean(m.disabled || m.off),
    weight: Number.isFinite(Number(m.weight)) ? Number(m.weight) : 1,
  }
}

function allowGroup(g) {
  if (!g || typeof g !== 'object') return null
  const id = cleanStr(g.id)
  const ref = cleanStr(g.ref) || (id ? `group/${id}` : '')
  const name = cleanStr(g.name) || id || ref
  const routing = cleanStr(g.routing || g.strategy || 'round_robin')
  const note = cleanStr(g.note || g.description, 240)
  const rawMembers = Array.isArray(g.members) ? g.members : Array.isArray(g.accounts) ? g.accounts : []
  const members = rawMembers.slice(0, 64).map(allowMember).filter(Boolean)
  if (!id && !ref) return null
  return { id: id || ref.replace(/^group\//, ''), ref, name, routing, note, members }
}

/**
 * sanitizeTopology 把 providers.json 原始结构收敛成不含密钥的精简拓扑。
 */
export function sanitizeTopology(raw, source = '') {
  const data = raw && typeof raw === 'object' ? raw : {}
  const providers = Array.isArray(data.providers) ? data.providers.slice(0, 128).map(allowProvider).filter(Boolean) : []
  const groups = Array.isArray(data.groups) ? data.groups.slice(0, 64).map(allowGroup).filter(Boolean) : []
  return {
    available: providers.length > 0 || groups.length > 0,
    source: source ? 'providers.json' : '',
    groups,
    providers,
  }
}

/**
 * readMagpieTopology 从本机 magpie 配置目录读取非敏感的组/供应商结构。
 */
export function readMagpieTopology(env = process.env) {
  const dirs = []
  const explicit = cleanStr(env?.MAGPIE_CONFIG_DIR, 512)
  if (explicit) dirs.push(explicit)
  const xdg = cleanStr(env?.XDG_CONFIG_HOME, 512)
  if (xdg) dirs.push(join(xdg, 'magpie'))
  // 便携模式（如 FISH Dock）里，插件宿主工作目录就是 magpie 的数据目录
  if (env === process.env) dirs.push(process.cwd())
  dirs.push(join(homedir(), '.config', 'magpie'))

  for (const dir of dirs) {
    const file = join(dir, 'providers.json')
    if (!existsSync(file)) continue
    const raw = readJsonSafe(file, null)
    if (!raw || typeof raw !== 'object') continue
    return sanitizeTopology(raw, file)
  }
  return { available: false, source: '', groups: [], providers: [] }
}

const tracePath = (p) => p?.routingTraceFile || (p?.stateDir ? join(p.stateDir, 'routing-trace.json') : '')

export function loadRoutingTrace(p) {
  const file = tracePath(p)
  if (!file) return { events: [] }
  const data = readJsonSafe(file, null)
  const events = Array.isArray(data?.events) ? data.events.slice(0, 20) : []
  return { events }
}

export function appendRoutingTrace(p, event, max = 20) {
  const file = tracePath(p)
  if (!file || !event || typeof event !== 'object') return []
  const current = loadRoutingTrace(p).events
  const entry = {
    id: cleanStr(event.id, 64) || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    at: Number(event.at) || Date.now(),
    agent: cleanStr(event.agent, 64),
    model: cleanStr(event.model, 128),
    groupId: cleanStr(event.groupId, 64),
    providerId: cleanStr(event.providerId, 64),
    providerName: cleanStr(event.providerName, 64),
    account: cleanStr(event.account, 64),
    action: cleanStr(event.action, 24),
    matchedKey: cleanStr(event.matchedKey, 160),
    reason: cleanStr(event.reason, 64),
    mode: cleanStr(event.mode, 16),
    persona: cleanStr(event.persona, 64),
    chars: Number(event.chars) || 0,
  }
  const next = [entry, ...current].slice(0, max)
  try {
    mkdirSync(p.stateDir, { recursive: true })
    writeFileSync(file, `${JSON.stringify({ events: next }, null, 2)}\n`, 'utf8')
  } catch {
    /* 轨迹落盘失败不阻断网关 */
  }
  return next
}
