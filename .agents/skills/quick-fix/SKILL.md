---
name: quick-fix
description: Make small, clearly scoped fixes with only the checks relevant to the changed behavior; avoid unnecessary setup and unrelated test suites.
---

# Quick fix

Use this when the user asks for a quick, small fix with an obvious scope.
Implement the complete change surgically, keeping directly related call sites
and tests consistent.

## Keep validation proportional

1. Read the implementation and its direct callers/tests before editing.
2. Run the smallest check that verifies the changed behavior, plus formatting
   or type checks when relevant.
3. Do not run unrelated suites or start databases, services, containers, or
   other infrastructure just to satisfy a broad default test command. For
   example, a catalog sort option removal needs its focused web test; it does
   not need server tests or a PostgreSQL service.
4. If a focused check fails because required tooling is missing, restore the
   project's locked dependencies if appropriate. If unrelated infrastructure
   is unavailable, don't provision it; report the limitation and the checks
   that did pass.
5. Follow the user's explicit validation scope even when it is narrower than
   the repository's full-suite guidance. Don't claim unrun checks passed.

## Example

For a UI-only behavior change, run the focused test for that UI behavior and a
formatter check on changed files. Skip unrelated server tests and do not start
a database. If the user asks for full validation, or the change affects server
behavior, expand the checks to cover that scope.
