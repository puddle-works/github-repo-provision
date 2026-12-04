/**
 * Tests for @puddleworks/github-repo-provision.
 *
 * Run with the "Test it" command in README.md.
 *
 * @module
 */
import {
  assertEquals,
  assertMatch,
  assertRejects,
} from "jsr:@std/assert@1.0.19";
import { assertSpyCallArgs, stub } from "jsr:@std/testing@1.0.21/mock";
import { parse as parseYaml } from "jsr:@std/yaml@1.0.10";
import {
  behaviour,
  type CommandResult,
  type CreateChange,
  type Deps,
  type GlobalArgs,
  GlobalArgsSchema,
  model,
  resultOf,
  ResultSchema,
  run,
  type RunArgs,
  RunArgsSchema,
  WHEN_EMPTY,
} from "./github_repo_provision.ts";

/** Values for the required inputs. */
const REQUIRED = { org: "acme" };

/**
 * Placeholders that only need to pass the schema: these tests stub `run`.
 * Tests of the real behaviour call `run` with working settings of their own.
 */
const SETTINGS: GlobalArgs = { cloneDir: "example" };

Deno.test("model type matches the app spec", () => {
  assertEquals(model.type, "@puddleworks/github-repo-provision");
});

Deno.test("run arguments are exactly the specification inputs", () => {
  assertEquals(Object.keys(RunArgsSchema.shape).sort(), [
    "create",
    "grant",
    "org",
    "repo",
    "secret",
    "template",
    "visibility",
  ]);
});

Deno.test("run arguments apply the specification defaults", () => {
  assertEquals(RunArgsSchema.parse(REQUIRED), {
    org: "acme",
    secret: "",
    create: "",
    template: "",
    visibility: "private",
    grant: "",
    repo: "",
  });
});

Deno.test("run arguments reject values of the wrong type", () => {
  const wrong: Array<[string, unknown]> = [
    ["org", 1],
    ["secret", 1],
    ["create", 1],
    ["template", 1],
    ["visibility", 1],
    ["grant", 1],
    ["repo", 1],
  ];
  for (const [name, value] of wrong) {
    assertEquals(
      RunArgsSchema.safeParse({ ...REQUIRED, [name]: value }).success,
      false,
      name,
    );
  }
});

Deno.test("org has no default: every run names its organisation", () => {
  assertEquals(RunArgsSchema.safeParse({}).success, false);
});

Deno.test("every setting must be set", () => {
  assertEquals(GlobalArgsSchema.safeParse({}).success, false);
  assertEquals(GlobalArgsSchema.safeParse(SETTINGS).success, true);
});

Deno.test("run writes one result resource with the arguments it ran with", async () => {
  using runStub = stub(behaviour, "run", () => Promise.resolve([]));
  const args = RunArgsSchema.parse(REQUIRED);
  const writes: Array<{ specName: string; data: Record<string, unknown> }> = [];
  const out = await model.methods.run.execute(args, {
    globalArgs: SETTINGS,
    writeResource: (specName, name, data) => {
      writes.push({ specName, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(out.dataHandles.length, 1);
  assertSpyCallArgs(runStub, 0, [args, SETTINGS]);
  assertEquals(writes.length, 1);
  assertEquals(writes[0].specName, "result");
  assertEquals(writes[0].data.args, args);
  assertEquals(ResultSchema.safeParse(writes[0].data).success, true);
});

// --- The behaviour, against a fake GitHub ------------------------------------

/** One gh call the fake saw. */
interface Call {
  args: string[];
  stdin?: string;
  timeoutMs: number;
}

/** A small GitHub: one organisation's repos and org secrets, served as gh serves them. */
class FakeGitHub {
  calls: Call[] = [];
  secrets = new Map<string, { visibility: string; repos: Set<string> }>();
  repos = new Map<
    string,
    {
      id: number;
      visibility: string;
      main: boolean;
      protection: Record<string, unknown> | null;
    }
  >();
  paths = new Set<string>();
  /** Polls of branches/main a templated repo answers 404 to before main appears. */
  templateDelay = 1;
  /** A call whose args start with this fails, as GitHub refusing it. */
  failOn: string | null = null;
  nextId = 1000;
  /** Template repos and their default branch. */
  templates = new Map([["puddle-works/puddle-template", "main"]]);

  constructor(
    secrets: Record<string, string[]> = {},
    repos: string[] = [],
    /** The organisation it serves; any other one is not found. */
    readonly org = "puddle-works",
  ) {
    for (const name of repos) this.addRepo(name);
    for (const [name, list] of Object.entries(secrets)) {
      this.secrets.set(name, {
        visibility: "selected",
        repos: new Set(list.map((r) => `${this.org}/${r}`)),
      });
      for (const r of list) if (!this.repos.has(r)) this.addRepo(r);
    }
  }

  addRepo(name: string, visibility = "private") {
    this.repos.set(name, {
      id: this.nextId++,
      visibility,
      main: true,
      protection: null,
    });
  }

  deps(): Deps {
    return {
      exec: (command, args, options) => {
        assertEquals(command, "gh");
        this.calls.push({
          args,
          stdin: options.stdin,
          timeoutMs: options.timeoutMs,
        });
        return Promise.resolve(this.serve(args, options.stdin));
      },
      exists: (path) => Promise.resolve(this.paths.has(path)),
      sleep: () => Promise.resolve(),
    };
  }

  /** A pattern with ORG standing for this organisation. */
  private rx(source: string): RegExp {
    return new RegExp(source.replaceAll("ORG", this.org));
  }

  private ok(stdout: string): CommandResult {
    return { code: 0, stdout, stderr: "" };
  }

  private notFound(): CommandResult {
    return { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
  }

  private serve(args: string[], stdin?: string): CommandResult {
    const line = args.join(" ");
    if (this.failOn !== null && line.startsWith(this.failOn)) {
      return { code: 1, stdout: "", stderr: "gh: Forbidden (HTTP 403)" };
    }
    let m: RegExpMatchArray | null;
    if ((m = line.match(/(?:^| )orgs\/([\w.-]+)\//)) && m[1] !== this.org) {
      return this.notFound();
    }
    if (
      line ===
        `api --paginate orgs/${this.org}/actions/secrets --jq .secrets[] | [.name, .visibility] | @tsv`
    ) {
      return this.ok(
        [...this.secrets].map(([n, s]) => `${n}\t${s.visibility}\n`).join(""),
      );
    }
    if (
      (m = line.match(
        this.rx(
          String
            .raw`^api --paginate orgs/ORG/actions/secrets/(\w+)/repositories --jq \.repositories\[\]\.full_name$`,
        ),
      ))
    ) {
      const s = this.secrets.get(m[1]);
      if (!s) return this.notFound();
      return this.ok([...s.repos].map((r) => `${r}\n`).join(""));
    }
    if (
      (m = line.match(
        this.rx(
          String
            .raw`^api -X PUT orgs/ORG/actions/secrets/(\w+)/repositories/(\d+)$`,
        ),
      ))
    ) {
      const s = this.secrets.get(m[1]);
      const repo = [...this.repos].find(([, r]) => r.id === Number(m![2]));
      if (!s || !repo) return this.notFound();
      s.repos.add(`${this.org}/${repo[0]}`);
      return this.ok("");
    }
    if (
      (m = line.match(
        this.rx(
          String.raw`^api repos/([\w.-]+/[\w.-]+) --jq \.default_branch$`,
        ),
      ))
    ) {
      const branch = this.templates.get(m[1]);
      return branch === undefined ? this.notFound() : this.ok(`${branch}\n`);
    }
    if (
      (m = line.match(
        this.rx(String.raw`^api repos/ORG/([\w.-]+) --jq \.(id|visibility)$`),
      ))
    ) {
      const r = this.repos.get(m[1]);
      if (!r) return this.notFound();
      return this.ok(`${m[2] === "id" ? r.id : r.visibility}\n`);
    }
    if (
      (m = line.match(
        this.rx(
          String.raw`^api repos/ORG/([\w.-]+)/branches/main --jq \.name$`,
        ),
      ))
    ) {
      const r = this.repos.get(m[1]);
      if (!r?.main) {
        if (r && --this.templateDelay < 0) r.main = true;
        return this.notFound();
      }
      return this.ok("main\n");
    }
    if (
      (m = line.match(
        this.rx(
          String.raw`^api repos/ORG/([\w.-]+)/branches/main/protection --jq `,
        ),
      ))
    ) {
      const p = this.repos.get(m[1])?.protection;
      if (!p) return this.notFound();
      const pr = p.required_pull_request_reviews as
        | { required_approving_review_count: number }
        | null;
      return this.ok(
        `${pr !== null}\t${
          pr?.required_approving_review_count ?? 0
        }\t${p.enforce_admins}\n`,
      );
    }
    if (
      (m = line.match(
        this.rx(
          String
            .raw`^api -X PUT repos/ORG/([\w.-]+)/branches/main/protection --input -$`,
        ),
      ))
    ) {
      const r = this.repos.get(m[1]);
      if (!r?.main) return this.notFound();
      r.protection = JSON.parse(stdin ?? "null");
      return this.ok("{}");
    }
    if (
      (m = line.match(
        this.rx(
          String
            .raw`^repo create ORG/([\w.-]+) --(public|private) (--add-readme|--template [\w.-]+/[\w.-]+)$`,
        ),
      ))
    ) {
      if (this.repos.has(m[1])) {
        return { code: 1, stdout: "", stderr: "name already exists" };
      }
      this.addRepo(m[1], m[2]);
      this.repos.get(m[1])!.main = m[3] === "--add-readme";
      return this.ok(`https://github.com/${this.org}/${m[1]}\n`);
    }
    if (
      (m = line.match(this.rx(String.raw`^repo clone ORG/([\w.-]+) (/\S+)$`)))
    ) {
      if (!this.repos.has(m[1])) return this.notFound();
      this.paths.add(m[2]);
      this.paths.add(`${m[2]}/.git`);
      return this.ok("");
    }
    throw new Error(`the fake gh does not serve: gh ${line}`);
  }

  /** Whether any call could change GitHub or this machine. */
  writes(): string[] {
    return this.calls.map((c) => c.args.join(" ")).filter((l) =>
      / -X /.test(` ${l} `) || l.startsWith("repo ")
    );
  }
}

const CLONE_DIR = "/srv/clones";
const LIVE_SETTINGS: GlobalArgs = { cloneDir: CLONE_DIR };
const args = (given: Partial<RunArgs>): RunArgs =>
  RunArgsSchema.parse({ org: "puddle-works", ...given });

/** Runs the behaviour, then turns its entries into the result execute writes. */
async function runFor(gh: FakeGitHub, given: Partial<RunArgs>) {
  const a = args(given);
  return resultOf(a, await run(a, LIVE_SETTINGS, gh.deps()));
}

// --- The recipe, as @puddleworks/recipes reads and renders it ----------------

const root = new URL("../../", import.meta.url);
const recipeWorkflow = parseYaml(
  await Deno.readTextFile(
    new URL("workflows/workflow-github-repo-provision-recipe.yaml", root),
  ),
) as {
  inputs: { properties: Record<string, unknown> };
  tags: Record<string, string>;
  jobs: Array<{
    steps: Array<{
      task: {
        type: string;
        modelIdOrName: string;
        methodName: string;
        inputs: Record<string, unknown>;
      };
    }>;
  }>;
};
const recipe = JSON.parse(recipeWorkflow.tags.puddlerouterRecipe);

/** As @puddleworks/recipes matches a turn: whole turn, any case, spaces collapsed. */
function routerCaptures(turn: string): string[] | null {
  const m = new RegExp(`^(?:${recipe.pattern})$`, "i").exec(
    turn.trim().replace(/\s+/g, " "),
  );
  return m === null ? null : m.slice(1);
}

/** As @puddleworks/recipes renders a result (its `fill` and `render`). */
function routerRenders(attrs: Record<string, unknown>): string {
  const pick = (v: unknown, path: string) =>
    path.split(".").reduce<unknown>(
      (o, k) => (typeof o === "object" && o !== null
        ? (o as Record<string, unknown>)[k]
        : undefined),
      v,
    );
  const fill = (t: string, data: unknown) =>
    t.replace(/\{([\w.]+)\}/g, (_w, p) => String(pick(data, p) ?? ""));
  const list = pick(attrs, recipe.each.path) as unknown[];
  if (list.length === 0) return recipe.empty;
  const lines = list.slice(0, 20).map((item) => fill(recipe.each.line, item))
    .join("\n");
  return fill(recipe.template, { ...attrs, count: list.length, lines });
}

const many = Array.from(
  { length: 23 },
  (_, i) => `app-${String(i).padStart(2, "0")}`,
);

Deno.test("AC1, AC2: each agreed phrase reaches the recipe with its org and secret as words", () => {
  assertEquals(
    routerCaptures("which puddle-works repos can use SWAMP_API_KEY"),
    ["puddle-works", "SWAMP_API_KEY"],
  );
  assertEquals(
    routerCaptures("Which puddle-works repos can use SWAMP_SIGNIN_TOKEN?"),
    ["puddle-works", "SWAMP_SIGNIN_TOKEN"],
  );
  assertEquals(
    routerCaptures("which acme-labs repos can use DEPLOY_KEY"),
    ["acme-labs", "DEPLOY_KEY"],
  );
  assertEquals(routerCaptures("create a puddle-works repo"), null);
  assertEquals(recipe.inputs, {
    org: { capture: 1, as: "word" },
    secret: { capture: 2, as: "word" },
  });
});

// Each test is named in full, so the acceptance map can name it.
async function listsEveryRepoThatCanReach(secret: string) {
  const gh = new FakeGitHub({ [secret]: many, OTHER: ["elsewhere"] });
  const result = await runFor(gh, { secret });
  assertEquals(result.items, [{
    kind: "access",
    secret,
    repos: many.map((r) => `puddle-works/${r}`),
  }]);
  const answer = routerRenders(result);
  assertEquals(answer.split("\n"), [
    `puddle-works repos that can use ${secret} (23):`,
    ...many,
  ]);
  assertEquals(ResultSchema.safeParse(result).success, true);
}

Deno.test("AC1, AC2: the recipe lists every repo that can reach SWAMP_API_KEY, past 20", () =>
  listsEveryRepoThatCanReach("SWAMP_API_KEY"));

Deno.test("AC1, AC2: the recipe lists every repo that can reach SWAMP_SIGNIN_TOKEN, past 20", () =>
  listsEveryRepoThatCanReach("SWAMP_SIGNIN_TOKEN"));

Deno.test("AC3: a secret no repo can reach gives exactly the agreed words", async () => {
  const gh = new FakeGitHub({ SWAMP_API_KEY: [] });
  const result = await runFor(gh, { secret: "SWAMP_API_KEY" });
  assertEquals(result.answer, []);
  assertEquals(recipe.empty, WHEN_EMPTY);
  assertEquals(routerRenders(result), "No repository can use this secret.");
});

Deno.test("AC3: with no secret named, every selected secret is reported, an empty one in the agreed words", async () => {
  const gh = new FakeGitHub({ B_KEY: ["two", "one"], A_KEY: [] });
  gh.secrets.set("ALL_KEY", { visibility: "all", repos: new Set() });
  const result = await runFor(gh, {});
  assertEquals(result.items.map((i) => [i.secret, i.repos]), [
    ["A_KEY", []],
    ["B_KEY", ["puddle-works/one", "puddle-works/two"]],
  ]);
  assertEquals(
    result.answer[0].text,
    `A_KEY: ${WHEN_EMPTY}\n\nB_KEY (2):\none\ntwo`,
  );
});

Deno.test("AC4: create from the template makes the repo, protects main, clones it and reads it back", async () => {
  const gh = new FakeGitHub({ SWAMP_API_KEY: [] });
  gh.templateDelay = 2;
  const result = await runFor(gh, {
    create: "new-app",
    template: "puddle-works/puddle-template",
  });
  assertEquals(gh.writes(), [
    "repo create puddle-works/new-app --private --template puddle-works/puddle-template",
    "api -X PUT repos/puddle-works/new-app/branches/main/protection --input -",
    `repo clone puddle-works/new-app ${CLONE_DIR}/new-app`,
  ]);
  const protect = gh.calls.find((c) => c.args.includes("PUT"))!;
  assertEquals(JSON.parse(protect.stdin!), {
    required_pull_request_reviews: { required_approving_review_count: 0 },
    enforce_admins: true,
    required_status_checks: null,
    restrictions: null,
  });
  assertEquals(result.changes, [{
    kind: "create",
    repo: "puddle-works/new-app",
    template: "puddle-works/puddle-template",
    before: { exists: false },
    after: {
      exists: true,
      visibility: "private",
      mainProtection: {
        requiresPullRequest: true,
        requiredApprovals: 0,
        enforceAdmins: true,
      },
      clonePath: `${CLONE_DIR}/new-app`,
    },
  }]);
  assertEquals(result.error, undefined);
  assertEquals(ResultSchema.safeParse(result).success, true);
});

Deno.test("AC4: create without a template starts the repo with a README, public when asked", async () => {
  const gh = new FakeGitHub();
  const result = await runFor(gh, { create: "open-app", visibility: "public" });
  assertEquals(
    gh.writes()[0],
    "repo create puddle-works/open-app --public --add-readme",
  );
  assertEquals(result.changes[0].kind, "create");
  assertEquals(
    (result.changes[0] as CreateChange).after?.visibility,
    "public",
  );
});

Deno.test("AC4: create refuses, before any change, a repo or clone folder that exists and bad inputs", async () => {
  const cases: Array<[Partial<RunArgs>, string, (gh: FakeGitHub) => void]> = [
    [
      { create: "taken" },
      "puddle-works/taken already exists",
      (gh) => gh.addRepo("taken"),
    ],
    [
      { create: "fresh" },
      `${CLONE_DIR}/fresh already exists`,
      (gh) => gh.paths.add(`${CLONE_DIR}/fresh`),
    ],
    [
      { template: "puddle-works/puddle-template" },
      "template is used only with create",
      () => {},
    ],
    [
      { create: "x", visibility: "internal" },
      "visibility must be public or private",
      () => {},
    ],
    [
      { create: "x", template: "not a repo" },
      "template must be owner/repo",
      () => {},
    ],
    [{ create: "bad name" }, "create must be a repo name", () => {}],
  ];
  for (const [given, error, setUp] of cases) {
    const gh = new FakeGitHub();
    setUp(gh);
    await assertRejects(() => runFor(gh, given), Error, error);
    assertEquals(gh.writes(), [], error);
  }
});

Deno.test("AC5: grant gives the named repo each secret and records its repo list before and after", async () => {
  const gh = new FakeGitHub(
    { SWAMP_API_KEY: ["old"], SWAMP_SIGNIN_TOKEN: [] },
    ["target"],
  );
  const id = gh.repos.get("target")!.id;
  const result = await runFor(gh, {
    grant: "SWAMP_API_KEY, SWAMP_SIGNIN_TOKEN",
    repo: "puddle-works/target",
  });
  assertEquals(gh.writes(), [
    `api -X PUT orgs/puddle-works/actions/secrets/SWAMP_API_KEY/repositories/${id}`,
    `api -X PUT orgs/puddle-works/actions/secrets/SWAMP_SIGNIN_TOKEN/repositories/${id}`,
  ]);
  assertEquals(result.changes, [
    {
      kind: "grant",
      secret: "SWAMP_API_KEY",
      repo: "puddle-works/target",
      before: { repos: ["puddle-works/old"] },
      after: { repos: ["puddle-works/old", "puddle-works/target"] },
    },
    {
      kind: "grant",
      secret: "SWAMP_SIGNIN_TOKEN",
      repo: "puddle-works/target",
      before: { repos: [] },
      after: { repos: ["puddle-works/target"] },
    },
  ]);
  // The report comes last, so it shows the state after the grant.
  assertEquals(
    result.items.find((i) => i.secret === "SWAMP_SIGNIN_TOKEN")?.repos,
    ["puddle-works/target"],
  );
});

Deno.test("AC5: grant with create and no repo grants the repo just created", async () => {
  const gh = new FakeGitHub({ SWAMP_API_KEY: [] });
  const result = await runFor(gh, {
    create: "new-app",
    grant: "SWAMP_API_KEY",
  });
  assertEquals(result.changes.map((c) => c.kind), ["create", "grant"]);
  assertEquals(
    gh.secrets.get("SWAMP_API_KEY")!.repos,
    new Set(["puddle-works/new-app"]),
  );
});

Deno.test("AC5: grant refuses, before any change, secrets it can't grant and a repo it can't reach", async () => {
  const cases: Array<[Partial<RunArgs>, string]> = [
    [
      { grant: "NO_SUCH", repo: "target" },
      "puddle-works has no org Actions secret named NO_SUCH",
    ],
    [
      { grant: "ALL_KEY", repo: "target" },
      "ALL_KEY is visible to all repos, not selected ones",
    ],
    [
      { grant: "SWAMP_API_KEY" },
      "grant needs repo, or create to grant the new repo",
    ],
    [
      { grant: "SWAMP_API_KEY", repo: "someone-else/target" },
      "repo must be a puddle-works repo",
    ],
    [{ repo: "target" }, "repo is used only with grant"],
    [
      { grant: "not-a-name", repo: "target" },
      `"not-a-name" is not an org Actions secret name`,
    ],
  ];
  for (const [given, error] of cases) {
    const gh = new FakeGitHub({ SWAMP_API_KEY: [] }, ["target"]);
    gh.secrets.set("ALL_KEY", { visibility: "all", repos: new Set() });
    await assertRejects(() => runFor(gh, given), Error, error);
    assertEquals(gh.writes(), [], error);
  }
});

Deno.test("AC5: granting a repo that doesn't exist changes nothing, even with create", async () => {
  for (
    const given of [
      { grant: "SWAMP_API_KEY", repo: "missing" },
      { create: "new-app", grant: "SWAMP_API_KEY", repo: "missing" },
    ]
  ) {
    const gh = new FakeGitHub({ SWAMP_API_KEY: [] });
    await assertRejects(
      () => runFor(gh, given),
      Error,
      "puddle-works/missing does not exist",
    );
    assertEquals(gh.writes(), []);
  }
});

Deno.test("AC1, AC5: secret names match in any case, as GitHub's do", async () => {
  assertEquals(
    routerCaptures("which puddle-works repos can use swamp_api_key"),
    ["puddle-works", "swamp_api_key"],
  );
  const gh = new FakeGitHub({ SWAMP_API_KEY: ["one"] }, ["target"]);
  const result = await runFor(gh, { secret: "swamp_api_key" });
  assertEquals(result.items.map((i) => i.secret), ["SWAMP_API_KEY"]);
  assertEquals(
    routerRenders(result).split("\n")[0],
    "puddle-works repos that can use SWAMP_API_KEY (1):",
  );
  const granted = await runFor(gh, { grant: "swamp_api_key", repo: "target" });
  assertEquals(
    granted.changes.map((c) => c.kind === "grant" && c.secret),
    ["SWAMP_API_KEY"],
  );
});

Deno.test("a report needs no clone folder, so a relative cloneDir only stops create", async () => {
  const gh = new FakeGitHub({ SWAMP_API_KEY: ["one"] });
  const relative = { cloneDir: "clones" };
  const report = resultOf(
    args({ secret: "SWAMP_API_KEY" }),
    await run(args({ secret: "SWAMP_API_KEY" }), relative, gh.deps()),
  );
  assertEquals(report.items[0].repos, ["puddle-works/one"]);
  await assertRejects(
    () => run(args({ create: "new-app" }), relative, gh.deps()),
    Error,
    "cloneDir must be an absolute path",
  );
  assertEquals(gh.writes(), []);
});

Deno.test("only GitHub's 404 means a repo is absent: any other failure stops create", async () => {
  const gh = new FakeGitHub();
  gh.failOn = "api repos/puddle-works/new-app --jq .id";
  await assertRejects(
    () => runFor(gh, { create: "new-app" }),
    Error,
    "Forbidden (HTTP 403)",
  );
  assertEquals(gh.writes(), []);
});

Deno.test("a template whose default branch is not main is refused before any change", async () => {
  const gh = new FakeGitHub();
  gh.templates.set("puddle-works/old-template", "master");
  await assertRejects(
    () =>
      runFor(gh, { create: "new-app", template: "puddle-works/old-template" }),
    Error,
    "puddle-works/old-template's default branch is master, not main",
  );
  await assertRejects(
    () => runFor(gh, { create: "new-app", template: "puddle-works/gone" }),
    Error,
    "template puddle-works/gone does not exist",
  );
  assertEquals(gh.writes(), []);
});

Deno.test("AC6: without create or grant nothing is written, and only names are read", async () => {
  for (const given of [{}, { secret: "SWAMP_API_KEY" }]) {
    const gh = new FakeGitHub({ SWAMP_API_KEY: ["a"], OTHER: ["b"] });
    await runFor(gh, given);
    assertEquals(gh.writes(), []);
    for (const call of gh.calls) {
      assertEquals(call.args[0], "api");
      assertEquals(call.args.includes("secret"), false);
      assertMatch(
        call.args.join(" "),
        /^api --paginate orgs\/puddle-works\/actions\/secrets(\/\w+\/repositories)? --jq /,
      );
    }
  }
});

Deno.test("AC6: no call ever reads a secret's value", async () => {
  const gh = new FakeGitHub({ SWAMP_API_KEY: [] }, ["target"]);
  await runFor(gh, {
    create: "new-app",
    grant: "SWAMP_API_KEY",
    repo: "target",
  });
  for (const call of gh.calls) {
    const line = call.args.join(" ");
    assertEquals(line.startsWith("secret"), false, line);
    assertEquals(/actions\/secrets\/\w+( |$)/.test(line), false, line);
    assertEquals(/public-key/.test(line), false, line);
  }
});

Deno.test("a step that fails stops the run and keeps what changed before it", async () => {
  const gh = new FakeGitHub({ SWAMP_API_KEY: [] });
  gh.failOn = "api -X PUT repos/puddle-works/new-app/branches/main/protection";
  const result = await runFor(gh, {
    create: "new-app",
    grant: "SWAMP_API_KEY",
  });
  assertEquals(result.changes.length, 1);
  assertEquals((result.changes[0] as CreateChange).after, {
    exists: true,
    visibility: "private",
    mainProtection: null,
    clonePath: null,
  });
  assertMatch(result.error!, /Forbidden \(HTTP 403\)/);
  assertEquals(result.items, []);
  assertEquals(result.answer, []);
  assertEquals(gh.writes().some((w) => w.includes("clone")), false);
  assertEquals(gh.writes().some((w) => w.includes("secrets")), false);
  assertEquals(ResultSchema.safeParse(result).success, true);
});

Deno.test("a read-back that fails after create keeps the change and says why", async () => {
  const gh = new FakeGitHub({ SWAMP_API_KEY: [] });
  gh.failOn = "api repos/puddle-works/new-app --jq .visibility";
  const result = await runFor(gh, {
    create: "new-app",
    grant: "SWAMP_API_KEY",
  });
  assertEquals(gh.writes().length, 3);
  assertEquals(result.changes, [{
    kind: "create",
    repo: "puddle-works/new-app",
    template: "",
    before: { exists: false },
    after: null,
  }]);
  assertMatch(result.error!, /Forbidden \(HTTP 403\)/);
  assertEquals(result.answer, []);
  assertEquals(gh.writes().some((w) => w.includes("secrets")), false);
  assertEquals(ResultSchema.safeParse(result).success, true);
});

Deno.test("a report read that fails after a grant keeps the grant and says why", async () => {
  const gh = new FakeGitHub(
    { SWAMP_API_KEY: ["one"], SWAMP_SIGNIN_TOKEN: ["one"] },
    ["app"],
  );
  gh.failOn =
    "api --paginate orgs/puddle-works/actions/secrets/SWAMP_SIGNIN_TOKEN/repositories";
  const result = await runFor(gh, {
    secret: "SWAMP_SIGNIN_TOKEN",
    grant: "SWAMP_API_KEY",
    repo: "app",
  });
  assertEquals(result.changes, [{
    kind: "grant",
    secret: "SWAMP_API_KEY",
    repo: "puddle-works/app",
    before: { repos: ["puddle-works/one"] },
    after: { repos: ["puddle-works/app", "puddle-works/one"] },
  }]);
  assertMatch(result.error!, /Forbidden \(HTTP 403\)/);
  assertEquals(result.items, []);
  assertEquals(result.answer, []);
  assertEquals(ResultSchema.safeParse(result).success, true);
});

Deno.test("a paginated list gets longer to answer than a single read", async () => {
  const gh = new FakeGitHub({ SWAMP_API_KEY: ["one"] }, ["app"]);
  await runFor(gh, { grant: "SWAMP_API_KEY", repo: "app" });
  const reads = gh.calls.filter((c) =>
    !c.args.includes("PUT") && c.args[0] === "api"
  );
  const lists = reads.filter((c) => c.args.includes("--paginate"));
  const single = reads.filter((c) => !c.args.includes("--paginate"));
  assertEquals(lists.length > 0 && single.length > 0, true);
  assertEquals([...new Set(lists.map((c) => c.timeoutMs))], [30_000]);
  assertEquals([...new Set(single.map((c) => c.timeoutMs))], [8_000]);
});

Deno.test("the setting is described in the spec's words", () => {
  const spec = JSON.parse(
    Deno.readTextFileSync(new URL("spec/app-spec.json", root)),
  );
  assertEquals(
    GlobalArgsSchema.shape.cloneDir.description,
    spec.specification.settings[0].description,
  );
});

Deno.test("the method writes the result, then fails, when a step failed", async () => {
  using _runStub = stub(behaviour, "run", () =>
    Promise.resolve([
      {
        kind: "failure" as const,
        message: "gh api -X PUT failed: Forbidden",
      },
    ]));
  const writes: Array<Record<string, unknown>> = [];
  await assertRejects(
    () =>
      model.methods.run.execute(RunArgsSchema.parse(REQUIRED), {
        globalArgs: SETTINGS,
        writeResource: (_s, name, data) => {
          writes.push(data);
          return Promise.resolve({ name });
        },
      }),
    Error,
    "gh api -X PUT failed: Forbidden",
  );
  assertEquals(writes.length, 1);
  assertEquals(writes[0].error, "gh api -X PUT failed: Forbidden");
});

Deno.test("a new repo whose main never appears is reported, not protected or cloned", async () => {
  const gh = new FakeGitHub();
  gh.templateDelay = 1000;
  const result = await runFor(gh, {
    create: "slow",
    template: "puddle-works/puddle-template",
  });
  assertMatch(result.error!, /has no main branch after 60 s/);
  assertEquals(gh.writes(), [
    "repo create puddle-works/slow --private --template puddle-works/puddle-template",
  ]);
});

Deno.test("the recipe workflow runs run on the model, passing only org and secret", () => {
  const steps = recipeWorkflow.jobs.flatMap((j) => j.steps);
  assertEquals(steps.length, 1);
  assertEquals(steps[0].task, {
    type: "model_method",
    modelIdOrName: "github-repo-provision-model",
    methodName: "run",
    inputs: { org: "${{ inputs.org }}", secret: "${{ inputs.secret }}" },
  });
  assertEquals(Object.keys(recipeWorkflow.inputs.properties), [
    "org",
    "secret",
  ]);
  assertEquals(recipe.dataName, "result");
  assertEquals(recipe.extension, "@puddleworks/github-repo-provision");
});

Deno.test("the recipe tag holds only what @puddleworks/recipes reads, and all it needs", () => {
  // LocalRecipe's keys in @puddleworks/recipes (config.ts); it is strict.
  const known = [
    "id",
    "extension",
    "method",
    "definition",
    "dataName",
    "pattern",
    "readOnly",
    "inputs",
    "fixed",
    "requester",
    "each",
    "template",
    "empty",
    "cacheFor",
    "source",
  ];
  for (const key of Object.keys(recipe)) {
    assertEquals(known.includes(key), true, key);
  }
  for (const key of ["id", "extension", "dataName", "pattern", "template"]) {
    assertEquals(typeof recipe[key], "string", key);
  }
  assertMatch(recipe.id, /^[a-z0-9][a-z0-9-]*$/);
  assertEquals(recipe.id, "github-repo-provision");
  new RegExp(recipe.pattern);
  assertEquals(recipe.source, {
    url: "http://127.0.0.1:3002/requests/1a8a1724-f524-4cf6-8896-78d1d932f144",
    version: 1,
  });
});

Deno.test("the manifest lists the recipe and says the extension writes", async () => {
  const manifest = parseYaml(
    await Deno.readTextFile(new URL("manifest.yaml", root)),
  ) as { labels: string[]; workflows: string[] };
  assertEquals(manifest.labels.includes("puddlerouter-recipe"), true);
  assertEquals(manifest.labels.includes("effects-write"), true);
  assertEquals(manifest.labels.includes("effects-read"), false);
  assertEquals(
    manifest.workflows.includes("workflow-github-repo-provision-recipe.yaml"),
    true,
  );
});

Deno.test("the method says what it will change through swamp's logger, never stdout, which --json owns", async () => {
  using _runStub = stub(behaviour, "run", () => Promise.resolve([]));
  using logStub = stub(console, "log");
  const said: string[] = [];
  await model.methods.run.execute(
    RunArgsSchema.parse({
      org: "acme",
      create: "new-app",
      grant: "swamp_api_key",
    }),
    {
      globalArgs: SETTINGS,
      logger: { info: (message) => said.push(message) },
      writeResource: (_s, name) => Promise.resolve({ name }),
    },
  );
  assertEquals(said, [
    "Creating acme/new-app (private), protecting main and cloning it",
    "Granting acme/new-app access to SWAMP_API_KEY",
    "Done: 0 secrets reported, 0 changes made",
  ]);
  assertEquals(logStub.calls.length, 0);
});

Deno.test("a report says what it read when it is done, and a failed run says it stopped", async () => {
  const said: string[] = [];
  const context = {
    globalArgs: SETTINGS,
    logger: { info: (message: string) => said.push(message) },
    writeResource: (_s: string, name: string) => Promise.resolve({ name }),
  };
  {
    using _runStub = stub(behaviour, "run", () =>
      Promise.resolve([
        { kind: "access" as const, secret: "A", repos: ["acme/one"] },
        { kind: "access" as const, secret: "B", repos: [] },
      ]));
    await model.methods.run.execute(RunArgsSchema.parse(REQUIRED), context);
  }
  {
    using _runStub = stub(behaviour, "run", () =>
      Promise.resolve([
        {
          kind: "grant" as const,
          secret: "A",
          repo: "acme/one",
          before: { repos: [] },
          after: null,
        },
        { kind: "failure" as const, message: "gh api failed: Forbidden" },
      ]));
    await assertRejects(() =>
      model.methods.run.execute(RunArgsSchema.parse(REQUIRED), context)
    );
  }
  assertEquals(said, [
    "Done: 2 secrets reported, 0 changes made",
    "Stopped after 1 change: gh api failed: Forbidden",
  ]);
});

Deno.test("run itself writes nothing to stdout", async () => {
  using logStub = stub(console, "log");
  const gh = new FakeGitHub({ SWAMP_API_KEY: [] });
  await runFor(gh, { create: "new-app", grant: "SWAMP_API_KEY" });
  assertEquals(logStub.calls.length, 0);
});

// --- Any organisation --------------------------------------------------------

Deno.test("any organisation: report, create and grant all work in the org named", async () => {
  const gh = new FakeGitHub({ DEPLOY_KEY: ["web"] }, [], "acme-labs");
  gh.templates.set("acme-labs/starter", "main");
  const result = await runFor(gh, {
    org: "acme-labs",
    create: "api",
    template: "acme-labs/starter",
    grant: "deploy_key",
    secret: "DEPLOY_KEY",
  });
  assertEquals(result.error, undefined);
  assertEquals(gh.writes().map((w) => w.replace(/\/\d+$/, "/ID")), [
    "repo create acme-labs/api --private --template acme-labs/starter",
    "api -X PUT repos/acme-labs/api/branches/main/protection --input -",
    `repo clone acme-labs/api ${CLONE_DIR}/api`,
    "api -X PUT orgs/acme-labs/actions/secrets/DEPLOY_KEY/repositories/ID",
  ]);
  assertEquals(routerRenders(result).split("\n"), [
    "acme-labs repos that can use DEPLOY_KEY (2):",
    "api",
    "web",
  ]);
  assertEquals(
    gh.calls.some((c) => c.args.join(" ").includes("puddle-works")),
    false,
  );
});

Deno.test("any organisation: a repo is named as NAME or ORG/NAME, never another owner's", async () => {
  const gh = new FakeGitHub({ DEPLOY_KEY: [] }, ["web"], "acme-labs");
  const granted = await runFor(gh, {
    org: "acme-labs",
    grant: "DEPLOY_KEY",
    repo: "acme-labs/web",
  });
  assertEquals(granted.changes.map((c) => c.repo), ["acme-labs/web"]);
  await assertRejects(
    () =>
      runFor(gh, {
        org: "acme-labs",
        grant: "DEPLOY_KEY",
        repo: "puddle-works/web",
      }),
    Error,
    "repo must be a acme-labs repo, as NAME or acme-labs/NAME",
  );
});

Deno.test("any organisation: org must be a GitHub organisation name", async () => {
  for (const org of ["", " ", "acme/labs", "-acme", "acme labs", "acme_labs"]) {
    const gh = new FakeGitHub();
    await assertRejects(
      () => runFor(gh, { org }),
      Error,
      "org must be a GitHub organisation name",
      JSON.stringify(org),
    );
    assertEquals(gh.calls, [], JSON.stringify(org));
  }
});

Deno.test("any organisation: one whose secrets can't be read says what to check", async () => {
  const gh = new FakeGitHub({ DEPLOY_KEY: [] }, [], "acme-labs");
  await assertRejects(
    () => runFor(gh, { org: "someone-else", secret: "DEPLOY_KEY" }),
    Error,
    "could not read someone-else's org Actions secrets",
  );
  assertEquals(gh.writes(), []);
});
