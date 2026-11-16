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

test('no reminder after tool results', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
  readingModel(on)
  await $.command.run(ts('on'))
  await toolBatch($)
  expect(notes(session.appended())).toEqual([])
  expect(session.appended().map(r => r.door)).toEqual(['tool-result'])
})

// Pins today's behavior: a prompt stored straight after tool results (an interrupted
// batch) still gets its stamp, after the prompt row. A request merges these rows into
// one message; whether Claude Code then reorders it is checked live, not here.
test('a prompt right after tool results gets its stamp after the prompt row', async ($, on) => {
  mock.clock(on)
  const session = mock.session(on)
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
