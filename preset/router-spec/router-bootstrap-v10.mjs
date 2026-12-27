/**
 * router-bootstrap: task-aware reasoning-mode router with a continuous
 * react↔spec axis.
 *
 * Reads the session's first REAL user message, classifies the task into a
 * continuous mode in [0,1] (0 = spec plan-first, 1 = react doer), and on the
 * first model request injects the matching persona and first-turn core tool
 * set. After the first durable tool/call the full preset catalog is exposed
 * and nothing is touched again; the mode derives from durable session events,
 * so resume/reload keeps it.
 *
 * The agent can read and tune its own routing through `dev_router_status` and
 * `dev_router_mode` (self-optimization loop) — mode accepts band names
 * (spec/spec-lean/balanced/react-lean/react), 0-100 numbers, or 0.0-1.0.
 *
 * Zero external imports on purpose: relative preset rows resolve bare
 * specifiers from the user home, where `@deepseek-ai/*` is not installed.
 * The router tools therefore inline a minimal schema compiler instead of
 * importing `defineTool` from `@deepseek-ai/dsh-tools`.
 *
 * ── v0.3.0: real-assembly-chain fixes ─────────────────────────────────────
 *
 * See the identical notes in `router-standard/router-bootstrap.mjs`:
 * first-turn classification now runs off `agent/inbox/claimed` (#13), and
 * near-field guidance is injected at `agent/pre-step` into the SAME request
 * as the user message (#34/#36/#55). The promoted branch restores the full
 * assembly in the RL-standard mode (#44).
 */

import {
  applyPersona, bandFor, bandOf, coreFor, parseMode, personaFor, sessionMode, testinessFor, clamp01,
  classifyTask, extractText, isComplexTask, sessionEvents
} from './router-core-v10.mjs'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'router-bootstrap'

/** Prompt assembly, the tools registry, and the LLM route must exist. */
export const inject = ['systemPrompt', 'tools', 'llm']
import { AsyncLocalStorage } from 'node:async_hooks'

/** Minimal spec → JSON Schema compiler (subset of defineTool's work). */
function toJsonSchema(spec) {
  const properties = {}
  const required = []
  for (const [key, meta] of Object.entries(spec || {})) {
    const prop = { type: meta.type }
    if (Array.isArray(meta.enum)) prop.enum = meta.enum
    if (meta.description) prop.description = meta.description
    properties[key] = prop
    if (meta.required) required.push(key)
  }
  return { type: 'object', properties, required, additionalProperties: false }
}

export function apply(ctx, config) {
  // ── DSH 0.4 适配：agent 作用域 restrict（deny 补集）──────────────
  const sharedLift = globalThis[Symbol.for('router-spec.firstTurnLift04')] ?? (globalThis[Symbol.for('router-spec.firstTurnLift04')] = new Map())
  const toolsOf = (agent) => agent?.ctx?.tools ?? agent?.ctx?.get?.('tools')
  const visibleNamesOf = (agent) => {
    try { const ts = toolsOf(agent); return ts?.getAll ? new Set((ts.getAll(agent) || []).map((t) => t.name)) : new Set() } catch { return new Set() }
  }
  function liftFirstTurn(sid) {
    const prev = sid ? sharedLift.get(sid) : undefined
    if (prev) { try { prev() } catch { /* ignore */ }; if (sid) sharedLift.delete(sid) }
  }
  function isPromoted(session) {
    return sessionEvents(session).some((event) => event.type === 'tool/call')
  }
  function firstTurnCore(agent, session) {
    const available = visibleNamesOf(agent)
    const mode = currentMode(session)
    const core = new Set()
    if (routerMode === 'standard') core.add('str_replace_editor')
    else for (const n of coreFor(mode)) core.add(n)
    const shell = available.has('pwsh') ? 'pwsh' : available.has('bash') ? 'bash' : null
    if (shell !== null) core.add(shell)
    const modelId = sessionModels.get(session.id)?.model ?? agent?.options?.model
    if (/vision/i.test(String(modelId || '')) && available.has('read_image')) core.add('read_image')
    return core
  }
  function applyFirstTurnRestrict(agent, session) {
    try {
      if (session === undefined) return
      if (session.header?.parentSession !== undefined) return
      const sid = session.id
      liftFirstTurn(sid)
      const ts = toolsOf(agent)
      if (!ts || typeof ts.restrict !== 'function' || typeof ts.getAll !== 'function') return
      let defs = []
      try { defs = [...ts.getAll(agent)] } catch { return }
      const core = firstTurnCore(agent, session)
      const deny = defs.map((t) => t.name).filter((n) => n && n !== 'run_code' && !core.has(n))
      if (deny.length === 0) return
      const disposer = ts.restrict({ deny })
      if (disposer) sharedLift.set(sid, disposer)
    } catch (e) { console.error('[router-bootstrap/spec] applyFirstTurnRestrict failed:', e) }
  }
  const agentALS = new AsyncLocalStorage()

  const overrides = new Map() // session id -> explicit mode (number 0..1)
  const agents = new Map() // session id -> Agent (live handle, in-process only)
  const firstUserText = new Map() // session id -> first REAL user message text (#13)
  const sessionModels = new Map() // session id -> { provider, model } from assembled.variables (#9)

  // ── 路由模式（v0.2.0 命名，用户定义）───────────────────────────────────────
  // standard（默认，新）: RL 接口还原——首轮只有 RL 训练句 + shell/str_replace_editor，
  //   模型"想一段、做一段"（实测 25 步 / 24 工具调用 / 产出文件）。
  // spec（旧）: 深度思考优先——分类 persona（w7/REACT/SPEC）+ 保留全部 sections，
  //   模型首轮长思维链（101K 推理 0 行动是其特征，不是缺陷）。
  const routerMode = config.routerMode === 'spec' ? 'spec' : 'standard'
  const RL_PERSONA = 'You are a helpful software engineer assistant.'

  /** spec 路由模式的首轮工具面（旧行为；weak 也走 default 面）。 */
  function legacyCore(mode) {
    switch (bandOf(mode)) {
      case 'spec': return ['read', 'edit', 'glob', 'grep']
      default: return ['read', 'write', 'edit']
    }
  }

  /** Resolve the session's routing mode: explicit override > classification of
   *  the captured first real user message > durable transcript (resume).
   *  `firstUserText` holds RAW TEXT — it must be classified here, never fed to
   *  bandOf directly (Number(rawText) → NaN → spec). */
  function currentMode(session) {
    const override = overrides.get(session.id)
    if (override !== undefined) return override
    const text = firstUserText.get(session.id)
    if (text !== undefined) return classifyTask(text)
    return sessionMode(session)
  }

  // ── first-turn routing: agent/inbox/claimed (#13/#17/#32) ────────────────
  // The loop claims the inbox BEFORE assembling the system prompt
  // (dsh-agent-loop preStep: inbox.claim() → assemble()), and claim()
  // dispatches this agent-scoped event synchronously per claimed message —
  // so the FIRST request already sees the REAL classification. Filter
  // source.kind === 'user' so plugin-injected steering (approval notices,
  // runtime-context snapshots, agent-instructions) can never pin the band.
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    if (message?.source?.kind !== 'user') return
    const text = extractText(message)
    if (!text.trim()) return
    const session = agent?.session
    if (session !== undefined) {
      if (!firstUserText.has(session.id)) firstUserText.set(session.id, text.trim())
      if (!isPromoted(session) && session.header?.parentSession === undefined) applyFirstTurnRestrict(agent, session)
    }
  })

  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembled = await next()
    const agent = context.agent
    if (agent === undefined) return assembled
    // Spawned subagents are clean child tasks with their own scoped tool sets;
    // the router governs root (user) sessions only (#5).
    if (agent.session?.header?.parentSession !== undefined) return assembled
    const session = agent.session
    agents.set(session.id, agent)

    const mode = currentMode(session)
    // #9 fix: the session-selected model rides assembled.variables, NOT agent.options.
    const selectedModel = assembled.variables?.model
      ? { provider: assembled.variables?.provider, model: assembled.variables.model }
      : undefined
    if (selectedModel?.model) sessionModels.set(session.id, selectedModel)
    const modelId = selectedModel?.model ?? agent.options?.model

    // ── 模式分派 ──
    // standard（RL 接口还原）: 首轮 system = 只有 RL 训练句；身份/Web 定位/工具引导/
    // 规则 sections 全部移除（minimal 的 complete:true 语义，实测 46 字符 system →
    // 25 步迭代工作流）。
    // spec（深度思考优先）: 分类 persona + 保留全部 sections（首轮超长思维链是特征）。
    const planSection = (assembled.sections || []).find((s) => /plan/i.test(s.name))
    const promoted = isPromoted(session)
    if (promoted) {
      liftFirstTurn(session.id)
      // Promoted (#44)：首轮裁剪只在首轮；标准模式回落官方全量 sections；spec 模式保留分类 persona 覆盖未裁剪列表。
      if (routerMode === 'standard') return assembled
      return { ...assembled, sections: applyPersona(assembled.sections, personaFor(mode, modelId)) }
    }

    if (routerMode === 'standard') {
      // 首轮：最小 system —— plan 段（若在）+ RL 句 persona 段（0.4 替换 persona-prefix，不另起同名段）
      const personaSection = (assembled.sections || []).find((s) => s.name === 'deployment:persona-prefix')
      const base = planSection ? [planSection] : []
      base.push(personaSection
        ? { ...personaSection, text: RL_PERSONA }
        : { name: 'router-persona', text: RL_PERSONA, order: 0 })
      return { ...assembled, sections: base }
    }
    // spec 模式首轮：分类 persona + 其余 sections 保留
    return { ...assembled, sections: applyPersona(assembled.sections, personaFor(mode, modelId)) }
  })

  // ── near-field routing guidance for weak mode (P14/P16/P17/P19/P20) ─────
  // Every REAL user message in a weak-mode session gets ONE fixed guidance
  // message placed immediately after it in the SAME request (near field,
  // cache-neutral, zero extra API calls — see header notes).
  // v19: depth-adaptive — SIMPLE tasks get the fast-convergence guide;
  // COMPLEX tasks get the deep-exploration guide (depth-first, information-
  // driven stop signal). The persona carries no hard converge anchor
  // (P27: information-driven convergence beats step-driven; user feedback:
  // flash was over-confident / too shallow on complex tasks).
  const GUIDE_WEAK =
    '\nRouter: classify this task (build or fix) now, then adopt the matching style — build: direct production; fix: inspect-first. Think deeply first, then commit and act.'
  const GUIDE_DEEP =
    '\nRouter: classify this task (build or fix) now, then adopt the matching style — build: direct production; fix: inspect-first. Think deeply about the architecture, edge cases, and integration points. Do not spend reasoning on the environment or tooling. Produce when your information is complete. End each reasoning block with a decision or an information need.'

  // Legacy capture fallback (host-plane deployments where session/event is
  // reachable). Guidance itself is NOT injected here — that would append a
  // pending next-step message and force an extra model round-trip (#55).
  ctx.on('session/event', (session, event) => {
    if (event.type === 'tool/call') { liftFirstTurn(session.id); return }
    if (event.type !== 'user/message') return
    const data = event.data ?? {}
    if (data.source?.kind !== 'user') return // only real user messages
    const text = extractText(data)
    if (!firstUserText.has(session.id) && text.trim()) {
      firstUserText.set(session.id, text.trim())
    }
  })

  // Real-chain guidance injection: agent/pre-step is an agent-scoped
  // waterfall fired after assembly and BEFORE the claimed messages are
  // appended as user/message — inserting the guide into decision.messages
  // puts it directly behind the user message in the outgoing request.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const agent = payload.agent
    const session = agent?.session
    if (session === undefined) return decision
    if (isPromoted(session)) liftFirstTurn(session.id)
    const mode = currentMode(session)
    if (bandOf(mode) !== 'weak') return decision // strong modes need no guidance
    const messages = decision.messages ?? []
    if (messages.length === 0) return decision
    // The claimed batch sits at the head of decision.messages (runtime
    // context, when present, follows). Insert one guide after each REAL
    // user message, walking backwards so positions stay valid.
    const claimed = payload.messages ?? []
    const guides = []
    for (let i = claimed.length - 1; i >= 0; i--) {
      const message = claimed[i]
      if (message?.source?.kind !== 'user') continue
      const text = extractText(message)
      if (!text.trim()) continue
      const id = `router-guide-${message.id}`
      // Resume safety: a previously appended guide for the same message id
      // is already durable in the transcript — never inject twice.
      if (sessionEvents(session).some((event) => event.type === 'user/message' && event.data?.id === id)) continue
      guides.push({
        id,
        role: 'user',
        source: { kind: 'plugin:router-bootstrap' },
        content: [{ type: 'text', text: isComplexTask(text) ? GUIDE_DEEP : GUIDE_WEAK }],
      })
    }
    if (guides.length === 0) return decision
    const out = [...messages]
    for (const guide of guides) {
      const anchor = out.findIndex((message) => message.id === guide.id.slice('router-guide-'.length))
      if (anchor === -1) continue
      out.splice(anchor + 1, 0, guide)
    }
    return { ...decision, messages: out }
  })

  // ── router visibility & tuning (agent self-optimization) ────────────────
  const registerTool = (tool) => {
    const execute = tool.execute
    ctx.effect(() => ctx.tools.register({
      ...tool,
      parameters: toJsonSchema(tool.parameters),
      execute: (args, exec) => agentALS.run(exec?.agent, () => execute(args, exec)),
    }))
  }

  const modeSpec = {
    mode: {
      type: 'string',
      required: true,
      description: 'band name (spec / weak / mixed / react), a 0-100 number, a 0.0-1.0 number, or auto to clear the override',
    },
  }

  function fmtMode(mode) {
    return typeof mode === 'string' ? mode : mode.toFixed(2)
  }

  registerTool({
    name: 'dev_router_status',
    description: 'Show this session\'s reasoning-mode routing: mode, band, persona, first-turn core tools, test-suppression, and whether an override is active.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    execute() {
      const session = currentSession()
      if (session === undefined) return 'no agent session'
      const mode = currentMode(session)
      const modelId = sessionModels.get(session.id)?.model ?? currentAgent()?.options?.model
      return [
        `router-mode=${routerMode} (standard=RL接口还原 / spec=深度思考优先)`,
        `mode=${fmtMode(mode)} (band=${bandFor(mode)})`,
        `persona=${personaFor(mode, modelId).replace(/\n/g, ' / ')}`,
        `core=[${coreFor(mode).join(', ')}]`,
        `testiness=${testinessFor(mode)}`,
        `override=${overrides.has(session.id) ? 'yes' : 'no'}`,
      ].join('\n')
    },
  })

  registerTool({
    name: 'dev_router_mode',
    description: 'Set this session\'s reasoning mode: spec (plan-first) / weak (internal routing, model decides per task) / mixed (transition, trap) / react (doer). Accepts band names, 0-100, or 0.0-1.0; use auto to return to task classification. The next request applies it.',
    parameters: modeSpec,
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    execute(args) {
      const parsed = parseMode(args.mode)
      if (parsed === null) return `invalid mode "${args.mode}": use spec/weak/mixed/react, 0-100, 0.0-1.0, or auto`
      const session = currentSession()
      if (session === undefined) return 'no agent session'
      if (parsed === 'auto') overrides.delete(session.id)
      else overrides.set(session.id, parsed === 'weak' ? 'weak' : clamp01(parsed))
      const current = currentMode(session)
      return `mode=${fmtMode(current)} (band=${bandFor(current)}) — next request applies`
    },
  })

  // ── mode-isolated subagent: run a task in a DIFFERENT reasoning mode,
  //    without touching this session's trajectory (P6 showed tail persona
  //    is ineffective; DSH's native subagent inherits this persona, so the
  //    only working isolation is a fresh LLM call with its own system). ──
  registerTool({
    name: 'dev_mode_subagent',
    description: 'Run one task in a DIFFERENT reasoning mode than this session, in a fresh isolated context (own system prompt). The current session trajectory is untouched. Mode: spec (plan-first) / weak (internal routing) / react (doer) / balanced. Returns the subagent\'s answer text.',
    parameters: {
      mode: { type: 'string', required: true, description: 'spec / weak / react / balanced (or 0-100)' },
      task: { type: 'string', required: true, description: 'the task to hand to the mode-isolated subagent' },
      maxTokens: { type: 'number', description: 'output cap (default 1024)' },
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    async execute(args) {
      const parsed = parseMode(args.mode)
      if (parsed === null || parsed === 'auto') return `invalid mode "${args.mode}"`
      const session = currentSession()
      const agent = session === undefined ? undefined : [...agents.values()].find((a) => a.session === session)
      if (agent === undefined || agent.options === undefined) return 'no agent route available'
      const { provider, model } = agent.options
      if (!provider || !model) return 'agent route missing provider/model'

      const persona = personaFor(parsed, model)
      const maxTokens = Number(args.maxTokens || 1024)
      let text = ''
      let reasoningChars = 0
      try {
        const stream = ctx.llm.stream({
          provider,
          model,
          system: persona,
          messages: [{ role: 'user', content: [{ type: 'text', text: String(args.task) }] }],
          maxTokens,
        })
        for await (const chunk of stream) {
          if (chunk.type === 'text-delta') text += chunk.text
          else if (chunk.type === 'reasoning-delta') reasoningChars += chunk.text.length
        }
      } catch (error) {
        return `subagent error: ${error && error.message ? error.message : String(error)}`
      }
      const head = text.slice(0, 3000)
      return `[mode-subagent ${bandFor(parsed)} | reasoning ${reasoningChars} chars]\n${head}${text.length > 3000 ? '\n…(truncated)' : ''}`
    },
  })

  function currentSession() {
    const agent = agentALS.getStore() ?? ctx.get('agent') ?? [...agents.values()].at(-1)
    return agent?.session
  }

  function currentAgent() {
    return agentALS.getStore() ?? ctx.get('agent') ?? [...agents.values()].at(-1)
  }
}
