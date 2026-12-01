import { afterEach, describe, expect, it } from "bun:test";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dir, "../..");
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const dir of temporaryDirectories.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function setup() {
  const temp = mkdtempSync(join(tmpdir(), "bridge-install-"));
  temporaryDirectories.push(temp);
  const project = join(temp, 'project $cash % & "quoted" ');
  const bin = join(temp, "bin");
  mkdirSync(project);
  mkdirSync(bin);
  cpSync(join(root, "src"), join(project, "src"), { recursive: true });
  cpSync(join(root, "service"), join(project, "service"), { recursive: true });
  cpSync(join(root, "tsconfig.json"), join(project, "tsconfig.json"));
  symlinkSync(join(root, "node_modules"), join(project, "node_modules"), "dir");
  writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 });
  writeFileSync(join(bin, "systemctl"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(bin, "id"), '#!/bin/sh\nif [ "$1" = "-u" ]; then echo 1234; else /usr/bin/id "$@"; fi\n', { mode: 0o755 });
  writeFileSync(join(bin, "sudo"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$INSTALL_LOG"\nif [ "$2" = "install" ]; then cp "$5" "$UNIT_OUTPUT"; fi\n', { mode: 0o755 });
  const log = join(temp, "install.log");
  const unit = join(temp, "installed.service");

  function run() {
    return spawnSync("sh", [join(project, "service/install.sh")], {
      cwd: temp,
      encoding: "utf8",
      env: {
        ...process.env,
        SUDO_USER: "",
        PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
        INSTALL_LOG: log,
        UNIT_OUTPUT: unit,
      },
    });
  }
  return { project, log, unit, run };
}

describe("systemd installer", () => {
  it("creates and checks the configuration, then installs an escaped unit", () => {
    const { project, log, unit, run } = setup();
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(readFileSync(join(project, "proxy.ts"), "utf8")).toBe(readFileSync(join(project, "src/index.ts"), "utf8"));
    expect(result.stderr).toContain("\x1b[31mConfigure ./proxy.ts");
    const installed = readFileSync(unit, "utf8");
    const path = realpathSync(project).replace(/\\/g, "\\\\").replace(/%/g, "%%").replace(/"/g, '\\"');
    expect(installed).toContain("WorkingDirectory=" + realpathSync(project).replace(/%/g, "%%") + "/.\n");
    expect(installed).toContain(path.replace(/\$/g, "$$$$") + '/proxy.ts"');
    expect(readFileSync(log, "utf8")).toContain("-A systemctl enable jellyStreamBridge.service");
  });

  it("preserves an existing configuration and does not print the copy warning", () => {
    const { project, run } = setup();
    const proxy = join(project, "proxy.ts");
    const config = 'const port: number = 1234;\nconsole.log(port);\n';
    writeFileSync(proxy, config);
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(readFileSync(proxy, "utf8")).toBe(config);
    expect(result.stderr).not.toContain("Configure ./proxy.ts");
  });

  it("does not install a service when the configuration fails type-checking", () => {
    const { project, log, unit, run } = setup();
    writeFileSync(join(project, "proxy.ts"), 'const port: number = "invalid";\n');
    const result = run();
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("error TS");
    expect(existsSync(log)).toBe(false);
    expect(existsSync(unit)).toBe(false);
  });
});
