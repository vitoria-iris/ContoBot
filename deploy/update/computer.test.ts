import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NO_BOX_EXIT } from "../../apps/server/runner/install-script";

// This server as the agents' computer (docs/adr/doug-0248-this-server-as-the-agents-computer.md): `doug-update.sh
// computer` and the end of its `install`, with stand-ins for docker, systemd and the installer the image prints.
// `script` gives the question a terminal. Every folder it writes is the test's own.
const script = resolve(import.meta.dir, "doug-update.sh");
const IMAGE = "sha256:one";
const PROGRAM = "the program of the first image\n";
const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");
let root: string;
let dir: string;
let state: string;
let homes: string;
let units: string;

const DOCKER = `#!/bin/sh
S="$STATE"
echo "docker $*" >> "$S/calls"
env_of() { sed -n "s/^$1=//p" "$S/app-env" | tail -n1; }
if [ "$1" = compose ]; then shift
  case "$1" in
    config) echo postgres; echo dougbot ;;
    ps) echo c1 ;;
    up) cp "$DOUG_DIR/.env" "$S/app-env"
        if [ -f "$S/sick-with-token" ] && grep -q '^HOST_COMPUTER_TOKEN=.' "$S/app-env"; then touch "$S/sick"; else rm -f "$S/sick"; fi ;;
    exec) shift 4
      case "$2" in
        *FILES_DIR*) printf %s "$S" ;;
        'printf %s "\${'*) v=\${2#*\\{}; printf %s "$(env_of "\${v%%:-*}")" ;;
        *) sh -c "$2" ;;
      esac ;;
  esac
  exit 0
fi
case "$1" in
  inspect) case "$3" in *Health*) [ -f "$S/sick" ] && echo unhealthy || echo healthy ;; *) cat "$S/image" ;; esac ;;
  port) echo 127.0.0.1:3000 ;;
  run)
    case "$*" in
      *"--network none"*) ;; *) exit 9 ;; esac
    case "$*" in
      *sha256sum*) echo "$(sha256sum "$S/program" | cut -d' ' -f1)  /app/x" ;;
      *installScript*) cat "$S/installer" ;;
    esac ;;
esac
exit 0
`;

/** What the image's installer does here: refuses, fails, or leaves the service and the program, saying how it ran. */
const INSTALLER = `# host-computer-token.new
echo "installer $*" >> "$STATE/calls"
case "$*" in *--requirements*) [ -f "$STATE/no-tools" ] && echo 'Installing Codex failed: run this again, or install it yourself'; exit 0 ;; esac
[ ! -f "$STATE/no-box" ] || { echo "no user namespaces here"; exit ${NO_BOX_EXIT}; }
[ ! -f "$STATE/broken" ] || { echo "download failed"; exit 1; }
case "$*" in *--system*) unit="$DOUG_UNITS/agentes-runner.service" program="$DOUG_HOMES/system.mjs" ;;
  *) unit="$DOUG_HOMES/dougbot/.config/systemd/user/dougbot-runner.service" program="$DOUG_HOMES/dougbot/.dougbot-runner/dougbot-runner.mjs" ;; esac
mkdir -p "\${unit%/*}" "\${program%/*}"
echo "ExecStart=/bun /runner.mjs host --server x" > "$unit"
cp "$STATE/program" "$program"
touch "$STATE/active"
`;

const SYSTEMCTL = `#!/bin/sh
case "$*" in
  *--version*) echo "systemd 257 $(cat "$STATE/bpf")BPF_FRAMEWORK"; exit 0 ;;
  *is-active*) [ -f "$STATE/active" ]; exit $? ;;
esac
echo "systemctl $*" >> "$STATE/calls"
case "$*" in *disable*) rm -f "$STATE/active" ;; esac
`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "doug-computer-sh-"));
  dir = join(root, "contobot");
  state = join(root, "state");
  homes = join(root, "home");
  units = join(root, "units");
  const bin = join(root, "bin");
  for (const d of [dir, state, homes, units, bin, join(root, "systemd")]) mkdirSync(d);
  const fake = (name: string, text: string) => {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  };
  fake("docker", DOCKER);
  fake("systemctl", SYSTEMCTL);
  fake("id", '#!/bin/sh\ncase "$*" in "-u dougbot") echo 1500 ;; *) cat "$STATE/uid" ;; esac\n');
  fake("runuser", '#!/bin/sh\nshift 3\nexec "$@"\n');
  fake("journalctl", '#!/bin/sh\ncat "$STATE/journal"\n');
  fake("sleep", "#!/bin/sh\nexit 0\n");
  fake("flock", "#!/bin/sh\nexit 0\n");
  put("bpf", "-");
  put("uid", "0\n");
  put("image", `${IMAGE}\n`);
  put("program", PROGRAM);
  put("installer", INSTALLER);
  put("journal", "2026 serving 1 organization\n");
  put("calls", "");
  // No line break at its end, as a hand may leave it.
  writeFileSync(join(dir, ".env"), "CONTOBOT_SECRET=a-made-up-secret\nPOSTGRES_PASSWORD=made-up", { mode: 0o600 });
  put("app-env", readFileSync(join(dir, ".env"), "utf8"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (file: string, text: string) => writeFileSync(join(state, file), text);
const calls = () => readFileSync(join(state, "calls"), "utf8");
const dotEnv = () => readFileSync(join(dir, ".env"), "utf8");
const token = () => /^HOST_COMPUTER_TOKEN=(.*)$/m.exec(dotEnv())?.[1];
const mark = () =>
  existsSync(join(dir, ".doug-update-computer"))
    ? readFileSync(join(dir, ".doug-update-computer"), "utf8").trim()
    : null;

/** The command, with `answer` typed at a terminal, or with no terminal when it is null. */
function run(arg: string, answer: string | null, env: Record<string, string> = {}) {
  const command = ["sh", script, arg];
  const out = Bun.spawnSync(
    answer === null ? command : ["script", "-qec", command.join(" "), join(root, "typescript")],
    {
      stdin: Buffer.from(answer ?? "sim\n"),
      env: {
        ...process.env,
        LC_ALL: "C",
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        DOUG_DIR: dir,
        STATE: state,
        DOUG_UNITS: units,
        DOUG_HOMES: homes,
        DOUG_SYSTEMD_RUN: join(root, "systemd"),
        DOUG_CLIENTES_DIR: join(root, "clients"),
        ...env,
      },
    },
  );
  return { code: out.exitCode, out: `${out.stdout}${out.stderr}` };
}

describe.skipIf(process.platform !== "linux")("this server as the agents' computer", () => {
  test("yes: the program first, then the token in .env and the app with it; the token is never shown", () => {
    const r = run("computer", "sim\n");
    expect(r.out).toContain("na mesma máquina em que ficam os dados do ContoBot");
    expect(r.out).toContain("dividem o mesmo usuário");
    expect(r.out).toContain("Pronto. Este servidor é o computador dos agentes.");
    expect(r.code).toBe(0);
    const secret = token() ?? "";
    expect(secret.length).toBeGreaterThanOrEqual(64);
    expect(dotEnv()).toStartWith("CONTOBOT_SECRET=a-made-up-secret\nPOSTGRES_PASSWORD=made-up\nHOST_COMPUTER_TOKEN=");
    expect(statSync(join(dir, ".env")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, "host-computer-token"), "utf8")).toBe(secret);
    expect(statSync(join(dir, "host-computer-token")).mode & 0o777).toBe(0o600);
    for (const seen of [r.out, calls(), readFileSync(join(dir, "update.log"), "utf8")])
      expect(seen).not.toContain(secret);
    // Pinned to the image's own copy, and in place before the app is touched.
    expect(calls()).toContain(
      `installer --server http://127.0.0.1:3000 --host-token-file ${dir}/host-computer-token --runner-sha256 ${sha(PROGRAM)}\n`,
    );
    expect(calls().indexOf("installer --server")).toBeLessThan(calls().indexOf("compose up -d"));
    expect(mark()).toBe(IMAGE);
  });

  test("where systemd keeps agents apart, each has a user of its own", () => {
    put("bpf", "+");
    const r = run("computer", "s\n");
    expect(r.out).toContain("Cada agente trabalha com um usuário só dele");
    expect(r.out).not.toContain("dividem o mesmo usuário");
    expect(calls()).toContain("installer --system --desktop --server");
  });

  test("no, an unclear answer and then no, or the end of the input: nothing changes", () => {
    const before = dotEnv();
    for (const answer of ["não\n", "talvez\nnao\n", "\nn\n", "\u0004"]) {
      const r = run("computer", answer);
      expect(r.out).toContain("nada mudou");
      expect(r.out).toContain("doug-update.sh computer");
      expect(r.code).toBe(0);
    }
    expect(dotEnv()).toBe(before);
    expect(calls()).not.toContain("installer");
    expect(calls()).not.toContain("compose up");
    expect(existsSync(join(dir, "host-computer-token"))).toBe(false);
    expect(mark()).toBeNull();
  });

  test("without a terminal nobody said yes, whatever comes in", () => {
    const r = run("computer", null);
    expect(r.out).toContain("precisa de uma pessoa num terminal");
    expect(r.code).toBe(1);
    expect(token()).toBeUndefined();
    expect(calls()).not.toContain("installer");
  });

  test("agents that can't be isolated: refused with what is missing, ContoBot untouched", () => {
    put("no-box", "");
    const before = dotEnv();
    const r = run("computer", "sim\n");
    expect(r.code).toBe(1);
    expect(r.out).toContain("não dá para isolar os agentes");
    expect(r.out).toContain("no user namespaces here");
    expect(dotEnv()).toBe(before);
    expect(calls()).not.toContain("compose up");
    expect(mark()).toBeNull();
  });

  test("a failure of the program's install, or an app that doesn't come back with the token: as it was", () => {
    const before = dotEnv();
    put("broken", "");
    const failed = run("computer", "sim\n");
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("O ContoBot continua como estava");
    expect(dotEnv()).toBe(before);
    expect(calls()).not.toContain("compose up");

    rmSync(join(state, "broken"));
    put("sick-with-token", "");
    const sick = run("computer", "sim\n");
    expect(sick.code).toBe(1);
    expect(dotEnv()).toBe(`${before}\n`);
    // Up again without it, healthy, and the program stopped.
    expect(existsSync(join(state, "sick"))).toBe(false);
    expect(existsSync(join(state, "active"))).toBe(false);
    expect(mark()).toBeNull();

    // And again, once what was wrong is gone: the token already made is used.
    const made = readFileSync(join(dir, "host-computer-token"), "utf8");
    rmSync(join(state, "sick-with-token"));
    expect(run("computer", "sim\n").code).toBe(0);
    expect(token()).toBe(made);
  });

  test("again: nothing asked, installed, restarted or duplicated", () => {
    run("computer", "sim\n");
    const env = dotEnv();
    put("calls", "");
    // The answer of a terminal isn't even read.
    const r = run("computer", null);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Pronto.");
    expect(dotEnv()).toBe(env);
    expect(calls()).not.toContain("installer");
    expect(calls()).not.toContain("compose up");
    expect(calls()).not.toContain("systemctl restart");
  });

  test("a yes cut short goes on where it stopped", () => {
    writeFileSync(join(dir, ".doug-update-computer"), "pending\n");
    expect(run("computer", null).code).toBe(0);
    expect(token()?.length).toBeGreaterThanOrEqual(64);
    expect(mark()).toBe(IMAGE);
  });

  test("the token taken out of .env by hand is a new question", () => {
    run("computer", "sim\n");
    writeFileSync(join(dir, ".env"), "CONTOBOT_SECRET=a-made-up-secret\n");
    expect(run("computer", "não\n").out).toContain("nada mudou");
    expect(token()).toBeUndefined();
  });

  test("open sign-up, a computer for each workspace or a machine of several clients: refused before the question", () => {
    for (const [line, words] of [
      ["ALLOW_SIGNUP=TRUE", "deixa qualquer pessoa criar conta"],
      ["MACHINE_PROVISIONING=external", "mais de um cliente"],
      ["MACHINE_PROVISIONING=server", "mais de um cliente"],
    ] as const) {
      put("app-env", `${line}\n`);
      const r = run("computer", "sim\n");
      expect(r.code).toBe(1);
      expect(r.out).toContain(words);
      expect(r.out).not.toContain("(sim ou não)");
    }
    put("app-env", "");
    mkdirSync(join(root, "clients"));
    writeFileSync(join(root, "clients", "clientes.tsv"), "");
    expect(run("computer", "sim\n").out).toContain("mais de um cliente");
    expect(calls()).not.toContain("installer");
  });

  test("only as root", () => {
    put("uid", "1000\n");
    expect(run("computer", "sim\n").out).toContain("Rode com sudo.");
    expect(calls()).not.toContain("installer");
  });

  test("tools that didn't install and a program that doesn't answer are said, and undo nothing", () => {
    put("no-tools", "");
    const warned = run("computer", "sim\n");
    expect(warned.code).toBe(0);
    expect(warned.out).toContain("Não deu para instalar tudo");
    // The last thing it said of the server counts.
    put("journal", "x serving 1 organization\nx can't reach http://127.0.0.1:3000 (HTTP 502); trying again\n");
    const silent = run("computer", null);
    expect(silent.code).toBe(1);
    expect(silent.out).toContain("ainda não respondeu");
    expect(token()).toBeDefined();
  });

  describe("the timer", () => {
    test("a new image's program is installed when no agent works; the same one is only noted", () => {
      run("computer", "sim\n");
      put("calls", "");
      run("run", null);
      expect(calls()).not.toContain("docker run");

      put("image", "sha256:two\n");
      run("run", null);
      expect(calls()).not.toContain("installer");
      expect(mark()).toBe("sha256:two");

      put("image", "sha256:three\n");
      put("program", "newer\n");
      run("run", null);
      expect(calls()).toContain(`--runner-sha256 ${sha("newer\n")} --when-idle\n`);
      expect(calls()).not.toContain("--requirements");
      expect(mark()).toBe("sha256:three");
    });

    test("one that fails is tried again in an hour, and the computer goes on", () => {
      run("computer", "sim\n");
      put("image", "sha256:two\n");
      put("program", "newer\n");
      put("no-box", "");
      put("calls", "");
      run("run", null);
      run("run", null);
      expect(calls().split("installer --server").length).toBe(2);
      expect(mark()).toBe(IMAGE);
      expect(existsSync(join(state, "active"))).toBe(true);
    });

    test("nobody said yes, or the token was taken out: the timer installs nothing", () => {
      run("run", null);
      run("computer", "sim\n");
      writeFileSync(join(dir, ".env"), "CONTOBOT_SECRET=a-made-up-secret\n");
      put("image", "sha256:two\n");
      put("program", "newer\n");
      put("calls", "");
      run("run", null);
      expect(calls()).not.toContain("installer");
    });
  });

  test("every language has the same words, chosen by the server's locale", () => {
    const words = (locale: string) =>
      Bun.spawnSync(
        [
          "sh",
          "-c",
          `. "${resolve(import.meta.dir, "computer-words.sh")}"; computer_words; set | sed -n 's/^\\(W_[A-Z_]*\\)=..*/\\1/p'`,
        ],
        { env: { PATH: process.env.PATH ?? "", LC_ALL: locale } },
      ).stdout.toString();
    const names = words("en_US.UTF-8");
    expect(names.trim().split("\n").length).toBe(25);
    for (const l of [
      "pt_BR",
      "es_ES",
      "fr_FR",
      "de_DE",
      "it_IT",
      "nl_NL",
      "ja_JP",
      "ko_KR",
      "zh_CN",
      "id_ID",
      "tr_TR",
      "pl_PL",
      "ru_RU",
    ])
      expect(words(`${l}.UTF-8`)).toBe(names);
    for (const [locale, title] of [
      ["", "Este servidor"],
      ["C.UTF-8", "Este servidor"],
      ["sv_SE.UTF-8", "This server"],
      ["ru_RU.UTF-8", "Этот сервер"],
    ] as const)
      expect(run("computer", "no\n", { LC_ALL: locale, LANG: locale }).out).toContain(title);
  });
});
