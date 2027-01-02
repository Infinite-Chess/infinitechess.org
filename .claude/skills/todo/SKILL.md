---
name: todo
description: The user's public Infinite Chess todo workbook in Notion. Use whenever the user mentions their todos or workbook, or asks to move parked issues into it.
---

# Todo workbook

The workbook is the Notion page "Infinite Chess TODO" (`3a016192da618094a549cfcf49971074`), reached
through the Notion MCP tools. Its main page is a high-level overview; the detail lives in sub-pages.
**It's public:** never write secrets, machine paths or private setup details into it.

The user works strictly top-down: down the main page, entering each sub-page where it sits.

- Place every addition where they'll reach it in true work order, never at the bottom by default.
- Keep the main page an overview. Group related todos into a sub-page instead of growing it: every
  read fetches a whole page, so focused sub-pages keep reads cheap.
- Parked issues moved in from a session get their own sub-page, right after the todos of the feature
  that produced them and before the next unrelated feature's.

A prompt (a task written for a future agent, unlike a plain todo) carries the task's end goal and
the intent behind it, plus any pointers or tips that help, each with its reason. It stands alone: by
the time it's run, the work in the tree today is committed, so it describes that code as simply
there. It holds no instructions or commands: each is a guess, made before anyone has read the code,
and binds the agent to it even where it proves the wrong choice.

What's written there is what the user chose to remember:

- Never delete a todo or note without asking, even one that looks like a mere note, except a prompt
  whose changes are committed: delete that at once. Moving or rewording one is fine; a reworded
  prompt keeps its end goal and intent, and stays a prompt as described above.
- A page that existed before this session may only ever be edited surgically (`update_content`),
  never rewritten.
