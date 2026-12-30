/**
 * What a git command runs besides git: `rebase --exec`, `submodule foreach`, `bisect run`, an alias, a setting that
 * names a program. The command policy reads each such program as if it came alone, and no "Aprovar sempre" keeps a
 * command that runs one: the rule would name git and cover any program. Shared with the wire protocol, which apps
 * bundle, so this file imports nothing.
 */

/** Git's own commands (`git --list-cmds=main`) and Git LFS: any other word after `git` may be an alias. */
const GIT_COMMANDS = new Set(
  `add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr check-ignore
  check-mailmap check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit
  commit-graph commit-tree config count-objects credential credential-cache credential-store daemon describe diagnose
  diff diff-files diff-index diff-pairs diff-tree difftool fast-export fast-import fetch fetch-pack filter-branch
  fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects gc get-tar-commit-id grep gui hash-object
  help hook http-backend http-fetch http-push imap-send index-pack init init-db instaweb interpret-trailers lfs log
  ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-octopus
  merge-one-file merge-ours merge-recursive merge-recursive-ours merge-recursive-theirs merge-resolve merge-subtree
  merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes pack-objects pack-redundant pack-refs patch-id
  pickaxe prune prune-packed pull push quiltimport range-diff read-tree rebase receive-pack reflog refs remote
  remote-ext remote-fd remote-ftp remote-ftps remote-http remote-https repack replace replay request-pull rerere reset
  restore rev-list rev-parse revert rm send-email send-pack shell shortlog show show-branch show-index show-ref
  sparse-checkout stage stash status stripspace submodule submodule--helper subtree switch symbolic-ref tag
  unpack-file unpack-objects update-index update-ref update-server-info upload-archive upload-pack var verify-commit
  verify-pack verify-tag version whatchanged worktree write-tree`.split(/\s+/),
);
/** Commands whose job is running a program they are given or configured with. */
const PROGRAM_COMMANDS = new Set(["filter-branch", "for-each-repo", "difftool", "mergetool", "hook", "instaweb"]);
/** Commands that run a program in one of their forms: their "always" rule is checked against each whole command. */
const MAY_RUN_PROGRAMS = new Set(["rebase", "submodule", "bisect"]);
/** Options of the other commands that name a program. */
const PROGRAM_OPTION = /^--(upload-pack|receive-pack|exec|extcmd|open-files-in-pager)(=|$)/;

/** Global options of git before its subcommand that take a value (`git -C <dir> push`, `git -c k=v push`). */
export const GIT_GLOBAL_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--config-env",
  "--attr-source",
]);
/** The same options glued to their value (`--git-dir=<path>`). */
export const GIT_GLOBAL_GLUED = /^--(git-dir|work-tree|namespace|exec-path|config-env|attr-source)=/;
export const GIT_GLOBAL_FLAG =
  /^(--no-pager|-p|--paginate|-P|--bare|--no-replace-objects|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--no-advice|--no-lazy-fetch)$/;
/** Options that print something about git and end there. */
const GIT_INFO = /^(-v|--version|-h|--help|--html-path|--man-path|--info-path)$/;

/** Settings whose value git runs, or that bring in others (`include.path`). */
const PROGRAM_KEY =
  /^(alias\..+|include(if\..+)?\.path|core\.(pager|editor|sshcommand|askpass|fsmonitor|hookspath|gitproxy|alternaterefscommand)|sequence\.editor|pager\..+|credential\.(.+\.)?helper|diff\.external|diff\..+\.(command|textconv)|interactive\.difffilter|(difftool|mergetool|browser|man)\..+\.(cmd|path)|merge\..+\.driver|filter\..+\.(clean|smudge|process)|gpg\.(.+\.)?program|remote\..+\.(uploadpack|receivepack|vcs)|submodule\..+\.update|trailer\..+\.(command|cmd))$/i;
/** Variables in front of git that name a program it runs, or its settings. */
const PROGRAM_VARIABLE =
  /^(GIT_(CONFIG(\w*)|EDITOR|SEQUENCE_EDITOR|PAGER|SSH|SSH_COMMAND|EXTERNAL_DIFF|ASKPASS|PROXY_COMMAND|EXEC_PATH)|PAGER|EDITOR|VISUAL)\+?=(.*)$/s;

const quoted = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);
/** The first word as written (its shell reads it), the rest as they are: how git hands a command over. */
const handedOver = ([first = "", ...rest]: readonly string[]) => [first, ...rest.map(quoted)].join(" ");

/** What an alias runs, as a shell line: `!cmd` is the shell's, anything else git's own words. */
export function aliasScript(value: string, args: readonly string[] = []): string {
  const v = value.trim();
  return [v.startsWith("!") ? v.slice(1) : `git ${v}`, ...args.map(quoted)].join(" ");
}

export interface GitWords {
  /** `-C`, `--git-dir` and `--work-tree`, as written: the repository it works in. */
  at: string[];
  /** Settings given for this command (`-c key=value`); null: a value only its environment has. */
  settings: Array<{ key: string; value: string | null }>;
  /** Its subcommand; null: none, or a global option nobody here knows came first (`unknown`). */
  sub: string | null;
  rest: string[];
  unknown: boolean;
  /** `--exec-path`: git's own programs come from elsewhere. */
  elsewhere: boolean;
}

/** A git command's words, from its `git`. */
export function gitWords(argv: readonly string[]): GitWords {
  const out: GitWords = { at: [], settings: [], sub: null, rest: [], unknown: false, elsewhere: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] as string;
    if (GIT_INFO.test(a)) return out;
    if (GIT_GLOBAL_FLAG.test(a)) continue;
    const glued = GIT_GLOBAL_GLUED.test(a);
    if (!glued && !GIT_GLOBAL_VALUE.has(a)) {
      if (a.startsWith("-")) out.unknown = true;
      else {
        out.sub = a;
        out.rest = argv.slice(i + 1);
      }
      return out;
    }
    const name = glued ? a.slice(0, a.indexOf("=")) : a;
    const value = glued ? a.slice(a.indexOf("=") + 1) : (argv[++i] ?? "");
    if (name === "--exec-path") out.elsewhere = true;
    else if (name === "-c" || name === "--config-env") {
      const eq = value.indexOf("=");
      out.settings.push({
        key: eq < 0 ? value : value.slice(0, eq),
        value: name === "-c" && eq >= 0 ? value.slice(eq + 1) : null,
      });
    } else if (name === "-C" || name === "--git-dir" || name === "--work-tree") {
      out.at.push(...(glued ? [a] : [a, value]));
    }
  }
  return out;
}

/** The subcommand a repository or a person may have made up, or null: git's own, or named on this very command. */
export function aliasUsed(git: GitWords): string | null {
  const { sub } = git;
  if (!sub || GIT_COMMANDS.has(sub)) return null;
  return git.settings.some((s) => s.key.toLowerCase() === `alias.${sub.toLowerCase()}`) ? null : sub;
}

export interface GitPrograms {
  /** It runs a program besides git, or may (an alias, which only the repository can tell). */
  runs: boolean;
  /** What it runs, as shell lines, where the command says it. */
  scripts: string[];
}

/** `rebase`'s `--exec <cmd>`, in each form git takes: `-x`, `-xcmd`, `-ix cmd`, `--exec=cmd`, `--exe cmd`. */
function rebaseExecs(rest: readonly string[]): Array<string | undefined> {
  const out: Array<string | undefined> = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--") break;
    const long = /^--exe?c?(?:=(.*))?$/s.exec(a);
    if (long) {
      out.push(a.includes("=") ? long[1] : rest[++i]);
      continue;
    }
    // A cluster ends at an option that takes the rest as its value (`-Xours`).
    const x = /^-[^-xsXCSr]*x(.*)$/s.exec(a);
    if (x) out.push(x[1] || rest[++i]);
  }
  return out;
}

/** The setting `git config` writes, or null when it reads, lists or removes one. */
function settingWritten(rest: readonly string[]): { key: string; value: string } | null {
  if (/^(get|list|unset|remove-section|edit)$/.test(rest[0] ?? "")) return null;
  const takesNext = /^(-f|--file|--blob|--type|--default|--comment|--value)$/;
  const option = (a: string, i: number) => a.startsWith("-") && !takesNext.test(rest[i - 1] ?? "");
  if (rest.some((a, i) => option(a, i) && /^(--(get|list|unset|remove-section|edit)|-l$|-e$)/.test(a))) return null;
  if (rest.some((a) => /^(--)?rename-section$/.test(a))) {
    return rest.some((a) => /^(alias|include|includeif)(\.|$)/i.test(a)) ? { key: "include.path", value: "" } : null;
  }
  const at = rest.findIndex((a, i) => PROGRAM_KEY.test(a) && !takesNext.test(rest[i - 1] ?? ""));
  const value = at < 0 ? undefined : rest.slice(at + 1).find((a) => !/^--?[a-z-]+$/.test(a));
  return value === undefined ? null : { key: rest[at] as string, value };
}

/** What a git command (from its `git` word) runs besides git. `env`: the assignments in front of it. */
export function gitPrograms(argv: readonly string[], env: readonly string[] = []): GitPrograms {
  const git = gitWords(argv);
  const { sub, rest } = git;
  const out: GitPrograms = { runs: git.unknown || git.elsewhere || aliasUsed(git) !== null, scripts: [] };
  const run = (script: string | undefined) => {
    out.runs = true;
    if (script?.trim()) out.scripts.push(script);
  };
  const setting = (key: string, value: string | null) => {
    const name = /^alias\.(.+?)(\.command)?$/i.exec(key)?.[1];
    if (value === null || /^include/i.test(key)) run(undefined);
    else if (name) run(aliasScript(value, name.toLowerCase() === sub?.toLowerCase() ? rest : []));
    else run(value.replace(/^!/, ""));
  };
  for (const s of git.settings) if (PROGRAM_KEY.test(s.key)) setting(s.key, s.value);
  const aliased = env.some((a) => /^GIT_CONFIG_(KEY_\d+|PARAMETERS)=.*alias\./is.test(a));
  for (const a of env) {
    const [, name = "", , , value = ""] = PROGRAM_VARIABLE.exec(a) ?? [];
    if (!name) continue;
    if (!name.startsWith("GIT_CONFIG")) run(value);
    else if (/^GIT_CONFIG_VALUE_/.test(name)) run(aliased ? aliasScript(value, rest) : value.replace(/^!/, ""));
    else run(undefined);
  }
  if (sub === null) return out;
  if (sub === "rebase") for (const script of rebaseExecs(rest)) run(script);
  else if (sub === "submodule" || sub === "submodule--helper") {
    const at = rest.findIndex((a) => !a.startsWith("-"));
    if (rest[at] === "foreach") {
      const words = rest.slice(at + 1);
      while (words[0]?.startsWith("-")) if (words.shift() === "--") break;
      run(handedOver(words));
    }
  } else if (sub === "bisect") {
    if (rest[0] === "run") run(handedOver(rest.slice(rest[1] === "--" ? 2 : 1)));
  } else if (sub === "config") {
    const written = settingWritten(rest);
    if (written && /^include/i.test(written.key)) run(undefined);
    else if (written && /^alias\./i.test(written.key)) {
      const script = aliasScript(written.value);
      out.scripts.push(script);
      // An alias of git's own words (`st = status`) runs no more than they do.
      if (written.value.trim().startsWith("!") || gitPrograms(script.split(/\s+/)).runs) out.runs = true;
    } else if (written) out.scripts.push(written.value.replace(/^!/, ""));
  } else if (
    PROGRAM_COMMANDS.has(sub) ||
    rest.some((a) => PROGRAM_OPTION.test(a) || (sub === "grep" && a.startsWith("-O")))
  )
    out.runs = true;
  return out;
}

/** A repository's config, where an alias could be written by hand. */
export const isGitConfigFile = (p: string) =>
  /(^|[\\/])(\.git[\\/](.*[\\/])?config(\.worktree)?|\.gitconfig)$/i.test(p);

/** Whether a word names git: by its path, quoted, in any case, with Windows' `.exe`. */
const namesGit = (word: string) => {
  const w = word.replace(/["'*]/g, "");
  return [w, w.replaceAll("\\", "")].some((x) => /(^|[\\/])git(\.exe)?$/i.test(x));
};

/**
 * What an "always" rule from these words covers, for a git command: `null` when they aren't git's; `none` when no rule
 * is narrow enough (options before the subcommand, an alias, `config`, whose settings name programs); `checked` when
 * the subcommand runs programs in some form, so each command is read before the rule applies; else `plain`.
 */
export function gitRuleReach(words: readonly string[]): "none" | "checked" | "plain" | null {
  const [first = "", sub = ""] = words;
  if (!namesGit(first)) return null;
  if (first !== "git" || !GIT_COMMANDS.has(sub) || PROGRAM_COMMANDS.has(sub)) return "none";
  if (sub === "config" || sub === "submodule--helper") return "none";
  return MAY_RUN_PROGRAMS.has(sub) ? "checked" : "plain";
}
