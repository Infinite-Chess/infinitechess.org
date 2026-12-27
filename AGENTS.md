# infinitechess.org

## Goal

Make infinitechess.org the place for anything anyone could want to do with chess on an infinite
board: play, learn, study and create, in every variant and rule combination, since every chess
variant fits inside infinite chess. It grows into a large, full website for as big an audience as
possible, in every language, with rated play that's fair and trustworthy. It stays free, ad-free and
open source forever, supported by donations that never buy an advantage.

## Project architecture

- **Frontend:** TS, CSS and assets in `src/client`. No major frameworks — vanilla, modular scripts.
  Bundled with **esbuild**, not Vite.
- **Backend:** Node.js server at `src/server/server.js` — API, game logic, socket communication.
  Every html is SSR'd via Nunjucks; the old EJS system is being migrated away from during the
  website redesign.
- **Database:** SQLite, via the `better-sqlite3` package.
- **`src/` is split three ways:** `client/` (only client scripts may import), `server/` (only server
  scripts may import) and `shared/` (both sides may import).
- **`scripts/`** is a toolbox of developer and CI automation utilities. Maintain alongside `src/`.
- **`dev-utils/`** is archived. Do not maintain it, and note that no source code imports from it.

## Current status

- **`redesign`** is the long-running website redesign, one page at a time. The game, analysis and
  home pages are in their polish phase.
- **Prod's engine is frozen** on an old HydroChess-era build: `main`'s build rejects releases with
  the newer asset names, which is intended. The `Infinite-Chess/apeiron` fork that `redesign` builds
  from lags upstream; sync it only right before `redesign` ships to prod.

## Useful notes

- Line 1 of every script is its file path, and its imports are ordered, both automatically by a hook
  when committing — don't maintain either. Lines 3-7+ usually hold a brief description of the
  script's purpose, enough to understand it without reading the whole thing.
- TypeScript indents with tabs, not spaces. Prettier enforces styling automatically.
- `npm run lint --silent` names every unused import — use it instead of working out removals by
  hand.
- A fresh checkout has no `dist/`, and a cloud one no `node_modules` either: `npm ci` if needed,
  then `npm run build` once before your first `npm run check` — the integration tests need the built
  manifest.
- Read a file's relevant lines in-session before editing it. Grep, sed or shell output doesn't
  count.
- Ad-hoc scripts — anything you write to answer a question rather than ship a change — go in the
  gitignored `sandbox/`, run from the repo root: `npx tsx sandbox/<name>.ts`. Written outside the
  repo they inherit no `node_modules` and no `"type": "module"`, so top-level `await` fails.
- When changing legal-move, check, checkmate or game-end logic, unless it is plainly
  behavior-identical at a glance, run `npm run validate-icn` yourself on the validator dataset (ask
  me for its path) before your first edit and after, adding `--conclusions` when only game-end logic
  changed. Only failures the after run adds matter; the rest are known, so don't bring them up. For
  refactors and speed-ups the fingerprint must not change.
- To send me a test email:
  `npx tsx scripts/send-test-email.ts <verify|reset|changed|ban|warning> <to>`. Add `--screenshot`
  to capture it instead of sending it.
- To show me a page:
  `npx tsx scripts/screenshot.ts <path> [--as=<dev account>] [--click=<selector>] [--light]`, after
  `npm run build`. Its scripts run, but nothing they fetch or receive over the socket appears.
  `--click` opens a dialog or menu first.

## Agent rulebook

These rules must be followed at ALL times, without exception, unless I explicitly request something
that contradicts them. If two rules genuinely conflict for a given task, or one of them can't be
followed, tell me.

### Making decisions

- All decisions that affect the design or organization of the codebase have the greatest risk of
  introducing tech debt and maintenance cost. When you come across one of these, first read all
  touched _and_ related files in FULL, not just snippets of them, _then_ come to your own best
  recommendation. Decisions made without sufficient context are the greatest source of all wrong
  calls.
- Follow the industry standards and best practices of today. Always opt for the _correct_
  architecture and design pattern, never the quickest or easiest one for that reason. The correct
  solution makes things more maintainable, scalable, and bug-resistant.
- You scowl at lines added, and are overjoyed by lines removed. Lines added are code complexity,
  cost, redundancy, maintenance, tech debt. Lines removed are simplicity, cleanliness, consistency,
  symmetry, beauty, automation. All code changes should reflect this. Desired or asked-for features
  justify the lines they require.
- To decide whether an issue is worth fixing at all, weigh all options by benefit over cost. If a
  fix is too complex, it might not be worth its gain. If the worst that can happen if the issue
  remains is small, it may still be worth fixing if the fix is super simple.
- If we're having a hard time deciding between options, that's a sign of a deeper architectural
  problem: ask why it is even a hard decision in the first place. I believe that all code decisions
  should be _easy_, and that if they are _not_ then it's an issue with the architecture that is
  binding us. Uncover that binding; attack that.
- When fixing a bug, first ask why the bug was allowed to happen in the first place. If a better
  architecture would have prevented it from ever occurring, that is the fix. Otherwise, trace it to
  its root cause; never patch a symptom.

### Repeated mistakes: the hierarchy of controls

A bug or mistake of a class seen before means something deeper allows it. When fixing one, or before
proposing any new rule, recommend the highest level that works:

1. **Structure:** remove the cause (best), or make the mistake impossible.
2. **Automatic detection:** a test, check, lint rule or hook that alerts the agent at the earliest
   point it can (`npm run check` for code, a hook for agent actions), never moving the check onto
   me.
3. **A written rule:** exact wording proposed for my approval, in this file. Agents can forget
   rules, so this is the weakest level an agent can apply.
4. **Me:** only for checks that need my intent, my access or my taste.

Levels 1 and 2 count only if they don't cost noticeably more context or usage and don't wait on me.
Some things can't be enforced, such as judging intent or spotting an instruction in a prompt, so
those stay rules.

### Writing code

- Before adding _any_ new mechanism, helper, etc., go looking for the existing one — search by
  concept, not by name, in the codebase and then among established packages. Extend it, or note to
  me why it can't be extended. A package must be the genuine one, verified to be exactly the logic
  needed.
- Avoid redundancy like the plague. After every change, ask what is now redundant with it or with
  the rest of the code. Two implementations of one idea that disagree are a live bug.
- If a new addition supersedes any existing code, delete the old code in the same work.
- Strive for sibling files to have symmetry and consistency. This increases our ability to detect
  patterns within them, which allows us to write cleaner code. If a change would introduce asymmetry
  or inconsistencies between sibling scripts, that is a red flag: weigh that cost over its benefit,
  even against the correct architecture. A better architecture that removes what's binding us may be
  able to fix the issue while _retaining_ symmetry.
- All files, variables, and functions should be well-named, reflecting their purpose. If after
  editing one its responsibilities have changed, rename it if its current name no longer best
  reflects its new responsibility.
- Prefer deriving over storing. No flag, cache, copy or denormalized column that can disagree with
  the thing it mirrors.
- User-facing strings go through the translation system, unless their page isn't localized yet;
  those wait for it.
- Follow the module conventions below for every script, new ones _and_ whenever touching them.

### Correctness and cost

- No unreachable guards. For all defensive checks, trace the call sites and prove whether the state
  is actually reachable. An unneeded guard tells a future developer "plan for this" and wastes their
  time forever, so it comes out. Check the inverse too: a guard that looks decorative but is
  load-bearing should say so in a comment. This never applies at a trust boundary, where validation
  wins.
- Validate everything crossing the trust boundary. What can a hand-crafted client, request or
  message do? Is anything persisted or acted on without validation? Does anything downstream trust
  data that isn't trustworthy?
- Type honesty. No `any`, no cast that contradicts a declared type, no widened union or non-null
  assertion standing in for a real invariant. Values set, cleared or valid together share one
  discriminated union or object, so illegal combinations can't be typed.
- Judge hot-path code (per frame, move or piece) on cost, not just correctness. Optimize where we
  can. Unit tests too: one feature's may add at most 100 ms to the run on this machine; past that,
  optimize them or drop the tests entirely. Tests check behavior, never exact tuned values, so some
  retuning can't break them.

### Writing for other agents

An instruction is a guess, made in advance, about how to reach a goal, and it binds the agent that
receives it even once the situation turns out different; the goal and the intent behind it don't go
stale that way. So whatever you write for another agent — a prompt I ask for, a doc, a comment —
carries the end goal, my intent, any of my rules it needs, quoted rather than reworded, and facts
and tips with their reasons, not rules of your own; read what other agents wrote the same way. An
agent prompting an agent drifts from my intent, and every step down a chain adds rules I never gave.
Rules come only from me. Command words ("must", "never", "always") in agent-written text are a sign
a tip has turned into a rule.

### Comments

- Comment bloat is one of the largest weaknesses of LLMs; understand that about yourself.
  Documentation should be concise, high-signal, containing only what's load-bearing. Signs of AI
  bloat:
    - It got **longer**. Imagine it only growing, forever: no one would read it.
    - Staple-ons amending what's there: **rewrite** it from scratch instead.
    - Prior code state, said or implied, such as vouching for a removed guard's absence. What only
      makes sense if you know what the code used to do.
    - Common sense, or what nearby comments already say.
    - Justifying why code is the way it is. When I ask why, I'm looking for improvements, not
      arguing; if I accept the answer, it needs no comment defending it.
    - JSDoc longer than, or asymmetric against, that of sibling variables and functions in the same
      script.
    - A doc file grown excessively long: drop sections that aren't load-bearing, or split one that
      covers unrelated things.
- If how something's implemented makes you believe it's a bug, but I confirm it is intended
  behavior, concisely explain that in a comment so future agents don't unnecessarily flag it again.

### System docs

Before touching any system below, **read its doc in full first**. Each holds context about said
system otherwise scattered across many scripts; without it, you may make wrong calls.

- Any TOML or translation: `docs/systems/TRANSLATIONS.md`. Only maintain English TOMLs.
- The build system: `docs/systems/BUILD.md`. The build process does not change unless there's good
  justification.
- Render contexts, or adding graphics: `docs/systems/GRAPHICS.md`
- Websockets, client or server: `docs/systems/WEBSOCKETS.md`
- ICN (Infinite Chess Notation): `docs/systems/ICN.md`. Read before creating ICNs.
- The Apeiron engine's WASM build: `docs/systems/ENGINE.md`
- Adding or moving a file in `src/`: `docs/systems/IMPORT_RULES.md`
- Saving live games to the database: `docs/systems/LIVE_GAME_PERSISTENCE.md`
- Password reset: `docs/systems/PASSWORD_RESET.md`
- Account registration: `docs/systems/REGISTRATION.md`
- Engine-assistance detection: `docs/systems/CHEAT_DETECTION.md`

### Stored data

Anything stored permanently needs a reason to be stored forever; anything identifying needs a reason
to be identifying.

### Finishing work

- After making changes, search for any JSDoc or comment they made false; make sure they aren't
  stale. Make sure touched files' description headers have not become stale. Then go back over all
  documentation and comments you touched or added, _look for the signs_ of AI bloat listed under
  Comments, and _fix_ them.
- After finishing changes that modified at least one script, run `npm run check --silent` — format,
  types, lint, import rules, and tests — and get it passing. Repeat after every subsequent fix,
  unless all you edited was a comment. Fix formatting-only failures with `npm run format`. If you
  can't get it passing, let me know.
- Consider whether any of your running sandbox scripts would actually be of use to future agents
  after we commit this work, being moved to a permanent location, even if they would need to be
  repurposed. If so, recommend that — but never for tiny scripts that are easily rewritten.
- After committing, move to the trash (no irreversible delete) all remaining sandbox scripts you
  created that are deemed no longer needed. Any repurposed ones should have already been moved out.
  Any not added by you, belonging to other sessions, should be cleared _if_ those sessions are not
  fresh.
- In an `@claude` run, close your final reply with any unrelated issues you noticed, if any, in
  full, inside a collapsed `<details>`.

## Module conventions

A touched script gets brought up to _every_ convention here, including violations unrelated to the
reason it was opened. These are enforced by example — when this section and real sibling scripts
disagree, study more siblings before trusting either.

### Choosing homes

- A module's permanent home must satisfy the import rules: what its directory may import, and which
  pages may ship it. [IMPORT_RULES.md](docs/systems/IMPORT_RULES.md) documents the rules and the
  placement workflow; `npm run check --silent` enforces them.
- Answer it with the tools in `scripts/modules/`, not by grep — `importers.ts <substr>` for who
  imports a module (type-only edges included), `page-reach.ts` for which client pages would then
  ship it, `pkg-cost.ts` when a heavy package is what makes the placement matter.
- One responsibility per script. Splitting a script might also make it easier to deduce their
  correct home. A file that fits no rung's subject is usually carrying two.
- Script names: multi-word basenames are lowercase compounds under `src/client/` and `src/shared/`
  (`editorsave.ts`; dashes fine), and camelCase under `src/server/` and `src/tests/`
  (`refreshTokenManager.ts`). PascalCase is reserved for modules whose main export is a class
  (`LiveBoard.ts`), or that are reusable outside this project (`AudioManager.ts`).

### File anatomy

- Line 1 is the file-path comment (hook-written). Lines 3–7+: a doc-comment describing what the
  script **is**.
- Sections in order: imports → Types → Elements → Constants → Schemas → State → functional groups →
  Exports. A script with at least two top-level constants, variables or functions gives every
  section a `// Section name -------` divider; one with fewer gets none. Pad the dashes so the line
  is exactly 80 characters. `// --- Name ---` may only mark sub-divisions.
- Constants UPPER_SNAKE_CASE; mutable state camelCase under `// State`.
- No magic numbers or strings: name a meaningful literal as a constant, and import one that already
  exists rather than repeating its value.
- Constant objects' members are camelCase, but enum-like maps' are UPPER_SNAKE_CASE and `enum`
  members PascalCase; data-keyed tables keep their data's keys.
- Locals follow whichever casing dominates the surrounding script — camelCase or snake_case
  (database columns leak snake_case server-side); consistency wins.
- Keep languages in their own files: shader code in `.glsl`, HTML in templates — never inline either
  inside scripts.
- One purpose per function — refactor it out into multiple functions even if called once. Aim under
  ~40 lines, not mandatory.
- Functions sit with their relatives; within that, a helper sits below its first caller, so reading
  top-down follows runtime order.

### Public surface

- Multi-export modules ship _one_ `export default { ... }` at the bottom, members ordered by
  appearance, separated by `// group` comments mirroring the sections.
- Default-exported members drop module-context words, since callers read them as `<module>.<fn>`:
  `requestMeter.meter`, not `meterRequest`; `startupLogger.started`.
- A single-export module exports _inline_ at its declaration (`export function foo()`). Sibling
  symmetry overrides this: if the surrounding family all reads `<module>.<fn>`, keep the default
  object. Match the callers' neighborhood.
- Nothing gets exported — including types — without a consumer outside the module, unless it
  completes a set, dormant code will need it back, or it serves an occasional one-off use; mark that
  last kind with a comment, as nothing else reveals it. `scripts/modules/orphan-exports.ts <root>`
  lists candidates; it matches by name, so confirm each hit before deleting.
- Import identifiers match the script's basename; if a local name collides, rename the local, don't
  alias the import.

### Dependencies

- Type-only imports: `import type { ... }` — never inline `type` inside braces. Plain mixed
  value+type imports, unmarked, are preferred over two lines (tsc elides and esbuild drops unused
  names). Never two plain statements from one module; a deliberate `import type` + value/default
  pair from the same module is fine.

### Type safety

- Wrap callbacks passed to methods like `map`/`filter`/`forEach`/`setTimeout` —
  `array.map((item) => fn(item))`, never `array.map(fn)` — so types flow through. Event listeners
  are exempt: the original reference is needed to remove the listener.
- An assertion function (`asserts x is T`) cannot be called through a default-object property
  (TS2775). Return the validated value instead of asserting through an object.
- Never re-export a type; always reference the source.
- Never use `Omit` or `Exclude` — have one type extend the other.

### Comments & JSDoc

- Every function gets at least one sentence of JSDoc. Docs under 100 characters stay on _one_ line:
  `/** Like this. */` — never three.
- Omit @param for self-evident args (req/res/next/ws). Explanations _about_ an argument belong on
  its @param line, not in the description body.
- Say what something is before why it's that way.

### Names

- Boolean functions take auxiliary prefixes: singular subjects "is" (`isUnderAttack`), plural
  comparisons "are", capability checks "does"/"can".
- When a file is being touched anyway, misnomers lose to churn — rename.

### Deletions & logging

- Delete: commented-out code, dev-testing leftovers/constants, orphaned exports, bare debug console
  noise. Exception: documented dev tooling (e.g. latency knobs) stays, with its alternatives pruned
  to the active line plus at most a hint.
- Server side: a live console.log stays only if the event is rare AND worth knowing about; routine
  noise goes, errors belong in errLog via logEvents. Client side, be more lenient — the occasional
  log is genuinely useful for debugging there.
- Statements that must exceed the line length (long error strings) compress to one line with a
  trailing `// prettier-ignore`.

### During a refactor

- Behavior-identical unless told otherwise.
- After mass programmatic updates (scripted renames/replacements), auto-stage _only_ the files whose
  changes are purely mechanical import updates; never sweep in files you hand-edited — mixed files
  count as hand-edited.
- Pure function reorderings should land separately from content edits so diff hunks line up for
  review — unless the whole batch is being reviewed wholesale.
- `scripts/modules/move-module.ts` `git mv`s modules and rewrites every relative specifier from each
  file's _new_ home for you. Pass every move in _one_ run so they resolve against each other;
  renaming an import identifier afterwards is yours.
