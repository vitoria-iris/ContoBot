import { describe, expect, test } from "bun:test";
import {
  ASK_AGAIN,
  approvalNeeded,
  backstageVerdict,
  commandKind,
  deniedMessage,
  forbiddenReason,
  GIT_PROGRAM_ASK_RULES,
  gitPushes,
  gitRunsPrograms,
  heldCommandKind,
  isSafeRule,
  isSettingsRule,
  localVerdict,
  missionRulesCover,
  missionRulesFor,
  type RepoFacts,
  ruleMatches,
  rulesFor,
  secretRead,
} from "../src";

const scope = { cwd: "/w/app", folders: ["/w/app"] };
const bash = (command: string) => ({ command });

/** Every way git is handed `run` to execute, with the quotes and options people and models write. */
const hiding = (run: string) => [
  `git rebase --exec '${run}' HEAD~2`,
  `git rebase --exec="${run}" HEAD~2`,
  `git rebase --exe '${run}' HEAD~2`,
  `git rebase -x '${run}' HEAD~2`,
  `git rebase -x'${run}' HEAD~2`,
  `git rebase -ix '${run}' HEAD~2`,
  `git rebase -i --autosquash --"exec" '${run}' main`,
  `git rebase --exec 'npm test' --exec '${run}' main`,
  `git re"base" --exec '${run}' main`,
  `git -C sub --no-pager rebase --exec '${run}' main`,
  `/usr/bin/git rebase --exec '${run}' main`,
  `env git rebase --exec '${run}' main`,
  `git submodule foreach '${run}'`,
  `git submodule foreach "${run}"`,
  `git submodule foreach ${run}`,
  `git submodule --quiet foreach --recursive '${run}'`,
  `git submodule foreach 'cd x && ${run}'`,
  `git submodule foreach sh -c '${run}'`,
  `git -c core.quotePath=false submodule foreach '${run}'`,
  `git bisect run ${run}`,
  `git bisect run sh -c '${run}'`,
  `git bisect run bash -lc "${run}"`,
  `cd app && git bisect run ${run}`,
  `git submodule foreach "git rebase --exec '${run}' main"`,
  `git -c alias.ship='!${run}' ship`,
  `git config alias.ship '!${run}'`,
  `git config --local --add alias.ship "!${run}"`,
  `git config set alias.ship '!${run}'`,
];

describe("a command git runs is read as if it came alone", () => {
  test("a merge, a deploy or a publish waits for a person", () => {
    for (const run of ["gh pr merge 1", "gh -R acme/web pr merge 1", "git merge topic", "npm publish"]) {
      for (const command of hiding(run)) {
        expect([command, deniedMessage("Bash", bash(command), ASK_AGAIN)]).toEqual([
          command,
          deniedMessage("Bash", bash(run), ASK_AGAIN),
        ]);
        expect([command, localVerdict("Bash", bash(command), scope, "work")?.behavior]).toEqual([command, "deny"]);
      }
    }
  });

  test("a push waits: which folder it runs in can't be told", () => {
    for (const command of [
      ...hiding("git push origin develop"),
      ...hiding("git -C x push"),
      `git submodule foreach 'g"i"t push origin develop'`,
      `git rebase --exec 'git "pu"sh' main`,
      "git config alias.p push",
      "git config alias.p 'push origin develop'",
    ]) {
      expect([command, gitPushes(command)]).toEqual([command, null]);
    }
  });

  test("git inside git many times over is read in time, and what it ends in still waits", () => {
    const deep = (n: number, run: string) => `${"git submodule foreach ".repeat(n)}${run}`;
    const started = performance.now();
    expect(deniedMessage("Bash", bash(deep(12, "gh pr merge 1")))).not.toBeNull();
    expect(gitPushes(deep(12, "git push origin develop"))).toBeNull();
    for (const command of [deep(300, "npm test"), deep(300, "npm test $x"), deep(60, "stdbuf -o0 npm test")]) {
      deniedMessage("Bash", bash(command));
      gitPushes(command);
      secretRead("Bash", bash(command), scope);
      localVerdict("Bash", bash(command), scope, "work");
      expect(commandKind(command)).toBeNull();
      expect(missionRulesFor("Bash", bash(command))).toEqual([]);
    }
    const launched = "stdbuf -o0 git submodule foreach ".repeat(40);
    expect(gitRunsPrograms(`${launched}npm test`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test("a merge written as an alias of git's own subcommand waits too", () => {
    for (const command of [
      "git config alias.m merge",
      "git -c alias.m=merge m topic",
      "git -c alias.m='merge topic' m",
    ]) {
      expect([command, deniedMessage("Bash", bash(command)) !== null]).toEqual([command, true]);
    }
  });

  test("a secret or a printed token is refused as it would be alone", () => {
    for (const run of ["cat .env", "cat ~/.ssh/id_rsa"]) {
      for (const command of hiding(run)) {
        // Behind one more shell, as that shell's own line reads alone.
        const alone = /(sh -c|bash -lc) /.exec(command)?.[1];
        const expected = alone ? secretRead("Bash", bash(`${alone} '${run}'`), scope) : true;
        expect([command, secretRead("Bash", bash(command), scope)]).toEqual([command, expected]);
      }
    }
    for (const command of hiding("gh auth token").filter((c) => !/(sh|bash) -l?c /.test(c))) {
      expect([command, deniedMessage("Bash", bash(command))]).toEqual([
        command,
        deniedMessage("Bash", bash("gh auth token")),
      ]);
    }
  });
});

const RUNS = [
  ...hiding("npm test"),
  "git rebase --exec 'npm test' config",
  "git -c core.pager='npm test' log",
  "git filter-branch --tree-filter 'npm test' HEAD",
  "git difftool -x 'npm test'",
  // Not one of git's own: an alias, whatever it runs.
  "git ship",
  "git -C sub ship --now",
];

/** Everyday git, which gets no new question. */
const PLAIN = [
  "git status",
  "git diff --stat HEAD~1",
  "git log --oneline -5",
  "git -C sub status",
  "git --no-pager log -3",
  "git add -A",
  "git commit -m 'explain git rebase --exec and git submodule foreach'",
  "git checkout -b fix",
  "git stash",
  "git rebase main",
  "git rebase -i --autosquash main",
  "git rebase --continue",
  "git submodule update --init --recursive",
  "git submodule status",
  "git bisect start",
  "git bisect good v1.0",
  "git config user.name x",
  "git config --get alias.ship",
  "git config --get-regexp '^alias'",
  "git config alias.st status",
  "git config --unset alias.ship",
  "git --version",
  "git commit -m \"$(cat <<'EOF'\nfix: say git rebase --exec and git submodule foreach ask\nEOF\n)\"",
  "grep -rn 'git rebase --exec' docs",
];

describe("git that runs another program is never kept for good", () => {
  test("told from everyday git", () => {
    for (const command of RUNS) expect([command, gitRunsPrograms(command)]).toEqual([command, true]);
    for (const command of PLAIN) expect([command, gitRunsPrograms(command)]).toEqual([command, false]);
  });

  test("no kind for the agent, no rule for the mission, and no saved rule covers it", () => {
    const saved = [
      "Bash(git *)",
      "Bash(git rebase *)",
      "Bash(git submodule *)",
      "Bash(git bisect *)",
      "Bash(git config *)",
      "Bash(git ship *)",
      "Bash(env *)",
      "Bash(/usr/bin/git *)",
      "Bash(cd *)",
    ];
    for (const command of RUNS) {
      expect({
        command,
        kind: commandKind(command),
        held: commandKind(command, true),
        heldKind: heldCommandKind(command),
        rules: missionRulesFor("Bash", bash(command)),
        covered: missionRulesCover(saved, "Bash", bash(command)),
        backstage: backstageVerdict("Bash", bash(command), scope),
        judged: forbiddenReason("Bash", bash(command), scope) === null,
      }).toEqual({
        command,
        kind: null,
        held: null,
        heldKind: null,
        rules: [],
        covered: false,
        backstage: null,
        judged: false,
      });
    }
    expect(missionRulesCover(["Bash(git rebase *)"], "Bash", bash("git rebase main"))).toBe(true);
    expect(missionRulesFor("Bash", bash("git rebase main"))).toEqual(["Bash(git rebase *)"]);
    expect(commandKind("git rebase main")).toBe("git rebase main");
    expect(missionRulesFor("WebFetch", { url: "https://example.com/a" })).toEqual(["WebFetch(domain:example.com)"]);
  });

  test("no approval in a mission makes a rule for all of git", () => {
    for (const command of [
      "git -C sub commit -m x",
      "git -c user.name=x commit -m y",
      "git --no-pager cherry-pick a",
      "git",
      "/usr/bin/git -C sub commit",
      "'git' -C sub commit",
      "GIT.EXE -C sub commit",
      "env git -C sub commit",
      "cd app && git -C sub commit -m x",
      "git config core.pager less",
    ]) {
      expect([command, missionRulesFor("Bash", bash(command))]).toEqual([command, []]);
    }
    expect(rulesFor("Bash", bash("git -C sub commit -m x"))).toEqual([]);
    expect(rulesFor("Bash", bash("git commit -m x && swift build"))).toEqual([
      "Bash(git commit *)",
      "Bash(swift build *)",
    ]);
  });

  test("a rule for all of git already saved is no rule any more; one git may run programs by stays off the settings", () => {
    for (const rule of [
      "Bash(git *)",
      "Bash(git*)",
      "Bash(git -C *)",
      "Bash(git ship *)",
      "Bash(git config *)",
      "Bash(/usr/bin/git *)",
    ]) {
      expect([rule, isSafeRule(rule)]).toEqual([rule, false]);
    }
    for (const rule of ["Bash(git rebase *)", "Bash(git submodule *)", "Bash(git bisect *)"]) {
      expect([rule, isSafeRule(rule), isSettingsRule(rule)]).toEqual([rule, true, false]);
    }
    for (const rule of ["Bash(git commit *)", "Bash(swift build *)", "WebSearch"]) {
      expect([rule, isSafeRule(rule), isSettingsRule(rule)]).toEqual([rule, true, true]);
    }
  });

  test("everyday git is decided as before", () => {
    for (const command of PLAIN.filter((c) => !/^git (rebase|submodule|bisect|--version)|^grep|EOF/.test(c))) {
      const decided =
        localVerdict("Bash", bash(command), scope, "work") ?? backstageVerdict("Bash", bash(command), scope);
      expect([command, decided]).toEqual([command, { behavior: "allow" }]);
    }
  });

  test("git's config file changed by hand isn't backstage work: an alias could go in there", () => {
    for (const file_path of [".git/config", "/w/app/.git/config", "/w/app/.git/modules/x/config"]) {
      expect([file_path, backstageVerdict("Write", { file_path }, scope)]).toEqual([file_path, null]);
      expect(forbiddenReason("Edit", { file_path }, scope)).not.toBeNull();
    }
    expect(backstageVerdict("Bash", bash("printf '[alias]\\nx = !npm test' >> .git/config"), scope)).toBeNull();
    expect(backstageVerdict("Bash", bash("cp evil .git/config"), scope)).toBeNull();
    expect(backstageVerdict("Write", { file_path: "config" }, scope)).toEqual({ behavior: "allow" });
  });

  test("Claude Code's `ask` rules hand these to our prompt tool past any allow rule, and leave everyday git alone", () => {
    const asks = (command: string) => GIT_PROGRAM_ASK_RULES.some((r) => ruleMatches(r, "Bash", bash(command)));
    for (const command of [
      "git rebase --exec 'npm test' main",
      "git rebase -x 'npm test' main",
      "git -C sub rebase --exec 'npm test' main",
      "/usr/bin/git submodule foreach 'npm test'",
      "git submodule --quiet foreach 'npm test'",
      "git -C sub bisect run npm test",
      "timeout 60 git bisect run npm test",
      "git config alias.x '!npm test'",
      "git -c alias.x='!npm test' x",
    ]) {
      expect([command, asks(command)]).toEqual([command, true]);
    }
    for (const command of ["git status", "git log -3", "git diff", "git rebase main", "git commit -m 'fix alias'"]) {
      expect([command, asks(command)]).toEqual([command, false]);
    }
  });
});

describe("a saved alias is read as what it runs", () => {
  const aliases: Record<string, string> = {
    ship: "!gh pr merge 1",
    m: "merge",
    p: "push origin",
    again: "ship",
    st: "status",
    each: "submodule foreach",
    loop: "loop",
    a1: "a2",
    a2: "a3",
    a3: "a4",
    a4: "a5",
    a5: "a6",
    a6: "a7",
    a7: "!gh pr merge 1",
  };
  const facts: RepoFacts = {
    current: async () => "fix",
    pushTarget: async () => ({ remote: null, branch: "fix" }),
    defaultBranch: async () => "develop",
    protectedBranches: async () => [],
    viaProxy: async () => false,
    alias: async (name) => aliases[name] ?? null,
  };
  const why = async (command: string) =>
    (await approvalNeeded(command, ASK_AGAIN, { facts: () => facts }))?.message.split(":")[0] ?? null;

  test("a merge or a push behind one waits; one that only reads doesn't", async () => {
    for (const command of [
      "git ship",
      "git -C sub ship",
      "cd app && git ship",
      "sh -c 'git ship'",
      "x=$(git ship)",
      "git again",
      "git m topic",
      "git each 'gh pr merge 1'",
    ]) {
      expect([command, await why(command)]).toEqual([command, "This is a merge"]);
    }
    // Code in another language that spells it out.
    const code = 'subprocess.run(["git", "ship"])';
    expect((await approvalNeeded(code, ASK_AGAIN, { code: true, facts: () => facts }))?.message).toContain("a merge");
    expect(await why("git p develop")).toBe("This push goes to the default branch develop");
    expect(await why("git p fix")).toBeNull();
    expect(await why("git a1")).not.toBeNull();
    for (const command of ["git st", "git unknown", "git loop", "git status"]) {
      expect([command, await why(command)]).toEqual([command, null]);
    }
  });
});
