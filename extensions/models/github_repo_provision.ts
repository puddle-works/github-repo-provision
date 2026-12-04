/**
 * @puddleworks/github-repo-provision — Provision GitHub repos and org secret access
 *
 * Report which puddle-works repos can reach each selected-visibility org Actions secret and, only when its inputs ask, create a protected puddle-works repo with a local clone or grant a repo access to named org secrets, recording the state before and after.
 *
 * Output: For each selected-visibility org Actions secret (or only the one named), the puddle-works repos that can reach it, or "No repository can use this secret."; when create or grant is given, also the before and after state read back from GitHub: the new repo visibility, its main branch protection and clone path, and each granted secret repo list. Secret values are never read.
 *
 * Out of scope:
 * - Removing a repo's access to a secret, or changing secret values
 * - Deleting or archiving repos
 * - Repos outside puddle-works
 * - Pushing code beyond what the template or README creates
 *
 * It reaches GitHub only through the gh CLI, signed in as an owner of
 * puddle-works, and reads secret names and the repos that can use them, never
 * a secret's value.
 *
 * @module
 */
import { z } from "npm:zod@4";

/** The one organisation this app works in. */
export const ORG = "puddle-works";

/** The answer when no repository can reach the secret asked about. */
export const WHEN_EMPTY = "No repository can use this secret.";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({
  cloneDir: z.string().min(1).describe(
    "Absolute path of the folder a created repo is cloned into, such as the home folder dev directory.",
  ),
});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  secret: z.string().default("").describe(
    "The org Actions secret to report on, such as SWAMP_API_KEY. Empty reports every selected-visibility secret in puddle-works.",
  ),
  create: z.string().default("").describe(
    "Name of a new puddle-works repo to create, protect and clone. Empty creates nothing.",
  ),
  template: z.string().default("").describe(
    "Template repo to create from, as owner/repo (such as puddle-works/puddle-template); used only with create. Empty starts the repo with a README.",
  ),
  visibility: z.string().default("private").describe(
    "public or private, for the repo create makes; used only with create.",
  ),
  grant: z.string().default("").describe(
    "Comma-separated org Actions secret names to give repo access to. Empty grants nothing.",
  ),
  repo: z.string().default("").describe(
    "The puddle-works repo grant gives access to. Empty means the repo create made in this run.",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/** One reported secret and the repos (full names, sorted) that can reach it. */
export const AccessSchema = z.object({
  kind: z.literal("access"),
  secret: z.string(),
  repos: z.array(z.string()),
});
/** One reported secret. */
export type Access = z.infer<typeof AccessSchema>;

/** How a branch is protected, as GitHub reports it. */
export const ProtectionSchema = z.object({
  requiresPullRequest: z.boolean(),
  requiredApprovals: z.number().int(),
  enforceAdmins: z.boolean(),
});
/** How a branch is protected. */
export type Protection = z.infer<typeof ProtectionSchema>;

/** A repo as read back from GitHub and the clone folder. */
export const RepoStateSchema = z.object({
  exists: z.boolean(),
  visibility: z.string().optional(),
  /** null: main is not protected, or has no main yet. */
  mainProtection: ProtectionSchema.nullable().optional(),
  /** null: there is no clone at the clone path. */
  clonePath: z.string().nullable().optional(),
});
/** A repo as read back. */
export type RepoState = z.infer<typeof RepoStateSchema>;

/** A repo this run created: before and after, read back. */
export const CreateChangeSchema = z.object({
  kind: z.literal("create"),
  repo: z.string(),
  template: z.string(),
  before: RepoStateSchema,
  /** null only when it could not be read back after a failed step. */
  after: RepoStateSchema.nullable(),
});
/** A repo this run created. */
export type CreateChange = z.infer<typeof CreateChangeSchema>;

/** Access to one secret this run granted: its repo list before and after. */
export const GrantChangeSchema = z.object({
  kind: z.literal("grant"),
  secret: z.string(),
  repo: z.string(),
  before: z.object({ repos: z.array(z.string()) }),
  /** null only when it could not be read back after a failed step. */
  after: z.object({ repos: z.array(z.string()) }).nullable(),
});
/** Access this run granted. */
export type GrantChange = z.infer<typeof GrantChangeSchema>;

/** The step that stopped the run, and why. */
export const FailureSchema = z.object({
  kind: z.literal("failure"),
  message: z.string(),
});
/** What stopped the run. */
export type Failure = z.infer<typeof FailureSchema>;

/** One thing a run reports, in the order it happened. */
export type Entry = Access | CreateChange | GrantChange | Failure;

/**
 * One run's result. For each selected-visibility org Actions secret (or only the one named), the puddle-works repos that can reach it, or "No repository can use this secret."; when create or grant is given, also the before and after state read back from GitHub: the new repo visibility, its main branch protection and clone path, and each granted secret repo list. Secret values are never read.
 *
 * `answer` holds the whole report as one text, or nothing when the one secret
 * asked about has no repo, so the recipe shows every repo rather than the
 * first 20 lines, and its empty answer otherwise.
 */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  items: z.array(AccessSchema),
  answer: z.array(z.object({ text: z.string() })).max(1),
  changes: z.array(z.discriminatedUnion("kind", [
    CreateChangeSchema,
    GrantChangeSchema,
  ])),
  error: z.string().optional(),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** What running a command gave. */
export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a command, with `stdin` written to it if given. */
export type Exec = (
  command: string,
  args: string[],
  options: { stdin?: string; timeoutMs: number },
) => Promise<CommandResult>;

/** What run reaches outside itself. Tests pass their own. */
export interface Deps {
  exec: Exec;
  /** Whether a path exists on this machine. */
  exists: (path: string) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
}

/** A read, kept short: the recipe answers within seconds. */
const READ_TIMEOUT_MS = 8_000;
/** A change, or a clone. */
const WRITE_TIMEOUT_MS = 120_000;
/** How long a new repo may take to get its main branch, in polls. */
const MAIN_POLLS = 30;
const MAIN_POLL_MS = 2_000;

/** Runs a command for real. */
export async function runCommand(
  command: string,
  args: string[],
  options: { stdin?: string; timeoutMs: number },
): Promise<CommandResult> {
  const signal = AbortSignal.timeout(options.timeoutMs);
  // swamp-quality-ignore deno-command: the gh CLI is how the app reaches GitHub, signed in as the org owner
  const child = new Deno.Command(command, {
    args,
    stdin: options.stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
    signal,
  }).spawn();
  if (options.stdin !== undefined) {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(options.stdin));
    await writer.close();
  }
  const out = await child.output();
  const text = new TextDecoder();
  return {
    code: out.code,
    stdout: text.decode(out.stdout),
    stderr: signal.aborted
      ? `${command} did not finish within ${options.timeoutMs / 1000} s`
      : text.decode(out.stderr),
  };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}

const LIVE: Deps = {
  exec: runCommand,
  exists: pathExists,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const REPO_NAME = /^[A-Za-z0-9._-]+$/;
const OWNER_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** A gh call that failed. */
class GhError extends Error {
  constructor(readonly args: string[], readonly result: CommandResult) {
    super(
      `gh ${args.slice(0, 3).join(" ")} failed: ${
        result.stderr.trim() || `exit ${result.code}`
      }`,
    );
  }
  get notFound(): boolean {
    return /\(HTTP 404\)/.test(this.result.stderr);
  }
}

async function gh(
  deps: Deps,
  args: string[],
  options: { stdin?: string; timeoutMs?: number } = {},
): Promise<string> {
  const result = await deps.exec("gh", args, {
    stdin: options.stdin,
    timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS,
  });
  if (result.code !== 0) throw new GhError(args, result);
  return result.stdout;
}

/** gh output, or null when GitHub says the thing is not there. */
async function ghOrNull(deps: Deps, args: string[]): Promise<string | null> {
  try {
    return await gh(deps, args);
  } catch (e) {
    if (e instanceof GhError && e.notFound) return null;
    throw e;
  }
}

function lines(text: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter((l) => l !== "");
}

/** The org's Actions secrets: name and visibility only. */
async function orgSecrets(deps: Deps): Promise<Map<string, string>> {
  const out = await gh(deps, [
    "api",
    "--paginate",
    `orgs/${ORG}/actions/secrets`,
    "--jq",
    ".secrets[] | [.name, .visibility] | @tsv",
  ]);
  return new Map(
    lines(out).map((l) => {
      const [name, visibility] = l.split("\t");
      return [name, visibility ?? ""];
    }),
  );
}

/** The repos (full names, sorted) a selected-visibility secret reaches. */
async function secretRepos(deps: Deps, secret: string): Promise<string[]> {
  const out = await gh(deps, [
    "api",
    "--paginate",
    `orgs/${ORG}/actions/secrets/${secret}/repositories`,
    "--jq",
    ".repositories[].full_name",
  ]);
  return lines(out).sort();
}

/** The repo's id, or null when it does not exist. */
async function repoId(deps: Deps, name: string): Promise<string | null> {
  const out = await ghOrNull(deps, [
    "api",
    `repos/${ORG}/${name}`,
    "--jq",
    ".id",
  ]);
  return out === null ? null : out.trim();
}

/** The repo read back: visibility, main's protection and its clone. */
async function repoState(
  deps: Deps,
  name: string,
  clonePath: string,
): Promise<RepoState> {
  const repo = await ghOrNull(deps, [
    "api",
    `repos/${ORG}/${name}`,
    "--jq",
    ".visibility",
  ]);
  if (repo === null) return { exists: false };
  const protection = await ghOrNull(deps, [
    "api",
    `repos/${ORG}/${name}/branches/main/protection`,
    "--jq",
    "[(.required_pull_request_reviews != null), (.required_pull_request_reviews.required_approving_review_count // 0), (.enforce_admins.enabled // false)] | @tsv",
  ]);
  let mainProtection: Protection | null = null;
  if (protection !== null) {
    const [pr, approvals, admins] = protection.trim().split("\t");
    mainProtection = {
      requiresPullRequest: pr === "true",
      requiredApprovals: Number(approvals) || 0,
      enforceAdmins: admins === "true",
    };
  }
  return {
    exists: true,
    visibility: repo.trim(),
    mainProtection,
    clonePath: await deps.exists(`${clonePath}/.git`) ? clonePath : null,
  };
}

/** Main's protection: pull requests required, admins included. */
const PROTECTION = {
  required_pull_request_reviews: { required_approving_review_count: 0 },
  enforce_admins: true,
  required_status_checks: null,
  restrictions: null,
};

function repoName(repo: string): string {
  const name = repo.startsWith(`${ORG}/`) ? repo.slice(ORG.length + 1) : repo;
  if (!REPO_NAME.test(name)) {
    throw new Error(
      `repo must be a ${ORG} repo, as NAME or ${ORG}/NAME: got "${repo}"`,
    );
  }
  return name;
}

/** What a run was asked to do, checked before anything changes. */
interface Asked {
  secret: string;
  create: string;
  template: string;
  visibility: "public" | "private";
  grant: string[];
  /** The repo grant gives access to, as NAME. */
  grantTo: string;
  /** True when grant names a repo that must exist already. */
  grantToExisting: boolean;
}

function check(args: RunArgs, settings: GlobalArgs): Asked {
  const secret = args.secret.trim();
  const create = args.create.trim();
  const template = args.template.trim();
  const visibility = args.visibility.trim();
  const repo = args.repo.trim();
  const grant = [
    ...new Set(
      args.grant.split(",").map((s) => s.trim()).filter((s) => s !== ""),
    ),
  ];
  for (const name of [secret, ...grant].filter((s) => s !== "")) {
    if (!SECRET_NAME.test(name)) {
      throw new Error(`"${name}" is not an org Actions secret name`);
    }
  }
  // GitHub keeps secret names in upper case and matches them in any case;
  // the router passes on the case the person typed.
  if (create !== "" && !REPO_NAME.test(create)) {
    throw new Error(`create must be a repo name: got "${create}"`);
  }
  if (template !== "" && create === "") {
    throw new Error("template is used only with create");
  }
  if (template !== "" && !OWNER_REPO.test(template)) {
    throw new Error(`template must be owner/repo: got "${template}"`);
  }
  if (visibility !== "public" && visibility !== "private") {
    throw new Error(
      `visibility must be public or private: got "${visibility}"`,
    );
  }
  if (repo !== "" && grant.length === 0) {
    throw new Error("repo is used only with grant");
  }
  if (grant.length > 0 && repo === "" && create === "") {
    throw new Error("grant needs repo, or create to grant the new repo");
  }
  if (create !== "" && !settings.cloneDir.startsWith("/")) {
    throw new Error(
      `cloneDir must be an absolute path: got "${settings.cloneDir}"`,
    );
  }
  return {
    secret: secret.toUpperCase(),
    create,
    template,
    visibility,
    grant: [...new Set(grant.map((s) => s.toUpperCase()))],
    grantTo: repo === "" ? create : repoName(repo),
    grantToExisting: repo !== "",
  };
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Report which puddle-works repos can reach each selected-visibility org Actions secret and, only when its inputs ask, create a protected puddle-works repo with a local clone or grant a repo access to named org secrets, recording the state before and after.
 *
 * Every input is checked before anything changes. A step that fails stops the
 * run: what changed so far comes back, then a `failure` entry saying why.
 */
export async function run(
  args: RunArgs,
  settings: GlobalArgs,
  deps: Deps = LIVE,
): Promise<Entry[]> {
  const asked = check(args, settings);
  const secrets = await orgSecrets(deps);
  for (const name of [asked.secret, ...asked.grant].filter((s) => s !== "")) {
    const visibility = secrets.get(name);
    if (visibility === undefined) {
      throw new Error(`${ORG} has no org Actions secret named ${name}`);
    }
    if (visibility !== "selected") {
      throw new Error(
        `${name} is visible to ${visibility} repos, not selected ones, so it has no repo list`,
      );
    }
  }
  const clonePath = `${settings.cloneDir.replace(/\/+$/, "")}/${asked.create}`;
  if (asked.template !== "") {
    const branch = await ghOrNull(deps, [
      "api",
      `repos/${asked.template}`,
      "--jq",
      ".default_branch",
    ]);
    if (branch === null) {
      throw new Error(`template ${asked.template} does not exist`);
    }
    if (branch.trim() !== "main") {
      throw new Error(
        `${asked.template}'s default branch is ${branch.trim()}, not main, so its repos could not be protected as asked`,
      );
    }
  }
  let grantId: string | null = null;
  if (asked.grantToExisting) {
    grantId = await repoId(deps, asked.grantTo);
    if (grantId === null) {
      throw new Error(`${ORG}/${asked.grantTo} does not exist`);
    }
  }
  if (asked.create !== "") {
    if (await repoId(deps, asked.create) !== null) {
      throw new Error(`${ORG}/${asked.create} already exists`);
    }
    if (await deps.exists(clonePath)) {
      throw new Error(`${clonePath} already exists`);
    }
  }

  const entries: Entry[] = [];
  if (asked.create !== "") {
    const full = `${ORG}/${asked.create}`;
    const change: CreateChange = {
      kind: "create",
      repo: full,
      template: asked.template,
      before: { exists: false },
      after: null,
    };
    entries.push(change);
    try {
      await gh(deps, [
        "repo",
        "create",
        full,
        `--${asked.visibility}`,
        ...(asked.template === ""
          ? ["--add-readme"]
          : ["--template", asked.template]),
      ], { timeoutMs: WRITE_TIMEOUT_MS });
      await waitForMain(deps, asked.create);
      await gh(deps, [
        "api",
        "-X",
        "PUT",
        `repos/${full}/branches/main/protection`,
        "--input",
        "-",
      ], { stdin: JSON.stringify(PROTECTION), timeoutMs: WRITE_TIMEOUT_MS });
      await gh(deps, ["repo", "clone", full, clonePath], {
        timeoutMs: WRITE_TIMEOUT_MS,
      });
    } catch (e) {
      change.after = await repoState(deps, asked.create, clonePath).catch(
        () => null,
      );
      entries.push({ kind: "failure", message: message(e) });
      return entries;
    }
    change.after = await repoState(deps, asked.create, clonePath);
  }

  if (asked.grant.length > 0) {
    const full = `${ORG}/${asked.grantTo}`;
    let id = grantId;
    try {
      id ??= await repoId(deps, asked.grantTo);
    } catch (e) {
      entries.push({ kind: "failure", message: message(e) });
      return entries;
    }
    if (id === null) {
      entries.push({ kind: "failure", message: `${full} does not exist` });
      return entries;
    }
    for (const secret of asked.grant) {
      const change: GrantChange = {
        kind: "grant",
        secret,
        repo: full,
        before: { repos: [] },
        after: null,
      };
      try {
        change.before.repos = await secretRepos(deps, secret);
        entries.push(change);
        await gh(deps, [
          "api",
          "-X",
          "PUT",
          `orgs/${ORG}/actions/secrets/${secret}/repositories/${id}`,
        ], { timeoutMs: WRITE_TIMEOUT_MS });
        change.after = { repos: await secretRepos(deps, secret) };
      } catch (e) {
        if (entries.at(-1) === change && change.after === null) {
          change.after = await secretRepos(deps, secret).then(
            (repos) => ({ repos }),
            () => null,
          );
        }
        entries.push({ kind: "failure", message: message(e) });
        return entries;
      }
    }
  }

  const report = asked.secret !== ""
    ? [asked.secret]
    : [...secrets].filter(([, v]) => v === "selected").map(([n]) => n).sort();
  for (const secret of report) {
    entries.push({
      kind: "access",
      secret,
      repos: await secretRepos(deps, secret),
    });
  }
  return entries;
}

async function waitForMain(deps: Deps, name: string): Promise<void> {
  for (let i = 0; i < MAIN_POLLS; i++) {
    const main = await ghOrNull(deps, [
      "api",
      `repos/${ORG}/${name}/branches/main`,
      "--jq",
      ".name",
    ]);
    if (main !== null) return;
    await deps.sleep(MAIN_POLL_MS);
  }
  throw new Error(
    `${ORG}/${name} has no main branch after ${
      (MAIN_POLLS * MAIN_POLL_MS) / 1000
    } s, so main was not protected or cloned`,
  );
}

/**
 * The whole report as one text, or null when the one secret asked about has
 * no repo (the recipe then gives its empty answer).
 */
export function answerText(secret: string, items: Access[]): string | null {
  const short = (repo: string) =>
    repo.startsWith(`${ORG}/`) ? repo.slice(ORG.length + 1) : repo;
  if (secret !== "") {
    const item = items.find((i) => i.secret === secret);
    if (item === undefined || item.repos.length === 0) return null;
    return [
      `${ORG} repos that can use ${secret} (${item.repos.length}):`,
      ...item.repos.map(short),
    ].join("\n");
  }
  if (items.length === 0) {
    return `${ORG} has no selected-visibility org Actions secrets.`;
  }
  return items.map((item) =>
    item.repos.length === 0
      ? `${item.secret}: ${WHEN_EMPTY}`
      : [`${item.secret} (${item.repos.length}):`, ...item.repos.map(short)]
        .join("\n")
  ).join("\n\n");
}

/** The result a run's entries give. */
export function resultOf(args: RunArgs, entries: unknown[]): Result {
  const typed = entries as Entry[];
  const items = typed.filter((e): e is Access => e.kind === "access");
  const failure = typed.find((e): e is Failure => e.kind === "failure");
  const text = failure
    ? null
    : answerText(args.secret.trim().toUpperCase(), items);
  return {
    args,
    items,
    answer: text === null ? [] : [{ text }],
    changes: typed.filter((e): e is CreateChange | GrantChange =>
      e.kind === "create" || e.kind === "grant"
    ),
    ...(failure ? { error: failure.message } : {}),
    ranAt: new Date().toISOString(),
  };
}

/** What the run method calls. Tests swap `run` here to check the wiring without the real behaviour. */
export const behaviour = { run };

/**
 * What a run will change, one line each, said before it starts. Empty for a
 * report.
 */
export function plannedChanges(args: RunArgs): string[] {
  const create = args.create.trim();
  const repo = args.repo.trim().replace(new RegExp(`^${ORG}/`), "") || create;
  const grant = [
    ...new Set(
      args.grant.split(",").map((s) => s.trim().toUpperCase()).filter((s) =>
        s !== ""
      ),
    ),
  ];
  return [
    ...(create === "" ? [] : [
      `Creating ${ORG}/${create} (${args.visibility.trim()}), protecting main and cloning it`,
    ]),
    ...(grant.length === 0
      ? []
      : [`Granting ${ORG}/${repo} access to ${grant.join(", ")}`]),
  ];
}

interface MethodContext {
  globalArgs: GlobalArgs;
  /** swamp always passes one; optional so a bare test context still runs. */
  logger?: {
    info: (message: string, values?: Record<string, unknown>) => void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** The `@puddleworks/github-repo-provision` model: one `run` method that writes one result. */
export const model = {
  type: "@puddleworks/github-repo-provision",
  version: "2026.12.04.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    result: {
      description:
        'For each selected-visibility org Actions secret (or only the one named), the puddle-works repos that can reach it, or "No repository can use this secret."; when create or grant is given, also the before and after state read back from GitHub: the new repo visibility, its main branch protection and clone path, and each granted secret repo list. Secret values are never read.',
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    run: {
      description:
        "Report which puddle-works repos can reach each selected-visibility org Actions secret and, only when its inputs ask, create a protected puddle-works repo with a local clone or grant a repo access to named org secrets, recording the state before and after.",
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        for (const line of plannedChanges(args)) context.logger?.info(line);
        const result = resultOf(
          args,
          await behaviour.run(args, context.globalArgs),
        );
        const handle = await context.writeResource("result", "result", result);
        if (result.error !== undefined) {
          throw new Error(
            `${result.error} (what changed before it is in the result data)`,
          );
        }
        return { dataHandles: [handle] };
      },
    },
  },
};
