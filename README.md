# claude-needs-times-too

Claude Code gets a date, but not a time. This mod fixes that, a little cheekily.

When timestamps are on, every typed prompt with text is followed by a hidden `<system-reminder>` saying
`The time is HH:MM:SS.`, and on Claude Code 2.1.326 or later (unless you switch it off) so is each
batch of tool results in the main conversation. Any
time, the model can ask for the time with the `current_time` tool, which answers whether timestamps
are on or off. The first stamp after switching on, or after a compaction, is full,
`2026-10-19 14:05:09 -05:00`; after that the date appears only when the local date changes (past
midnight), while the UTC offset stays on every stamp. They are off by default, so a session that doesn't need
the time pays nothing for it.

Stamps go to the main conversation only. Subagents and workflow agents get no stamps, on their prompts
or on their tool results, but they can call `current_time`. Their first message is the task prompt, and a
stamp there would differ, to the second, between agents started together, so their requests would stop
sharing the same opening text.

## Settings

Three rows in `/config`, under this plugin:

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
- **Stamp after tool results too** (`stampToolResults`, default on). On, a stamp also follows each
  batch of tool results, so the model sees the time pass during a long turn. It takes effect only
  where the session runs Claude Code 2.1.326 or later (read from the engine at load; a version that
  can't be read counts as older), since earlier versions drop the model's earlier thinking when it
  does (see *How it works*). Off, stamps follow prompts only, as on older versions, and the model
  uses `current_time` mid-turn. A conversation stamped this way and later resumed on
  an older version may still lose earlier thinking once, on that version's first request; turn
  this off if you switch between versions.

## Switching

- **The model:** calls the `timestamps` tool with `enabled: true` or `false`. A static section
  added to the system prompt tells it both tools exist and what the stamps mean.
- **You:** `/timestamps` flips it, `/timestamps on` and `/timestamps off` set it.

Turning timestamps off leaves a one-time note saying the earlier times are stale, so the model
does not keep treating the last one as the current time. After `/timestamps off` the note comes
with your next prompt; when the model switches them off, the tool's own reply says so.

## How long the switch lasts

The switch belongs to one session, not to the conversation it is kept in:

- Reloading the mod, or changing a setting, leaves it as it was.
- Closing Claude loses it. Reopen or `--resume` that conversation and timestamps are off again, or
  on where **Start every session with timestamps on** is set. Nothing in the conversation marks the
  change, and the stamps already written stay in it, so the model can read an old one as the
  current time. That is the case for the setting if you resume conversations often.
- It covers the session at once: a subagent that calls the `timestamps` tool switches the main
  conversation's stamps on or off, though it gets none itself.

## How it works

- Each reminder is a separate meta row (`$.session.append`), so the TUI doesn't show it as something
  you typed, and tool results are never modified.
- After a prompt: `session.append` on the `prompt` door appends the row once the prompt is stored,
  in the main conversation only. A row with an `agentId` (a subagent's task prompt, a `SendMessage`
  to it, a workflow agent's prompt) is passed through unstamped. By Claude Code 2.1.353 (not yet on
  2.1.325) a subagent's task prompt comes through this door, and Claude Code puts the stamp into the agent's
  first message, ahead of CLAUDE.md.
- After tool results, only on Claude Code 2.1.326 or later and with **Stamp after tool results
  too** on: `turn.step` collects the ids of a response's tool calls as it streams, and a
  `session.append` hook on the `tool-result` door marks each one done; once both are complete, one
  row follows the batch's last result, never one between two. Before 2.1.326, Claude Code resent
  such a message with its text blocks swapped whenever it had added text of its own to it
  (`Tool loaded.` after ToolSearch, the mid-turn notice, a skill body), and swapped them back when
  it reloaded the conversation. Each change discarded the model's earlier thinking and rewrote the
  prompt cache ([anthropics/claude-code#110500](https://github.com/anthropics/claude-code/issues/110500)),
  so 0.6 stamped prompts only, and older engines still get that.
- Before 2.1.330, a batch that calls the `REPL` tool (experimental Code Mode) gets no stamp. On
  those engines, in auto mode, a REPL call sent without a `Poll` beside it, whose script loads a
  skill, still gets the swap described above
  ([anthropics/claude-code#110999](https://github.com/anthropics/claude-code/issues/110999), fixed
  in 2.1.330). Every REPL batch is skipped there, in case other REPL paths do the same. Prompts are
  still stamped, and the model has `current_time`. From 2.1.330, REPL batches are stamped like any
  other. One stamp follows each top-level batch, never the calls a script makes inside it.
- `current_time` is answered by the mod's own `tool.call` hook, which never passes the call on, so
  no permission prompt runs. It returns the full date and offset every time
  (`2026-10-19 14:05:09 -05:00`), since a tool result can't rely on an earlier stamp being in view.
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

- Hooks on `session.append` and `prompt.compose` do not run in an installed plugin where an
  organization manages Claude Code; only a plugin the organization lists runs them.
- Tests: `claude plugin test .`
