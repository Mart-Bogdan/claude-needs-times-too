# claude-needs-times-too

Claude Code gets a date, but not a time. This mod fixes that, a little cheekily.

When timestamps are on:

- every user prompt, and every batch of tool results, is followed by a hidden `<system-reminder>`
  saying `The time is HH:MM:SS.`

So the model has the time whenever it is about to answer or call a tool. The first stamp after switching on, or after a compaction, is full,
`2026-10-19 14:05:09 -05:00`; after that the date appears only when the local date changes (past
midnight), while the UTC offset stays on every stamp. They are off by default, so a session that doesn't need
the time pays nothing for it.

## Settings

Two rows in `/config`, under this plugin:

- **Always show the UTC offset** (`alwaysOffset`, default on). Off, the offset follows the same rule as
  the date: it is printed on the first stamp and then only when it changes (DST, or a new system time
  zone), which saves about four tokens a stamp. The cost is that a stamp no longer reads on its own —
  the offset lives only in an earlier stamp that a compaction or a transcript excerpt may not carry, and
  a bare `14:05:09` does not look incomplete, so a wrong UTC reading is silent rather than hedged. The
  system-prompt section states whichever rule is in force, and changing the row reloads the mod.
- **Start every session with timestamps on** (`initiallyOn`, default off). On, each new session begins
  stamped, so the time is there from the first turn without anyone asking for it — worth it when most
  of your work is time-sensitive, and otherwise a standing cost in every session that isn't. It applies
  only where the session has no stored switch yet, so a `/timestamps off` (or the model's own
  `enabled: false`) holds for the rest of that session and survives a reload of the mod. The
  system-prompt section and the tool's description both say which way the switch starts.

## Switching

- **The model:** calls the `timestamps` tool with `enabled: true` or `false`. A static section
  added to the system prompt tells it the tool exists and what the stamps mean.
- **You:** `/timestamps` flips it, `/timestamps on` and `/timestamps off` set it.

Turning timestamps off leaves a one-time note saying the earlier times are stale, so the model
does not keep treating the last one as the current time.

## How long the switch lasts

The switch belongs to one session, not to the conversation it is kept in:

- Reloading the mod, or changing a setting, leaves it as it was.
- Closing Claude loses it. Reopen or `--resume` that conversation and timestamps are off again, or
  on where **Start every session with timestamps on** is set. Nothing in the conversation marks the
  change, and the stamps already written stay in it, so the model can read an old one as the
  current time. That is the case for the setting if you resume conversations often.
- It covers the session at once, subagents included: switched off anywhere, it is off everywhere.
  Each conversation still gets a full first stamp of its own.

## How it works

- Each reminder is a separate meta row (`$.session.append`), so the TUI doesn't show it as something
  you typed, and tool results are never modified.
- After a prompt: `session.append` on the `prompt` door appends the row once the prompt is stored.
- After tool results: a `turn.step` hook collects the tool call ids of each model response as it
  streams, and `session.append` on the `tool-result` door appends the row once the last of them
  has its result. Only after the last: a request's `tool_result` blocks must come before any text,
  and consecutive user rows are merged, so a reminder between two results would be refused.
- `prompt.compose` adds one static, session-scoped section, so the prompt cache is unaffected.
- The switch and each conversation's last-printed date and offset sit in `$.state`, which the host
  holds for the session: a hot reload keeps them, the process exiting drops them. Nothing is
  written through `$.store`, so there is no file to carry them into the next session.
- Nothing already in the conversation is rewritten; stamps accumulate as stored rows.

The engine's own `Today's date is …` reminder is left alone: engine rows can't be refused.

## Install

At the prompt of a terminal session:

```
/plugin install date-time --marketplace ioctlLR/claude-needs-times-too
```

From a shell:

```
claude plugin install date-time --marketplace ioctlLR/claude-needs-times-too
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins,
Add marketplace with `ioctlLR/claude-needs-times-too`, then Add plugin.

## Notes

- Hooks on `session.append`, `turn.step` and `prompt.compose` do not run in an installed plugin where an
  organization manages Claude Code; only a plugin the organization lists runs them.
- Tests: `claude plugin test .`
