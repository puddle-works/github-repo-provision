# Provision GitHub repos and org secret access

Report which repos in a GitHub organisation can reach each of its selected-visibility org Actions secrets and, only when its inputs ask, create a protected repo in that organisation with a local clone or grant a repo access to named org secrets, recording the state before and after.

It works on any organisation you own: name it with `org` on every run.

## For the user

You need the [`gh` CLI](https://cli.github.com), signed in as an owner of the
organisation, with the `admin:org` scope (`gh auth refresh -s admin:org`).
Reading which repos can use an org secret needs it.

| What to enter | Name | Kind | Default |
|---|---|---|---|
| The GitHub organisation to work in, such as acme. | `org` | string | required |
| The org Actions secret to report on, such as DEPLOY_KEY. Empty reports every selected-visibility secret in the organisation. | `secret` | string | empty |
| Name of a new repo to create in the organisation, protect and clone. Empty creates nothing. | `create` | string | empty |
| Template repo to create from, as owner/repo (such as acme/starter); used only with create. Empty starts the repo with a README. | `template` | string | empty |
| public or private, for the repo create makes; used only with create. | `visibility` | string | `"private"` |
| Comma-separated org Actions secret names to give repo access to. Empty grants nothing. | `grant` | string | empty |
| The repo in the organisation that grant gives access to, as NAME or ORG/NAME. Empty means the repo create made in this run. | `repo` | string | empty |

**You get:** For each selected-visibility org Actions secret (or only the one named), the repos in the organisation that can reach it, or "No repository can use this secret."; when create or grant is given, also the before and after state read back from GitHub: the new repo visibility, its main branch protection and clone path, and each granted secret repo list. Secret values are never read.

A created repo has `main` protected: pull requests required, admins included.
A template must have `main` as its default branch.

Install it and create the model instance the workflows run, with the folder
new repos are cloned into:

```bash
swamp extension pull @puddleworks/github-repo-provision
swamp model create @puddleworks/github-repo-provision github-repo-provision-model \
  --global-arg cloneDir=$HOME/src
```

Run it:

```bash
# Report: which repos can use each selected-visibility secret
swamp workflow run @puddleworks/github-repo-provision --input org=acme
swamp workflow run @puddleworks/github-repo-provision --input org=acme --input secret=DEPLOY_KEY

# Create acme/new-app from a template, protect main, clone it, grant it two secrets
swamp workflow run @puddleworks/github-repo-provision --input org=acme \
  --input create=new-app --input template=acme/starter \
  --input grant=DEPLOY_KEY,NPM_TOKEN

# Grant an existing repo access to a secret
swamp workflow run @puddleworks/github-repo-provision --input org=acme \
  --input grant=DEPLOY_KEY --input repo=web
```

With only `org` it reports every selected-visibility secret and changes
nothing. Every input is checked before anything changes.

## For the builder

Built by puddleworks-factory from the app spec `github-repo-provision`.
It reaches GitHub only through the `gh` CLI, signed in as whoever runs it, and
never reads a secret's value. See [CLAUDE.md](CLAUDE.md) for how it works, the
bounded purpose and what is out of scope.

Spec: [where it was agreed](http://127.0.0.1:3002/requests/1a8a1724-f524-4cf6-8896-78d1d932f144) (a local Capture page), version 1, hash `17523f2495dac8a1458134317fa0f36fba544c13cd060fefbbb2382c87e1df8c`.

The spec copy here has a local folder path replaced with "the clone folder" in five fields, so it does not reproduce the agreed hash `17523f24…df8c`. The agreed text is held in Capture.

- Extension: `@puddleworks/github-repo-provision` in `extensions/models/github_repo_provision.ts`
- Entry point: workflow `@puddleworks/github-repo-provision` in
  `workflows/workflow-github-repo-provision.yaml`
- Recipe: `workflows/workflow-github-repo-provision-recipe.yaml` answers
  "which ORG repos can use SECRET" (report only)
- Delivery method: `packaged_script`

Test it:

```bash
DENO=$(swamp doctor extensions --json | jq -r '.denoPath')
$DENO check extensions/models/github_repo_provision.ts
$DENO test --allow-read extensions/models/
```

CI (`.github/workflows/ci.yml`) runs the tests and a publish dry run. The
dry run needs two repository secrets, `SWAMP_API_KEY` and
`SWAMP_SIGNIN_TOKEN`: `swamp auth token create` prints both.
