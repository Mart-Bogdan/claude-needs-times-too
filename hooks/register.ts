import type { EngineInterface, Register } from 'claude-code'
import { NOW_TOOL, OFF_TEXT, TOOL, formatStamp, hasText, note, parseSwitch, reminder, timeReminder } from './stamp'

const REF = { plugin: 'date-time', key: 'timestamps' } as const

// The options, read once per load; a change in /config reloads the module.
let alwaysOffset = true
let initiallyOn = false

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
  else if (s.isOffPending) {
    // Cleared only once the notice is stored: a failed append leaves it pending for the next prompt.
    await append(reminder(OFF_TEXT))
    await $.state.set(REF, { isOn: false, isOffPending: false })
  }
}

export const register: Register = (on, options) => {
  alwaysOffset = options.alwaysOffset !== false
  initiallyOn = options.initiallyOn === true

  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: TOOL,
      description:
        'Turn harness timestamps on or off. When on, the current local time follows each user prompt. ' +
        'For a single reading of the time, call current_time instead. ' +
        (initiallyOn ? 'On from the start of this session; turn off when the time stops mattering.' : 'Off by default; turn on when the time matters, off when it does not.'),
      inputSchema: {
        type: 'object',
        properties: { enabled: { type: 'boolean', description: 'true to add timestamps, false to stop' } },
        required: ['enabled'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: NOW_TOOL,
      description:
        'The current local date and time with its UTC offset, as YYYY-MM-DD HH:MM:SS ±HH:MM. Call it whenever the time matters during a turn: ' +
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

  // Stamps follow prompts only, never tool results: Claude Code resends a tool-result
  // message whose plugin row shares it with its own text ("Tool loaded.", the mid-turn
  // notice, a skill body) with the text blocks reordered, which drops earlier thinking
  // and rewrites the prompt cache (anthropics/claude-code#110500). The model asks the
  // current_time tool for the time mid-turn instead.
  // No .catch: retrying next(e) would store the row twice.
  on('session.append', { door: 'prompt' }, async ($, e, next) => {
    const stored = await next(e)
    try {
      if (hasText(e.message.content)) await remind($, e.agentId)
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
    return { sections: [...r.sections, { id: `${$.plugin.name}:time`, text: note(alwaysOffset, wireName($), initiallyOn), scope: 'session' }] }
  }).catch(($, e, next) => next(e))
}
