#!/usr/bin/env node
/**
 * CKW installer smoke test — cross-platform (Linux/macOS/Windows), stdlib only.
 *
 * Runs `bin/install.js --defaults` non-interactively into throwaway directories
 * (with HOME/USERPROFILE redirected so it can't touch a real ~/.ckw), then asserts
 * the SessionStart hook in settings.json points at a file that exists on disk.
 *
 * Regression guards:
 *   - v1.0.0 default install registered a hook path that was never populated.
 *   - Upgrades from v1.0.0 kept the old hook command (the retired .sh script, or a
 *     ~/.claude path a project-local install never populated) instead of replacing it.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");

const install = path.join(process.cwd(), "bin", "install.js");
// realpath: macOS tmpdir is a symlink, and the installer sees the resolved cwd.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ckw-ci-")));

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// --defaults installs project-local, so settings.json lands in <project>/.claude
function runInstall(project, home, settings) {
  const settingsPath = path.join(project, ".claude", "settings.json");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  if (settings) fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

  cp.execFileSync(process.execPath, [install, "--defaults"], {
    cwd: project,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  return JSON.parse(fs.readFileSync(settingsPath, "utf8"));
}

function ckwCommands(settings) {
  return settings.hooks.SessionStart.flatMap((entry) => entry.hooks || [])
    .map((h) => h.command || "")
    .filter((command) => command.includes("ckw-session-init"));
}

function checkWorkingHook(settings, project) {
  const commands = ckwCommands(settings);
  check(commands.length === 1, `expected 1 CKW hook, found ${commands.length}: ${commands}`);
  const m = commands[0].match(/^node "(.+)"$/);
  check(m, `could not parse hook command: ${commands[0]}`);
  const expected = path.join(project, ".claude", "hooks", "ckw-session-init.js");
  check(m[1] === expected, `hook points at ${m[1]}, expected ${expected}`);
  check(fs.existsSync(m[1]), `registered hook file does not exist: ${m[1]}`);
}

function settingsWith(command) {
  return {
    theme: "dark",
    hooks: {
      SessionStart: [
        { matcher: "startup", hooks: [{ type: "command", command: "echo unrelated" }] },
        { matcher: "startup|resume", hooks: [{ type: "command", command }] },
      ],
    },
  };
}

const cases = {
  "fresh install registers a hook that exists": (project, home) => {
    checkWorkingHook(runInstall(project, home), project);
  },

  "upgrade replaces the retired .sh hook and keeps other settings": (project, home) => {
    const before = settingsWith("bash ~/.claude/hooks/ckw-session-init.sh");
    const after = runInstall(project, home, before);
    checkWorkingHook(after, project);

    // Everything except the CKW command itself must be untouched.
    before.hooks.SessionStart[1].hooks[0].command = ckwCommands(after)[0];
    check(
      JSON.stringify(after) === JSON.stringify(before),
      `unrelated settings changed: ${JSON.stringify(after)}`
    );
  },

  "upgrade replaces a .js hook path this install never populated": (project, home) => {
    const before = settingsWith("node ~/.claude/hooks/ckw-session-init.js");
    checkWorkingHook(runInstall(project, home, before), project);
  },

  "re-running the installer changes nothing": (project, home) => {
    const first = runInstall(project, home);
    const second = runInstall(project, home);
    check(JSON.stringify(first) === JSON.stringify(second), "second run changed settings.json");
  },

  "working custom commands are left alone": (project) => {
    // Home is the project here, so ~/.claude is the install location.
    for (const command of [
      "node ~/.claude/hooks/ckw-session-init.js",
      'node "$HOME/.claude/hooks/ckw-session-init.js"',
      'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/ckw-session-init.js',
      `/custom/bin/node "${path.join(project, ".claude", "hooks", "ckw-session-init.js")}"`,
    ]) {
      const after = runInstall(project, project, settingsWith(command));
      check(ckwCommands(after)[0] === command, `rewrote a working command: ${command}`);
    }
  },
};

let failures = 0;
try {
  Object.entries(cases).forEach(([name, run], i) => {
    const dir = path.join(root, `case ${i}`);
    try {
      run(path.join(dir, "project"), path.join(dir, "home"));
      console.log(`  OK: ${name}`);
    } catch (err) {
      failures++;
      console.log(`  FAIL: ${name}\n        ${err.message}`);
    }
  });
} finally {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* best-effort cleanup */
  }
}
process.exit(failures ? 1 : 0);
