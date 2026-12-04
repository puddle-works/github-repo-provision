<!-- BEGIN swamp managed section - DO NOT EDIT -->
# Swamp

This repository is managed with [swamp](https://github.com/swamp-club/swamp).

## Rules

1. **Search before you build.** To use a behavior the repo already has, run it — `swamp behavior list <keyword> --json` shows its methods and arguments. When building new automation for AWS, APIs, or any external service: (a) search community extensions with `swamp extension search <query>` — prefer `@swamp/*` official extensions first, (b) search local/installed types with `swamp behavior type search <query>`, (c) if a community extension exists, install it with `swamp extension pull <package>` instead of building from scratch, (d) extend an existing type if it covers the domain but lacks the method you need, (e) only create a custom extension behavior in `extensions/models/` as a last resort. Use the `swamp` skill for guidance. The `command/shell` behavior is ONLY for ad-hoc one-off shell commands, NEVER for wrapping CLI tools or building integrations.
2. **Extend, don't be clever.** When a behavior covers the domain but lacks the method you need, extend it with `export const extension` — don't bypass it with shell scripts, CLI tools, or multi-step hacks. One method, one purpose. Use `swamp behavior type describe <type> --json` to check available methods.
3. **Use the data model.** Once data exists in a behavior (via `lookup`, `start`, `sync`, etc.), reference it with CEL expressions. Don't re-fetch data that's already available.
4. **CEL expressions everywhere.** Wire behaviors together with CEL expressions. Always prefer `data.latest("<name>", "<dataName>").attributes.<field>` over the deprecated `model.<name>.resource.<spec>.<instance>.attributes.<field>` pattern.
5. **Verify before destructive operations.** Always `swamp behavior get <name> --json` and verify resource IDs before running delete/stop/destroy methods.
6. **Prefer fan-out methods over loops.** When operating on multiple targets, use a single method that handles all targets internally (factory pattern) rather than looping N separate `swamp behavior run` calls against the same behavior. Multiple parallel calls against the same behavior contend on the per-behavior lock, causing timeouts. A single fan-out method acquires the lock once and produces all outputs in one execution. Check `swamp behavior type describe` for methods that accept filters or produce multiple outputs.
7. **Extension npm deps are bundled; pin them.** Swamp's bundler inlines all npm packages (except zod) into extension bundles at bundle time. When the extension has a `deno.json`, the `deno.lock` beside it decides which versions are bundled; otherwise the registry's current release does. Always pin explicit versions in `npm:` and `jsr:` import specifiers (e.g., `npm:lodash-es@4.17.21`) — `swamp extension push` warns on unpinned and range specifiers.
8. **Reports for reusable data pipelines.** When the task involves building a repeatable pipeline to transform, aggregate, or analyze behavior output (security reports, cost analysis, compliance checks, summaries), create a report extension. Use the `swamp` skill for guidance.
9. **"Workflow" means a swamp workflow.** In this repository the word "workflow" (and "create/run/execute/validate/debug workflow", "automate", "orchestrate", "automated/nightly job") refers to a swamp workflow — a declarative YAML DAG of behavior-method steps authored via `swamp workflow create`. Load and follow the `swamp` skill for these requests. Do NOT interpret these as a request to build an agent task list, spin up worktrees, or schedule a cron/remote agent. Only use those orchestration mechanisms when the user explicitly names one (e.g. "task list", "subagent", "worktree", "cron", "remote agent") or explicitly asks you to do the work yourself step by step rather than author a swamp workflow.
10. **Use swamp, don't bypass it.** Always work through swamp commands — don't go around them with raw shell tools. Use `swamp data query` to find data, not `grep`/`find` on `.swamp/` files. Use behavior methods to interact with resources, not `curl`/`aws`/`gcloud`/`kubectl` when a behavior type already wraps that API — check with `swamp behavior type search`. Learn a behavior's methods and arguments from `swamp behavior list <keyword> --json` or `swamp behavior type describe <type> --compact --json`; use `swamp help` for a flag you have not seen or when a command is rejected, not guesswork. Composing with swamp output is fine (e.g. piping `--json` through `jq`) — the anti-pattern is bypassing swamp entirely.
11. **Inspect reports after failures.** When a behavior method or workflow run fails, inspect its generated reports before retrying or changing definitions. Reports run even on failure and capture structured diagnostics — error messages, execution status, arguments, and data output pointers. Use `swamp report get @swamp/method-summary --model <model> --json` for method failures or `swamp report get @swamp/workflow-summary --workflow <workflow> --json` for workflow failures. Run `swamp help report get` to confirm current retrieval syntax.

## Skills

**IMPORTANT:** Always load swamp skills, even when in plan mode. The skills provide
essential context for working with this repository.

- `swamp` - Swamp CLI — behaviors, workflows, data, vaults, extensions, publishing, repos, reports, issues, and troubleshooting
- `swamp-getting-started` - Interactive onboarding for new swamp users

## Getting Started

If you were asked to read a task brief under `tasks/` (a file whose first
line is `<!-- swamp start brief v1 -->`), read that brief, then invoke the
`swamp-getting-started` skill and follow it from its brief entry point.

If the user is new to swamp or asks to get started, or a swamp command you
run shows this repository has no behaviors yet, invoke the
`swamp-getting-started` skill. It checks for existing behaviors itself and walks
new users through an interactive onboarding tutorial.

Otherwise, use the `swamp` skill to work with swamp behaviors.

## Commands

Use `swamp --help` to see available commands. For a machine-readable JSON
schema of the CLI (commands, options, arguments) intended for agent
consumption, run `swamp help [<command>...]` — e.g. `swamp help` returns
the full tree, and `swamp help behavior run` scopes to a subtree.

Behaviors (formerly models) are managed with `swamp behavior` — e.g.
`swamp behavior run <name> <method>` (or
`swamp behavior run @<type> <method> <name>` to run against a type
directly). Every `swamp model …` spelling remains supported.
<!-- END swamp managed section -->

## Puddle repo

This repo is a puddle made from `puddle-works/puddle-template` ([ADR-004][adr]).
It holds one puddle: one extension with one bounded purpose.

- `make test` runs every test in `extensions/models/`. One of them checks that
  each workflow is a `workflow-*.yaml` file with its own UUID `id`; swamp skips
  any other file without a word.
- `make contracts-check` and `make guardrails-check` run the shared checks from
  puddle-tooling. Every workflow in `workflows/` needs `maxReruns` and
  `maxWallClock` tags, and a workflow that reads another model's data with
  `data.latest` needs an entry in `contracts.ts`.
- `make publish VISIBILITY=private DRY_RUN=1` runs the publish dry run. Never
  push with `--yes`; `VISIBILITY` must equal `visibility:` in `manifest.yaml`.
- Review reports live in `swamp-extension-review/` and are committed with the
  version they review. `.claude/settings.json` asks before each adversarial
  review round starts, since a round costs a fresh agent: a build has two at
  most, publish included, as Factory's `round` counts them.
- `example.ts`, its test and `workflows/workflow-example.yaml` are
  placeholders. Replace them; do not extend them.
- A web UI is Preact rendered on the server, written with `h()` in `.ts`,
  because the swamp registry rejects `.tsx`. Capture's page works this way
  ([ADR-006][ui]).

[adr]: https://github.com/puddle-works/puddleworks-apps/blob/main/docs/adr/ADR-004-one-repo-per-puddle.md
[ui]: https://github.com/puddle-works/puddleworks-capture/blob/main/docs/adr/ADR-006-preact-on-the-server.md

<!-- BEGIN puddleworks-factory app section -->
# github-repo-provision

Provision GitHub repos and org secret access. Built by puddleworks-factory from the app spec `github-repo-provision`;
the specification below was agreed before it was handed over.

Spec: [where it was agreed](http://127.0.0.1:3002/requests/1a8a1724-f524-4cf6-8896-78d1d932f144), version 1, hash `17523f2495dac8a1458134317fa0f36fba544c13cd060fefbbb2382c87e1df8c`.

## Bounded purpose

Report which repos in a GitHub organisation can reach each of its selected-visibility org Actions secrets and, only when its inputs ask, create a protected repo in that organisation with a local clone or grant a repo access to named org secrets, recording the state before and after.

## Inputs (the run form)

- `org` (string, required) — The GitHub organisation to work in, such as acme. Its owner must run it, or a token with admin:org.
- `secret` (string, empty) — The org Actions secret to report on, such as DEPLOY_KEY. Empty reports every selected-visibility secret in the organisation.
- `create` (string, empty) — Name of a new repo to create in the organisation, protect and clone. Empty creates nothing.
- `template` (string, empty) — Template repo to create from, as owner/repo (such as acme/starter); used only with create. Empty starts the repo with a README.
- `visibility` (string, `"private"`) — public or private, for the repo create makes; used only with create.
- `grant` (string, empty) — Comma-separated org Actions secret names to give repo access to. Empty grants nothing.
- `repo` (string, empty) — The repo in the organisation that grant gives access to, as NAME or ORG/NAME. Empty means the repo create made in this run.

## Settings (set once per model instance)

- `cloneDir` — Absolute path of the folder a created repo is cloned into, such as a src folder in your home folder.

## Output

For each selected-visibility org Actions secret (or only the one named), the repos in the organisation that can reach it, or "No repository can use this secret."; when create or grant is given, also the before and after state read back from GitHub: the new repo visibility, its main branch protection and clone path, and each granted secret repo list. Secret values are never read.

## Out of scope

- Removing a repo's access to a secret, or changing secret values
- Deleting or archiving repos
- Repos outside the organisation named in `org`
- Pushing code beyond what the template or README creates

Anything on this list, or anything beyond the purpose above, needs a new
spec. Do not add it here, and do not add permissions or secrets the
settings above do not name.

## Finishing the draft

1. Replace the `run` stub in `extensions/models/github_repo_provision.ts` with the
   real behaviour. Keep the argument names: the workflow and the run form
   depend on them.
2. Give `ResultSchema.items` the shape of the output above, and add tests for
   the behaviour to `extensions/models/github_repo_provision_test.ts`. Leave the
   generated tests as they are: they stub `run`, so they keep passing. Tests
   of the behaviour call `run` directly with working settings.
3. If the tests need permissions (`--allow-read`, `--allow-net`, …), add the
   same flags to the "Test it" command in `README.md` and to the test commands
   in `.github/workflows/ci.yml`, and, if the repo has a `Makefile`, to its
   `test` target.
4. `deno check` and `deno test` must pass before review.

A web UI is Preact rendered on the server, written with `h()` in `.ts`,
because the swamp registry rejects `.tsx`. The Factory's viewer works this
way.

## Recipe

These phrases were agreed for this app, for one organisation; the recipe
takes any organisation in the same place:

- "which puddle-works repos can use SWAMP_API_KEY": Each puddle-works repo that can reach the org Actions secret SWAMP_API_KEY.
- "which puddle-works repos can use SWAMP_SIGNIN_TOKEN": Each puddle-works repo that can reach the org Actions secret SWAMP_SIGNIN_TOKEN.

So "which acme repos can use DEPLOY_KEY" works too.
`workflows/workflow-github-repo-provision-recipe.yaml` sends them to `run`,
passing only `org` and `secret` (the two captured words), so a recipe run
reports and never creates or grants. Its pattern takes any secret name, in any case: GitHub
matches secret names in any case, and `run` upper-cases them. The whole answer
is one text in `answer`, because a secret can reach more than the 20 lines
`each` shows; with no repo, the recipe's `empty` is "No repository can use this
secret."

The manifest is labelled `effects-write`, because `run` can create and grant,
so the router asks before the recipe runs. A recipe run makes only read calls.

Whoever installs it needs the model instance `github-repo-provision-model`, and
`gh` signed in as an owner of the organisation it asks about, with the
`admin:org` scope.

## How it works

`run` reaches GitHub only through the `gh` CLI (`Deno.Command`, accepted as the
`deno-command` warning in the Makefile and CI), and never reads a secret's
value: only secret names, their visibility and the repos that can use them.

1. Every input is checked before anything changes: `org` is a GitHub
   organisation name, its org secrets can be read, secret names exist with
   selected visibility, a template exists with `main` as its default branch,
   the repo to grant exists, and the repo and clone folder to create don't.
   Only GitHub's 404 counts as "absent"; any other failure stops the run.
2. Create: `gh repo create`, wait for `main`, protect it (pull requests with 0
   approvals, admins included), `gh repo clone`, then read it back.
3. Grant: each secret's repo list before, the grant, and the list after.
4. Report last, so it shows the state after any change.

A step that fails stops the run: the result keeps the changes so far, read back,
and `error`, then the method fails.

<!-- END puddleworks-factory app section -->
