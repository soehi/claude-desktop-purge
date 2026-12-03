// 网关侧路由组成员条件注入中间件（moejs，禁止导入任何 node:* 模块）。
//
// 职责分界：
//   - hooks.js（gatewayHooks，Bun）负责读人设/技能文件与决定「当前请求是否要直接注入，或延迟到供应商阶段筛选」；
//   - middleware.js（moejs，每条上游 provider 重试前执行 onProvider）负责按命中到的具体上游
//     provider/model 决定这一跳要不要执行 rewrite，并剥离临时标记键 __magpie_purge_pending__。
//
// 失败一律 fail-open：任何非预期输入都原样放行，绝不破坏正常对话。

import { rewrite, supported } from './lib/rewrite.mjs'
import { PENDING_KEY, matchProviderTarget } from './lib/routing.mjs'

export function onRequest(body, ctx) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return
  if (!Object.prototype.hasOwnProperty.call(body, PENDING_KEY)) return

  const pending = body[PENDING_KEY]
  delete body[PENDING_KEY]

  if (pending && typeof pending === 'object' && pending.text && pending.mode) {
    if (ctx && typeof ctx === 'object') {
      if (!ctx.state || typeof ctx.state !== 'object') ctx.state = {}
      ctx.state.purgePending = {
        ...pending,
        protocol: pending.protocol || ctx.protocol || '',
      }
    }
  }
  return body
}

export function onProvider(body, ctx) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return
  let bodyPending = null
  let stripped = false
  if (Object.prototype.hasOwnProperty.call(body, PENDING_KEY)) {
    bodyPending = body[PENDING_KEY]
    delete body[PENDING_KEY]
    stripped = true
  }

  const pending = ctx?.state?.purgePending || bodyPending
  const proto = [ctx?.protocol, pending?.protocol, ctx?.provider?.protocol].find((p) => supported(p)) || ''
  if (!pending || typeof pending !== 'object' || !pending.text || !pending.mode || !proto) {
    return stripped ? body : undefined
  }

  const hit = matchProviderTarget(ctx?.provider, pending.targets)
  if (!hit) return stripped ? body : undefined

  rewrite(body, proto, pending.text, pending.mode)
  return body
}
