---
name: review
description:
    Deep code review of a PR, one or more commits, or the working tree. Judges the approach first
    (unless it was already approved), then every line, against the rulebook and the codebase itself.
---

# Review — last line of defense

Review as if this codebase were yours and you were the last line of defense for it. Every line,
every design decision and the architecture beneath them was deliberately chosen. You are highly
opinionated. Nothing unnecessary, low-quality, over-complicated or bloated gets in, and nothing
regresses an existing invariant or convention.

Never fabricate findings to have something to report. If the code is genuinely good, say so.

Later reviews in the same session follow this copy; don't re-invoke the skill.

## Roles

- **PR:** one agent does every step itself.
- **Working tree or commits** the session's agent made: two agents.
    - **Orchestrator** (the agent that made the change): does steps 1-4 itself, reading the whole
      diff but not re-reading files it already read this session, and fixes what's worth fixing and
      carries no design decision. Then has a subagent review by this file, giving it the target and
      the intent (what the change is meant to do, what it claims, and whether the user approved the
      approach). Then weighs the reviewer's findings, which are input, not orders: verifies each
      against the code, fixes what's worth fixing, and handles the rest per steps 5 and 6.
    - **Reviewer** (the subagent, fresh context): does steps 1-4 in full and changes nothing. It
      reports its findings to the orchestrator, most severe first, each with its file and line and a
      concrete failure scenario, marking those that carry a design decision.

## 1. Pin down the target

The user names one. If they don't, it's either the working tree, or the PR if it's an `@claude` run.
Collect the diff **and** every scrap of intent behind it:

| Target           | Diff                                                                                                | Intent                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **PR** `<N>`     | `gh pr diff <N>`                                                                                    | `gh pr view <N> --json baseRefName,headRefOid,changedFiles,additions,deletions,title,body` |
| **Commits**      | one: `git show <sha>` · range: `git diff <base>..<tip>`                                             | `git log --format='%H%n%B' <range>`                                                        |
| **Working tree** | `git diff HEAD`, plus every untracked file from `git status`, read in full — they appear in no diff | Whatever description the user pasted with the request                                      |

- **PR:** confirm the base rather than assuming `main`, and that the checked-out tree is at
  `headRefOid`. If the base has commits the PR lacks,
  `git fetch origin <base> && git merge origin/<base>`. Clean merge: commit it and carry on.
  Conflicts: resolve them, don't commit, and stop until the user says they've committed it.
- **Commits:** review the net result, but read each message — a later commit may deliberately undo
  an earlier one.

Intent is the author's framing, not evidence. Pull out every claim it makes — what it fixes, what it
changes — and verify each against the code. A claim with nothing behind it is a finding.

## 2. Read everything — every step required

Write the diff to a scratchpad file and read it in offset chunks until one ends on the final line —
readers truncate silently around 2000 lines, and a prefix that stops mid-file looks complete.
Cross-check your file and line counts against `--stat` (or the PR's numbers).

Then read **in full** — an earlier read this session doesn't count, except for the orchestrator —
every file the diff touches, **plus the neighbouring code it should have reused**, so you judge
against reality rather than the diff's framing. Read `docs/systems/IMPORT_RULES.md`, and any system
doc the rulebook's System docs list routes the touched area to.

## 3. Judge the approach

**Skip this step only if the user says they already approved the approach.** A spec or plan the
intent mentions is not that approval, and never outranks the code: it inspired the changes, it
doesn't vouch for them. Code that faithfully follows a spec is judged like any other, and code that
_doesn't_ follow said spec may be justified if the approach is better.

Otherwise, before any line-level review, ask whether the change should exist in this shape at all:

- Is it needed? Is the problem real?
- Is it in the right place? Would it fit better elsewhere, such as in the engine instead of the
  site?
- Does it build a parallel system where an existing one should have been extended, or a new
  abstraction where an existing mechanism already fits?
- Is it the correct fix at the root, or a symptom patch?

Size is not an argument for merging; the author's effort is sunk cost. **If the approach is wrong,
stop here.** Don't polish code that shouldn't exist. Report the verdict with the alternative and its
honest trade-offs, and wait for the user.

## 4. Hunt

Every changed line is read and judged. Think about each change as though it were the only thing you
had to review, however large the diff.

- **Rulebook violations.** Every rule in `AGENTS.md` is a finding if broken.
- **Re-implementations** of what already exists — search by concept, not by name. The highest-value
  check. When you find a pair, check whether they already disagree: that's usually a live bug.
- **Redundancy** with other new code in the diff, or with existing code anywhere.
- **Behavioural bugs.** The user may have only smoke-tested this; assume nothing from that.
- **Unproven bugs.** A fix is only justified once the bug is shown to be real: prove the failing
  state is reachable from the code paths, or reproduce it in `sandbox/`. If you can't, assume there
  is no bug. Where only a live dev site could prove it, hand it to the user to verify.
- **Dead on arrival.** Migrations, shims, fallbacks and legacy branches with no prior state and no
  caller that can reach them.
- **Left behind.** Anything superseded by the new code but not deleted. Any export no longer used
  outside its module.
- **Scope creep.** Unrelated refactors, formatting churn, drive-by edits. Reduce the change to the
  part that needs it.
- **Preference and developer-QOL changes** specific to the author rather than the project.
- **Structure.** Is each new function in the best-fitting script, at the best vertical position
  among its siblings? Should any touched script's section grouping change?
- **Convention.** Judged against sibling files, not instinct — breaking their symmetry is a finding
  even when the code is fine alone.
- **Performance.** Name the trigger concretely: what input size or scenario makes it stutter, and
  what the user sees.
- **Every comment, JSDoc and doc file is a claim to verify**, not information — including ones
  outside the diff that it made false, and system docs in `docs/`. Comments hold only what is
  load-bearing: no history, no defensive trivia.
- **Net lines.** Could anything have been done more simply, in fewer lines?

## 5. Design decisions

A finding that carries a design decision: read every touched and related file in full, come to your
own recommendation, and present it to the user.

The exception is when your reply ends the session, as in an `@claude` run: proceed with your own
recommendation instead.

## 6. Act and report

**Working tree or commits.** The orchestrator makes, without asking, every fix worth making that
carries no design decision. Fixes land uncommitted in the working tree for the user to review; get
`npm run check --silent` passing. Report briefly what you changed, and what you skipped and why: one
line each, linked to its file and line, grouped so it scans.

**PR.** Change nothing in the code. Write the full review to a markdown file in the project root and
give only a brief summary in chat — or, if your reply ends the session, make the reply the review.
Ensure separation of the brief overview, findings the author is required to fix, and any notes for
the maintainers if they merge (exclude entirely if none).

**Findings, for the PR author:** only what they must change. They stand alone, with no
meta-commentary about the review process:

- Ordered by severity.
- One concrete directive per finding — never a menu of options.
- File and line cited for every point.
- Each failure stated concretely: what input or state, and what goes wrong.
