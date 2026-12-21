import { test, expect, mock } from 'claude-code/testing'

const ts = (args: string) => ({ command: 'timestamps', args, origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 80 } })
const STEP = { turnId: 't', index: 0, model: 'm', messageCount: 1 }

const prompt = (text: string) => ({
  door: 'prompt' as const,
  origin: { kind: 'composer' as const },
  uuid: `prompt-${text}`,
  message: { type: 'user' as const, role: 'user' as const, content: [{ type: 'text' as const, text }] },
})

const result = (id: string) => ({
  door: 'tool-result' as const,
  origin: { kind: 'tool' as const, tool: 'Read' },
  uuid: `row-${id}`,
  message: { type: 'user' as const, role: 'user' as const, content: [{ type: 'tool_result' as const, tool_use_id: id, content: 'ok' }] },
})

const notes = (rows: readonly { door: string; message: { content: readonly { type: string; text?: unknown }[] } }[]) =>
  rows.filter(r => r.door === 'note').map(r => String(r.message.content[0]?.text))

type Ctx = Parameters<Parameters<typeof test>[1]>

/** Makes each model response call Read once; register before the test first calls $. */
function readingModel(on: Ctx[1]) {
  on('turn.step', async function* (_, e) {
    yield { kind: 'tool', index: 0, id: 'a', name: 'Read' }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'tool_use', usage: null }
  })
}

/** Makes the engine report `version` as its own. */
function engine(on: Ctx[1], version: string) {
  on('session.version', () => ({ value: { version, base: version.replace(/^(\d+\.\d+\.\d+(?:-dev)?).*$/, '$1') } }))
}

/** One model response, and its tool result stored. */
async function toolBatch($: Ctx[0]) {
  for await (const _ of $.turn.step(STEP));
  await $.session.append(result('a'))
}

test('one reminder right after a prompt, the first one full', async ($, on) => {
  mock.clock(on, { now: new Date(2026, 9, 20, 6, 49, 26).getTime() })
  const session = mock.session(on)
  await $.command.run(ts('on'))
  await $.session.append(prompt('hello'))
  const n = notes(session.appended())
  expect(n.length).toBe(1)
  expect(n[0]).toMatch(/^<system-reminder>\nThe time is 2026-10-20 06:49:26 [+-]\d\d:\d\d\.\n<\/system-reminder>$/)
  expect(session.appended().map(r => r.door)).toEqual(['prompt', 'note'])
})

test('no reminder after tool results before 2.1.326', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.325')
  readingModel(on)
  await $.command.run(ts('on'))
  await toolBatch($)
  expect(notes(session.appended())).toEqual([])
  expect(session.appended().map(r => r.door)).toEqual(['tool-result'])
})

test('a reminder after each batch of tool results from 2.1.326, dev builds included', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.326-dev.20261117.t101500.sha1a2b3c4')
  readingModel(on)
  await $.command.run(ts('on'))
  await toolBatch($)
  await toolBatch($)
  expect(session.appended().map(r => r.door)).toEqual(['tool-result', 'note', 'tool-result', 'note'])
  expect(notes(session.appended())[1]).toMatch(/^<system-reminder>\nThe time is \d\d:\d\d:\d\d [+-]\d\d:\d\d\.\n<\/system-reminder>$/)
})

test('one stamp after a two-call batch, after its last result', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.326')
  on('turn.step', async function* (_, e) {
    yield { kind: 'tool', index: 0, id: 'a', name: 'Read' }
    yield { kind: 'tool', index: 1, id: 'b', name: 'Read' }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'tool_use', usage: null }
  })
  await $.command.run(ts('on'))
  for await (const _ of $.turn.step(STEP));
  await $.session.append(result('a'))
  await $.session.append(result('b'))
  expect(session.appended().map(r => r.door)).toEqual(['tool-result', 'tool-result', 'note'])
})

/** Runs three model responses, REPL alone, REPL with Poll, Poll alone, each with its results stored. */
async function codeModeBatches($: Ctx[0], on: Ctx[1]) {
  const calls = [['REPL'], ['REPL', 'Poll'], ['Poll']]
  let step = 0
  on('turn.step', async function* (_, e) {
    const names = calls[step++] ?? []
    for (const [i, name] of names.entries()) yield { kind: 'tool', index: i, id: `${e.index}-${i}`, name }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'tool_use', usage: null }
  })
  await $.command.run(ts('on'))
  for (const [index, names] of calls.entries()) {
    for await (const _ of $.turn.step({ ...STEP, index }));
    for (const i of names.keys()) await $.session.append(result(`${index}-${i}`))
  }
}

// Code Mode before the fix (anthropics/claude-code#110999): a batch that calls REPL gets
// no stamp, with or without a Poll beside it; the next batch without REPL gets one again.
test('before 2.1.330 no stamp after a batch that calls REPL, with or without Poll', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.329')
  await codeModeBatches($, on)
  expect(session.appended().map(r => r.door)).toEqual(['tool-result', 'tool-result', 'tool-result', 'tool-result', 'note'])
})

test('from 2.1.330 a batch that calls REPL gets its stamp like any other', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.330')
  await codeModeBatches($, on)
  expect(session.appended().map(r => r.door)).toEqual(['tool-result', 'note', 'tool-result', 'tool-result', 'note', 'tool-result', 'note'])
})

test('no stamp after a subagent batch', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.326')
  readingModel(on)
  await $.command.run(ts('on'))
  for await (const _ of $.turn.step({ ...STEP, agentId: 'sub' }));
  await $.session.append({ ...result('a'), agentId: 'sub' })
  expect(session.appended().map(r => r.door)).toEqual(['tool-result'])
})

test('no stamp after a subagent prompt, its first or a later one', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  await $.command.run(ts('on'))
  await $.session.append({ ...prompt('task'), agentId: 'sub' })
  await $.session.append({ ...prompt('follow-up'), agentId: 'sub' })
  await $.session.append(prompt('hello'))
  expect(session.appended().map(r => r.door)).toEqual(['prompt', 'prompt', 'prompt', 'note'])
})

test('on 2.1.326 the off notice comes once, after the next tool batch', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.326')
  readingModel(on)
  await $.command.run(ts('on'))
  await $.command.run(ts('off'))
  await toolBatch($)
  await toolBatch($)
  expect(session.appended().map(r => r.door)).toEqual(['tool-result', 'note', 'tool-result'])
  expect(notes(session.appended())[0]).toContain('disabled')
})

test('stampToolResults false keeps stamps to prompts on 2.1.326', { options: { stampToolResults: false } }, async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.326')
  readingModel(on)
  await $.command.run(ts('on'))
  await toolBatch($)
  await $.session.append(prompt('hello'))
  expect(session.appended().map(r => r.door)).toEqual(['tool-result', 'prompt', 'note'])
})

test('nothing after tool results while off on 2.1.326', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.327')
  readingModel(on)
  await toolBatch($)
  expect(session.appended().map(r => r.door)).toEqual(['tool-result'])
})

test('an unreadable engine version counts as old', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  on('session.version', () => ({ deny: 'no version here' }))
  readingModel(on)
  await $.command.run(ts('on'))
  await toolBatch($)
  expect(session.appended().map(r => r.door)).toEqual(['tool-result'])
})

// Pins today's behavior: a prompt stored straight after tool results (an interrupted
// batch) still gets its stamp, after the prompt row. A request merges these rows into
// one message; whether Claude Code then reorders it is checked live, not here.
test('a prompt right after tool results gets its stamp after the prompt row', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.325')
  readingModel(on)
  await $.command.run(ts('on'))
  await toolBatch($)
  await $.session.append(prompt('after an interrupt'))
  expect(session.appended().map(r => r.door)).toEqual(['tool-result', 'prompt', 'note'])
  expect(notes(session.appended()).length).toBe(1)
})

test('every stamp carries the offset by default', async ($, on) => {
  mock.clock(on, { now: new Date(2026, 9, 20, 6, 49, 26).getTime() })
  const session = mock.session(on)
  await $.command.run(ts('on'))
  await $.session.append(prompt('one'))
  await $.session.append(prompt('two'))
  const n = notes(session.appended())
  expect(n.length).toBe(2)
  expect(n[1]).toMatch(/^<system-reminder>\nThe time is 06:49:26 [+-]\d\d:\d\d\.\n<\/system-reminder>$/)
})

test('alwaysOffset false drops the offset after the first stamp', { options: { alwaysOffset: false } }, async ($, on) => {
  mock.clock(on, { now: new Date(2026, 9, 20, 6, 49, 26).getTime() })
  const session = mock.session(on)
  await $.command.run(ts('on'))
  await $.session.append(prompt('one'))
  await $.session.append(prompt('two'))
  const n = notes(session.appended())
  expect(n.length).toBe(2)
  expect(n[0]).toMatch(/2026-10-20 06:49:26 [+-]\d\d:\d\d/)
  expect(n[1]).toBe('<system-reminder>\nThe time is 06:49:26.\n</system-reminder>')
})

test('initiallyOn stamps the first prompt, with nobody switching it on', { options: { initiallyOn: true } }, async ($, on) => {
  mock.clock(on, { now: new Date(2026, 9, 20, 6, 49, 26).getTime() })
  const session = mock.session(on)
  await $.session.append(prompt('hello'))
  const n = notes(session.appended())
  expect(n.length).toBe(1)
  expect(n[0]).toMatch(/^<system-reminder>\nThe time is 2026-10-20 06:49:26 [+-]\d\d:\d\d\.\n<\/system-reminder>$/)
})

test('initiallyOn does not undo a switch off', { options: { initiallyOn: true } }, async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  await $.command.run(ts('off'))
  await $.session.append(prompt('one'))
  await $.session.append(prompt('two'))
  expect(notes(session.appended()).map(t => t.includes('disabled'))).toEqual([true])
})

test('nothing while off; the off notice once, at the next prompt, not after tool results', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  engine(on, '2.1.325')
  readingModel(on)
  await $.command.run(ts('on'))
  await $.command.run(ts('off'))
  await toolBatch($)
  expect(notes(session.appended())).toEqual([])
  await $.session.append(prompt('one'))
  await $.session.append(prompt('two'))
  expect(notes(session.appended()).map(t => t.includes('disabled'))).toEqual([true])
  expect(session.appended().map(r => r.door)).toEqual(['tool-result', 'prompt', 'note', 'prompt'])
})

/** Starts the session and returns each tool the plugin registered, in order, with its deferral. */
async function registeredTools($: Ctx[0], on: Ctx[1]) {
  const seen: [string, boolean | undefined][] = []
  on('tool.register', (_, e) => {
    seen.push([e.name, e.isDeferred])
    return { value: { tool: `mcp__date-time__${e.name}` } }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => e)
  engine(on, '2.1.330')
  await $.session.start({ cwd: '.', surface: null, isInteractive: false })
  return seen
}

test('both tools load up front when stamps start off', async ($, on) => {
  expect(await registeredTools($, on)).toEqual([['timestamps', false], ['current_time', false]])
})

test('initiallyOn defers timestamps, but not current_time', { options: { initiallyOn: true } }, async ($, on) => {
  expect(await registeredTools($, on)).toEqual([['timestamps', true], ['current_time', false]])
})

test('current_time answers with the full date and offset, on or off, and appends nothing', async ($, on) => {
  mock.clock(on, { now: new Date(2026, 9, 20, 6, 49, 26).getTime() })
  const session = mock.session(on)
  const off = await $.tool.call({ tool: 'mcp__date-time__current_time' })
  expect(off.result).toMatch(/^2026-10-20 06:49:26 [+-]\d\d:\d\d$/)
  await $.command.run(ts('on'))
  await $.session.append(prompt('hello'))
  const onResult = await $.tool.call({ tool: 'mcp__date-time__current_time' })
  expect(onResult.result).toMatch(/^2026-10-20 06:49:26 [+-]\d\d:\d\d$/)
  expect(notes(session.appended()).length).toBe(1)
})
