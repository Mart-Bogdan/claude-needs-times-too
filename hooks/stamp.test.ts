import { test, expect } from 'claude-code/testing'
import { formatStamp, isAtLeast, note, parseSwitch, timeReminder, hasText } from './stamp'

const T = '10:00:00 +00:00'
const NOON = new Date(2026, 9, 19, 12).getTime()

test('by default every stamp keeps the offset and the date comes back when it changes', () => {
  const first = formatStamp(NOON)
  expect(first.text).toMatch(/^2026-10-19 12:00:00 [+-]\d\d:\d\d$/)
  const off = first.shown.offset
  expect(formatStamp(NOON + 1000, first.shown).text).toBe(`12:00:01 ${off}`)
  expect(formatStamp(new Date(2026, 9, 20, 0, 0, 5).getTime(), first.shown).text).toBe(`2026-10-20 00:00:05 ${off}`)
})

test('alwaysOffset false shows the offset first, then only when it changes', () => {
  const first = formatStamp(NOON, undefined, false)
  expect(first.text).toMatch(/^2026-10-19 12:00:00 [+-]\d\d:\d\d$/)
  expect(formatStamp(NOON + 1000, first.shown, false).text).toBe('12:00:01')
  expect(formatStamp(new Date(2026, 9, 20, 0, 0, 5).getTime(), first.shown, false).text).toBe('2026-10-20 00:00:05')
  const moved = formatStamp(NOON, { ...first.shown, offset: '+99:00' }, false)
  expect(moved.text).toBe(`12:00:00 ${first.shown.offset}`)
})

test('the note states the offset rule in force', () => {
  expect(note(true, 'mcp__date-time__timestamps')).toContain('Every stamp ends with the UTC offset')
  expect(note(false, 'mcp__date-time__timestamps')).toContain('any stamp where the UTC offset changes')
})

test('the note says which way the switch already stands', () => {
  expect(note(true, 'mcp__date-time__timestamps')).toContain('They are OFF by default')
  const on = note(true, 'mcp__date-time__timestamps', true)
  expect(on).toContain('They are ON from the start of this session')
  expect(on).toContain('enabled=false when the current time stops mattering')
})

test('the note names the tool as the model sees it, under any plugin name', () => {
  expect(note(true, 'mcp__date-time__timestamps')).toContain('Call the mcp__date-time__timestamps tool')
  expect(note(true, 'mcp__renamed__timestamps')).toContain('Call the mcp__renamed__timestamps tool')
})

test('the note says stamps follow prompts only and names the time tool', () => {
  const n = note(true, 'mcp__renamed__timestamps')
  expect(n).toContain('each user prompt is followed by')
  expect(n).not.toContain('tool results')
  expect(n).toContain('call the mcp__renamed__current_time tool')
  expect(n).toContain('For a reading of the current time, call the mcp__renamed__current_time tool')
  expect(n).not.toContain('logs, deadlines, durations')
})

test('the note mentions tool results only where stamps follow them', () => {
  const n = note(true, 'mcp__renamed__timestamps', false, true)
  expect(n).toContain('each user prompt and each batch of tool results is followed by')
  expect(n).toContain('only if you need more, call the mcp__renamed__current_time tool directly')
  expect(n).toContain('around individual calls in a batch')
  expect(n).toContain('While they are off, call the mcp__renamed__current_time tool whenever the current time matters')
  expect(n).not.toContain('Stamps come only with user prompts')
})

test('version gate compares the numeric core', () => {
  expect(isAtLeast('2.1.326', '2.1.326')).toBe(true)
  expect(isAtLeast('2.1.327', '2.1.326')).toBe(true)
  expect(isAtLeast('2.2.0', '2.1.326')).toBe(true)
  expect(isAtLeast('2.1.326-dev', '2.1.326')).toBe(true)
  expect(isAtLeast('2.1.325', '2.1.326')).toBe(false)
  expect(isAtLeast('1.9.999', '2.1.326')).toBe(false)
  expect(isAtLeast('unknown', '2.1.326')).toBe(false)
  expect(isAtLeast(undefined, '2.1.326')).toBe(false)
})

test('prompt reminder and switch parsing', () => {
  expect(timeReminder(T)).toBe(`<system-reminder>\nThe time is ${T}.\n</system-reminder>`)
  expect(hasText([{ type: 'image' }])).toBe(false)
  expect(parseSwitch('', false)).toBe(true)
  expect(parseSwitch(' OFF ', true)).toBe(false)
  expect(parseSwitch('maybe', true)).toBe(null)
})
