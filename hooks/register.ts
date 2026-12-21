import type { EngineInterface, Register } from 'claude-code'
import { NOW_TOOL, OFF_TEXT, REPL_STAMPS_SINCE, TOOL, TOOL_STAMPS_SINCE, formatStamp, hasText, isAtLeast, note, parseSwitch, reminder, timeReminder } from './stamp'

const REF = { plugin: 'date-time', key: 'timestamps' } as const

// The options, read once per load; a change in /config reloads the module.
let alwaysOffset = true
let initiallyOn = false
let stampToolResults = true

// Whether stamps follow tool results here: the option, and an engine that has the
// fix for anthropics/claude-code#110500. Settled once per load; the engine doesn't change.
let afterTools: boolean | null = null
// Whether a batch that calls REPL is stamped too: an engine with the fix for
// anthropics/claude-code#110999. Settled together with `afterTools`.
let afterRepl = false

/** Settles `afterTools` and `afterRepl` from the option and the engine's version; an unreadable version counts as old. */
async function stampsAfterTools($: EngineInterface) {
  if (afterTools === null) {
    let version: string | undefined
    try {
      const v = await $.session.version()
      version = v.base ?? v.version
    } catch {}
    afterTools = stampToolResults && isAtLeast(version, TOOL_STAMPS_SINCE)
    afterRepl = isAtLeast(version, REPL_STAMPS_SINCE)
  }
  return afterTools
}

/** A tool's name as the model calls it, from the name this plugin is loaded under. */
function wireName($: EngineInterface, tool: string = TOOL) {
  return `mcp__${$.plugin.name}__${tool}`
}

// Nothing stored yet is the start of a session, so initiallyOn is simply what the
// switch reads before anyone touches it. Switching off writes state and sticks,
// and so survives a reload of the module, which runs register again.
async function read($: EngineInterface) {
  return (await $.state.get(REF)).value ?? { isOn: initiallyOn, isOffPending: false }
}

/** The current time for a stamp in one conversation, recording the date and offset it shows. */
async function stamp($: EngineInterface, agentId: string | undefined) {
  const s = await read($)
  const key = agentId ?? ''
  const { text, shown } = formatStamp(await $.clock.now(), s.shown?.[key], alwaysOffset)
  await $.state.set(REF, { ...s, shown: { ...s.shown, [key]: shown } })
  return text
}

/** Appends the time, or the one-time off notice, as a hidden row the model reads. */
async function remind($: EngineInterface, agentId: string | undefined) {
  const s = await read($)
  const append = (text: string) => $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] }, agentId })
  if (s.isOn) await append(timeReminder(await stamp($, agentId)))
  // The notice is owed to the main conversation: a subagent taking it would leave
  // main's last stamp unmarked as stale.
  else if (s.isOffPending && agentId === undefined) {
    // Cleared only once the notice is stored: a failed append leaves it pending for the next prompt.
    await append(reminder(OFF_TEXT))
    await $.state.set(REF, { isOn: false, isOffPending: false })
  }
}

// The tool calls of each conversation's latest model response, by agentId ('' for main).
// The reminder goes after the batch's last result, never between two: the API wants a
// request's tool_result blocks before any text, and consecutive user rows are merged.
type Batch = { ids: Set<string>; done: Set<string>; isStreamed: boolean; isReminded: boolean; hasRepl: boolean }
const batches = new Map<string, Batch>()

// Code Mode before 2.1.330: no stamp after a batch that calls the REPL tool. In auto mode a
// REPL call sent without a Poll returns its result as a repl-eval event, and a skill
// loaded inside the script is stored before the stamp, so Claude Code resends that
// message with the two text blocks swapped, dropping earlier thinking
// (https://github.com/anthropics/claude-code/issues/110999, fixed in 2.1.330). Every REPL
// batch is skipped there, not only that shape, in case REPL has other paths that reorder.
const REPL_TOOL = 'REPL'

async function settle($: EngineInterface, agentId: string | undefined, b: Batch) {
  if (!b.isStreamed || b.isReminded || b.ids.size === 0 || (b.hasRepl && !afterRepl)) return
  for (const id of b.ids) if (!b.done.has(id)) return
  b.isReminded = true
  await remind($, agentId)
}

export const register: Register = (on, options) => {
  alwaysOffset = options.alwaysOffset !== false
  initiallyOn = options.initiallyOn === true
  stampToolResults = options.stampToolResults !== false
  afterTools = null
  afterRepl = false
  batches.clear()

  on('session.start', async ($, e, next) => {
    const tools = await stampsAfterTools($)
    await $.tool.register({
      name: TOOL,
      description:
        `Turn harness timestamps on or off. When on, the current local time follows each user prompt${tools ? ' and each batch of tool results' : ''}. ` +
        'For a single reading of the time, call current_time instead. ' +
        (initiallyOn ? 'On from the start of this session; turn off when the time stops mattering.' : 'Off by default; turn on when the time matters, off when it does not.'),
      inputSchema: {
        type: 'object',
        properties: { enabled: { type: 'boolean', description: 'true to add timestamps, false to stop' } },
        required: ['enabled'],
      },
      // Switched on from the start, the tool is needed only to turn stamps off,
      // and the system-prompt section already names it, so it can wait behind
      // ToolSearch. Off at the start, it is the model's only way to turn them on.
      isDeferred: initiallyOn,
    })
    await $.tool.register({
      name: NOW_TOOL,
      description:
        'The current local date and time with its UTC offset, as YYYY-MM-DD HH:MM:SS ±HH:MM. Call it whenever the time matters during a turn and no recent timestamp gives it: ' +
        'timing a step, saying how long something took, checking a deadline. Instant, read-only, works whether timestamps are on or off.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    await $.command.register({ name: TOOL, description: 'Turn timestamps on or off (on, off, or no argument to flip)' })
    return next(e)
  })

  // The tool is mcp__<plugin>__timestamps, and the plugin's own name is known only
  // from $, which a matcher cannot reach. So dispatch on the suffix, then confirm.
  on('tool.call', { tool: /^mcp__.+__timestamps$/ }, async ($, e, next) => {
    if (e.tool !== wireName($)) return next(e)
    const isOn = (e as unknown as { enabled?: unknown }).enabled === true
    try {
      await $.state.set(REF, { isOn, isOffPending: false })
    } catch (err) {
      return { deny: `Timestamps are unchanged: the switch could not be saved (${String(err)}).` }
    }
    return { result: isOn ? 'Timestamps are on.' : OFF_TEXT }
  })

  // Answered here without next(e), so nothing beneath runs: no permission prompt.
  // Errors are caught in the hook, not with .catch: falling through to next(e) would
  // leave core to run a tool that only this hook answers.
  on('tool.call', { tool: /^mcp__.+__current_time$/ }, async ($, e, next) => {
    if (e.tool !== wireName($, NOW_TOOL)) return next(e)
    try {
      return { result: formatStamp(await $.clock.now()).text }
    } catch (err) {
      return { deny: `No time: the clock could not be read (${String(err)}).` }
    }
  })

  on('command.run', { command: 'timestamps' }, async ($, e) => {
    const cur = await read($)
    const isOn = parseSwitch(e.args, cur.isOn)
    if (isOn === null) return { text: 'Usage: /timestamps [on|off]' }
    await $.state.set(REF, { isOn, isOffPending: !isOn && cur.isOn })
    return { text: `Timestamps ${isOn ? 'on' : 'off'}.` }
  })

  // Stamps follow tool results only on an engine with the fix and with the option on:
  // before 2.1.326 Claude Code resends a tool-result message whose plugin row shares it
  // with its own text ("Tool loaded.", the mid-turn notice, a skill body) with the text
  // blocks reordered, which drops earlier thinking and rewrites the prompt cache
  // (anthropics/claude-code#110500). Otherwise the model asks current_time mid-turn.

  // Collects the response's tool call ids as they stream. Results can be stored before
  // the stream ends, so whichever of the two comes last appends the reminder.
  // Main conversation only: a subagent never gets the note that explains a stamp.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined || !(await stampsAfterTools($))) return yield* next(e)
    const b: Batch = { ids: new Set(), done: new Set(), isStreamed: false, isReminded: false, hasRepl: false }
    batches.set(e.agentId ?? '', b)
    for await (const c of next(e)) {
      if (c.kind === 'tool') {
        b.ids.add(c.id)
        if (c.name === REPL_TOOL) b.hasRepl = true
      }
      yield c
    }
    b.isStreamed = true
    try {
      await settle($, e.agentId, b)
    } catch {}
  })

  // No .catch here or on the prompt door: retrying next(e) would store the row twice.
  on('session.append', { door: 'tool-result' }, async ($, e, next) => {
    const stored = await next(e)
    try {
      const b = batches.get(e.agentId ?? '')
      if (b && (await stampsAfterTools($))) {
        for (const c of e.message.content) if (c.type === 'tool_result' && typeof c.tool_use_id === 'string') b.done.add(c.tool_use_id)
        await settle($, e.agentId, b)
      }
    } catch {}
    return stored
  })

  // Main conversation only, as for tool results. A subagent's task prompt is its first
  // message, and a stamp there differs by the second between agents started together,
  // so it would split the request prefix they otherwise share; subagents rarely need the
  // time and can call current_time when they do.
  on('session.append', { door: 'prompt' }, async ($, e, next) => {
    const stored = await next(e)
    try {
      if (e.agentId === undefined && hasText(e.message.content)) await remind($, e.agentId)
    } catch {}
    return stored
  })

  // A summary may drop the last full stamp, so the next stamp after a compaction is full.
  // No .catch: retrying next(e) would compact twice.
  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (r.skip !== undefined || e.trigger === 'precompute') return r
    try {
      const s = await read($)
      const { [e.agentId ?? '']: _, ...shown } = s.shown ?? {}
      await $.state.set(REF, { ...s, shown })
    } catch {}
    return r
  })

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    return { sections: [...r.sections, { id: `${$.plugin.name}:time`, text: note(alwaysOffset, wireName($), initiallyOn, await stampsAfterTools($)), scope: 'session' }] }
  }).catch(($, e, next) => next(e))
}
