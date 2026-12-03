// 浏览器侧与 lib/routing.mjs 对齐的路由判定纯函数（IIFE，挂到 globalThis.PurgeRoutingLogic）。
// tests/routing.test.mjs 会对比它和 lib/routing.mjs 的结论是否逐字一致。
;(function initPurgeRoutingLogic(root) {
  var PENDING_KEY = '__magpie_purge_pending__'
  var EFFORT_RE = /\s*\((?:minimal|low|medium|high|xhigh|max)\)\s*$/i
  var ALIAS_RE = /\s*\[[^\]\s]{1,16}\]\s*$/

  var AGENT_ALIASES = {
    claude: ['claude', 'claude-code', 'claudecode', 'claude code'],
    'claude-code': ['claude', 'claude-code', 'claudecode', 'claude code'],
    codex: ['codex', 'openai-codex', 'codex-cli'],
    opencode: ['opencode', 'open-code', 'open code'],
    dsh: ['dsh', 'deepseek-harness', 'deepseek harness'],
    zcode: ['zcode', 'z-code', 'z code'],
    'obsidian-memory': ['obsidian-memory', 'obsidian', 'obsidian 记忆 agent'],
    agy: ['agy', 'antigravity-cli', 'antigravity cli'],
    antigravity: ['antigravity'],
    workbuddy: ['workbuddy', 'workbuddy-ai'],
    qoder: ['qoder', 'qoder-cn'],
    cursor: ['cursor'],
    cline: ['cline'],
    windsurf: ['windsurf'],
    gemini: ['gemini', 'gemini-cli', 'gemini cli'],
  }

  function stripEffort(model) {
    return String(model == null ? '' : model)
      .trim()
      .replace(EFFORT_RE, '')
      .trim()
  }

  function stripAlias(model) {
    return String(model == null ? '' : model)
      .trim()
      .replace(ALIAS_RE, '')
      .trim()
  }

  function normalizeModel(model) {
    var s = String(model == null ? '' : model).trim()
    for (var i = 0; i < 4; i++) {
      var next = stripAlias(stripEffort(s))
      if (next === s) break
      s = next
    }
    return s
  }

  function agentKeys(raw) {
    var s = String(raw == null ? '' : raw).trim().toLowerCase()
    if (!s) return []
    var compact = s.replace(/[\s_]+/g, '-')
    var squashed = s.replace(/[\s_-]+/g, '')
    var set = {}
    set[s] = true
    set[compact] = true
    set[squashed] = true
    var keys = Object.keys(AGENT_ALIASES)
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i]
      var list = AGENT_ALIASES[k]
      if (k === s || k === compact || list.indexOf(s) >= 0 || list.indexOf(compact) >= 0) {
        set[k] = true
        for (var j = 0; j < list.length; j++) set[list[j]] = true
      }
    }
    return Object.keys(set)
  }

  function sameAgent(a, b) {
    var ka = agentKeys(a)
    if (!ka.length) return false
    var kb = agentKeys(b)
    for (var i = 0; i < ka.length; i++) {
      if (kb.indexOf(ka[i]) >= 0) return true
    }
    return false
  }

  function normTarget(t) {
    if (!t || typeof t !== 'object') return null
    var groupId = String(t.groupId || '').trim()
    var providerId = String(t.providerId || '').trim()
    var providerName = String(t.providerName || '').trim()
    var preset = String(t.preset || '').trim()
    var account = String(t.account || '').trim()
    var model = normalizeModel(t.model || '')
    var key =
      String(t.key || '').trim() ||
      [groupId || '*', providerId || providerName || preset || '*', account || '*', model || '*'].join('::')
    if (!providerId && !providerName && !model && !account) return null
    return {
      key: key,
      groupId: groupId,
      providerId: providerId,
      providerName: providerName,
      preset: preset,
      account: account,
      model: model,
    }
  }

  function cleanList(arr) {
    if (!Array.isArray(arr)) return []
    var out = []
    for (var i = 0; i < arr.length; i++) {
      if (typeof arr[i] === 'string' && arr[i].trim()) out.push(arr[i].trim())
    }
    return out
  }

  function normalizeRouting(raw, legacyAgents) {
    var r = raw && typeof raw === 'object' ? raw : {}
    var rawTargets = Array.isArray(r.targets) ? r.targets : []
    var targets = []
    for (var i = 0; i < rawTargets.length; i++) {
      var nt = normTarget(rawTargets[i])
      if (nt) targets.push(nt)
    }
    return {
      active: r.active === true,
      hubInject: Boolean(r.hubInject),
      skin: typeof r.skin === 'string' && r.skin.trim() ? r.skin.trim() : 'fish',
      agents: cleanList(r.agents),
      standbyAgents: cleanList(r.standbyAgents),
      hiddenAgents: cleanList(r.hiddenAgents),
      targets: targets,
      legacyAgents: cleanList(legacyAgents),
    }
  }

  function extractGroupId(model) {
    var s = String(model == null ? '' : model).trim()
    var m = s.match(/^group\/(.+)$/i)
    return m ? normalizeModel(m[1]) : ''
  }

  function modelMatches(providerModel, targetModel) {
    var pm = normalizeModel(providerModel).toLowerCase()
    var tm = normalizeModel(targetModel).toLowerCase()
    if (!tm) return true
    if (!pm) return false
    if (pm === tm) return true
    if (pm.endsWith('/' + tm) || tm.endsWith('/' + pm)) return true
    return false
  }

  function singleProviderMatches(provider, target) {
    if (!provider || typeof provider !== 'object' || !target) return false
    var pid = String(provider.id || '').trim().toLowerCase()
    var tid = String(target.providerId || '').trim().toLowerCase()
    var pName = String(provider.name || '').trim().toLowerCase()
    var tName = String(target.providerName || '').trim().toLowerCase()
    var tPreset = String(target.preset || '').trim().toLowerCase()
    var pAcct = String(provider.account || '').trim().toLowerCase()
    var tAcct = String(target.account || '').trim().toLowerCase()

    if (!modelMatches(provider.model, target.model)) return false

    if (tid && pid) {
      if (tid !== pid) return false
      if (tAcct && pAcct && pAcct !== pid && pAcct !== tPreset && tAcct !== pAcct) return false
    } else if (tName && pName) {
      if (tName !== pName) return false
      if (tAcct && pAcct && pAcct !== pid && pAcct !== tPreset && tAcct !== pAcct) return false
    } else if (tPreset && (pid || pAcct)) {
      if (tPreset !== pid && tPreset !== pAcct) return false
    } else if (tAcct && pAcct) {
      if (tAcct !== pAcct) return false
    } else if (tid || tName || tPreset || tAcct) {
      return false
    }
    return true
  }

  function matchProviderTarget(provider, targets) {
    if (!provider || typeof provider !== 'object' || !Array.isArray(targets) || !targets.length) return null
    for (var i = 0; i < targets.length; i++) {
      if (singleProviderMatches(provider, targets[i])) return targets[i]
    }
    return null
  }

  function decideRequest(input) {
    var params = input && typeof input === 'object' ? input : {}
    var options = params.options && typeof params.options === 'object' ? params.options : {}
    var routing = normalizeRouting(options.routing, options.agents)
    var reqAgent = String(params.agent || '').trim()
    var reqModel = String(params.model || '').trim()

    if (!routing.active) {
      if (routing.legacyAgents.length > 0 && !routing.legacyAgents.some(function (a) { return sameAgent(a, reqAgent) })) {
        return { action: 'skip', reason: 'agent-not-selected', targets: [] }
      }
      return { action: 'inject', reason: routing.legacyAgents.length ? 'legacy-agent' : 'global', targets: [] }
    }

    if (routing.hubInject) {
      return { action: 'inject', reason: 'hub-wrapped', targets: [] }
    }

    if (reqAgent && routing.agents.some(function (a) { return sameAgent(a, reqAgent) })) {
      return { action: 'inject', reason: 'agent-wrapped', targets: [] }
    }

    if (!routing.targets.length) {
      return { action: 'skip', reason: 'no-wrapped-node', targets: [] }
    }

    var groupId = extractGroupId(reqModel)
    if (groupId) {
      var groupTargets = routing.targets.filter(function (t) {
        return !t.groupId || t.groupId.toLowerCase() === groupId.toLowerCase()
      })
      if (!groupTargets.length) {
        return { action: 'skip', reason: 'group-not-wrapped', targets: [] }
      }
      return { action: 'defer', reason: 'group-member-targets', groupId: groupId, targets: groupTargets }
    }

    var reqLower = normalizeModel(reqModel).toLowerCase()
    var directMatches = routing.targets.filter(function (t) {
      if (t.groupId) return false
      var tm = normalizeModel(t.model).toLowerCase()
      var pid = String(t.providerId || '').toLowerCase()
      var combo = pid && tm ? pid + '/' + tm : ''
      if (combo && reqLower === combo) return true
      if (tm && reqLower === tm && !t.account && !pid) return true
      return false
    })
    if (directMatches.length > 0) {
      return { action: 'inject', reason: 'direct-target', targets: directMatches }
    }

    var providerScoped = routing.targets.filter(function (t) {
      return !t.groupId || modelMatches(reqModel, t.model)
    })
    if (providerScoped.length > 0) {
      return { action: 'defer', reason: 'provider-check', targets: providerScoped }
    }

    return { action: 'skip', reason: 'target-mismatch', targets: [] }
  }

  root.PurgeRoutingLogic = {
    PENDING_KEY: PENDING_KEY,
    stripEffort: stripEffort,
    agentKeys: agentKeys,
    sameAgent: sameAgent,
    normalizeRouting: normalizeRouting,
    extractGroupId: extractGroupId,
    matchProviderTarget: matchProviderTarget,
    decideRequest: decideRequest,
  }
})(typeof globalThis !== 'undefined' ? globalThis : window)
