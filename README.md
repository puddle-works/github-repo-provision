# Provision GitHub repos and org secret access

Report which puddle-works repos can reach each selected-visibility org Actions secret and, only when its inputs ask, create a protected puddle-works repo with a local clone or grant a repo access to named org secrets, recording the state before and after.

## For the user

Your builder will give you a one-line command to run it. It asks for the values below.

| What to enter | Kind | Default |
|---|---|---|
| The org Actions secret to report on, such as SWAMP_API_KEY. Empty reports every selected-visibility secret in puddle-works. | string | empty |
| Name of a new puddle-works repo to create, protect and clone. Empty creates nothing. | string | empty |
| Template repo to create from, as owner/repo (such as puddle-works/puddle-template); used only with create. Empty starts the repo with a README. | string | empty |
| public or private, for the repo create makes; used only with create. | string | `"private"` |
| Comma-separated org Actions secret names to give repo access to. Empty grants nothing. | string | empty |
| The puddle-works repo grant gives access to. Empty means the repo create made in this run. | string | empty |

**You get:** For each selected-visibility org Actions secret (or only the one named), the puddle-works repos that can reach it, or "No repository can use this secret."; when create or grant is given, also the before and after state read back from GitHub: the new repo visibility, its main branch protection and clone path, and each granted secret repo list. Secret values are never read.

## For the builder

Built by puddleworks-factory from the app spec `github-repo-provision`.
It reaches GitHub only through the `gh` CLI, signed in as an owner of
puddle-works, and never reads a secret's value. See [CLAUDE.md](CLAUDE.md) for
how it works, the bounded purpose and what is out of scope.

Spec: [where it was agreed](http://127.0.0.1:3002/requests/1a8a1724-f524-4cf6-8896-78d1d932f144), version 1, hash `17523f2495dac8a1458134317fa0f36fba544c13cd060fefbbb2382c87e1df8c`.

- Extension: `@puddleworks/github-repo-provision` in `extensions/models/github_repo_provision.ts`
- Entry point: workflow `@puddleworks/github-repo-provision` in
  `workflows/workflow-github-repo-provision.yaml`
- Recipe: `workflows/workflow-github-repo-provision-recipe.yaml` answers
  "which puddle-works repos can use SECRET" (report only)
- Delivery method: `packaged_script`

Create the model instance the workflow runs:

```bash
swamp model create @puddleworks/github-repo-provision github-repo-provision-model \
  --global-arg cloneDir=$HOME/dev
```

Run it:

```bash
swamp workflow run @puddleworks/github-repo-provision --input secret=SWAMP_API_KEY
swamp workflow run @puddleworks/github-repo-provision \
  --input create=new-app --input template=puddle-works/puddle-template \
  --input grant=SWAMP_API_KEY,SWAMP_SIGNIN_TOKEN
```

With no inputs it reports every selected-visibility secret and changes
nothing.

Test it:

```bash
DENO=$(swamp doctor extensions --json | jq -r '.denoPath')
$DENO check extensions/models/github_repo_provision.ts
$DENO test --allow-read extensions/models/
```

CI (`.github/workflows/ci.yml`) runs the tests and a publish dry run. The
dry run needs two repository secrets, `SWAMP_API_KEY` and
`SWAMP_SIGNIN_TOKEN`: `swamp auth token create` prints both.
