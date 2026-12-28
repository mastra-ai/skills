import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = join(dirname(fileURLToPath(import.meta.url)), "provider-registry.mjs");

function createProject(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "provider-registry-")));
  t.after(() => rmSync(root, { recursive: true }));
  const project = join(root, "project");
  const installedScript = join(root, "provider-registry.mjs");
  mkdirSync(project);
  copyFileSync(script, installedScript);
  return {
    project,
    run: (cwd = project) => spawnSync(process.execPath, [installedScript, "--list"], { cwd, encoding: "utf8" }),
  };
}

function writeRegistry(core, provider = "test") {
  mkdirSync(join(core, "dist"), { recursive: true });
  writeFileSync(
    join(core, "dist/provider-registry.json"),
    JSON.stringify({ providers: { [provider]: { name: "Test", models: ["test-1"] } } }),
  );
}

function createIsolatedCore(project) {
  const store = join(project, "node_modules/.bun/@mastra+core@1.65.0/node_modules/@mastra/core");
  writeRegistry(store);
  return store;
}

function linkCore(project, workspace, store) {
  const linkedCore = join(project, workspace, "node_modules/@mastra/core");
  mkdirSync(dirname(linkedCore), { recursive: true });
  symlinkSync(store, linkedCore, "dir");
}

test("finds @mastra/core in an isolated-linker workspace", (t) => {
  const { project, run } = createProject(t);
  linkCore(project, "apps/core", createIsolatedCore(project));

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /test\s+Test\s+1/);
});

test("accepts two workspace links to the same registry", (t) => {
  const { project, run } = createProject(t);
  const store = createIsolatedCore(project);
  linkCore(project, "apps/api", store);
  linkCore(project, "apps/web", store);

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /test\s+Test\s+1/);
});

test("reports distinct fallback installations and lets the caller select an app by cwd", (t) => {
  const { project, run } = createProject(t);
  linkCore(project, "apps/api", createIsolatedCore(project));
  const backup = join(project, "backup/node_modules/@mastra/core");
  writeRegistry(backup, "old");

  const result = run();
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Multiple @mastra\/core installations found/);
  assert.ok(result.stderr.includes(join(project, "apps/api/node_modules/@mastra/core/dist/provider-registry.json")));
  assert.ok(result.stderr.includes(join(backup, "dist/provider-registry.json")));
  assert.match(result.stderr, /Run this command from the application directory/);

  const appResult = run(join(project, "apps/api"));
  assert.equal(appResult.status, 0, appResult.stderr);
  assert.match(appResult.stdout, /test\s+Test\s+1/);
});

test("prefers a direct cwd installation over a nested one", (t) => {
  const { project, run } = createProject(t);
  writeRegistry(join(project, "node_modules/@mastra/core"), "direct");
  linkCore(project, "apps/api", createIsolatedCore(project));

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /direct\s+Test\s+1/);
});

test("preserves the missing-registry error with no linked installation", (t) => {
  const { project, run } = createProject(t);
  createIsolatedCore(project);

  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Error: Could not load provider registry/);
  assert.ok(result.stderr.includes(join(project, "node_modules/@mastra/core/dist/provider-registry.json")));
  assert.match(result.stderr, /ENOENT/);
});

test("finds the app installation when run from a subfolder of the app", (t) => {
  const { project, run } = createProject(t);
  linkCore(project, "apps/api", createIsolatedCore(project));
  const subfolder = join(project, "apps/api/src/agents");
  mkdirSync(subfolder, { recursive: true });

  const result = run(subfolder);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /test\s+Test\s+1/);
});

test("prefers the nearest ancestor installation over nested ones", (t) => {
  const { project, run } = createProject(t);
  writeRegistry(join(project, "apps/api/node_modules/@mastra/core"), "nearest");
  writeRegistry(join(project, "apps/api/src/fixtures/node_modules/@mastra/core"), "nested");
  const subfolder = join(project, "apps/api/src");

  const result = run(subfolder);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /nearest\s+Test\s+1/);
});

test("searches nested workspaces up to four levels deep", (t) => {
  const { project, run } = createProject(t);
  linkCore(project, "packages/scope/group/app", createIsolatedCore(project));

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /test\s+Test\s+1/);
});

test("does not search deeper than four levels", (t) => {
  const { project, run } = createProject(t);
  linkCore(project, "a/b/c/d/e", createIsolatedCore(project));

  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Error: Could not load provider registry/);
});

test("prefers the caller's installation over the one beside the installed script", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "provider-registry-")));
  t.after(() => rmSync(root, { recursive: true }));
  const rootCore = join(root, "node_modules/@mastra/core");
  writeRegistry(rootCore, "root");
  const installedScript = join(rootCore, "skills/mastra/scripts/provider-registry.mjs");
  mkdirSync(dirname(installedScript), { recursive: true });
  copyFileSync(script, installedScript);
  const app = join(root, "apps/api");
  writeRegistry(join(app, "node_modules/@mastra/core"), "app");

  const result = spawnSync(process.execPath, [installedScript, "--list"], { cwd: app, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /app\s+Test\s+1/);
  assert.doesNotMatch(result.stdout, /root\s+Test/);
});

function runInRegistry(t, providers, args) {
  const { project } = createProject(t);
  const core = join(project, "node_modules/@mastra/core");
  mkdirSync(join(core, "dist"), { recursive: true });
  writeFileSync(join(core, "dist/provider-registry.json"), JSON.stringify({ providers }));
  return spawnSync(process.execPath, [script, ...args], { cwd: project, encoding: "utf8" });
}

test("recommends the mastra init default for a provider", (t) => {
  const result = runInRegistry(t, { openai: { name: "OpenAI", models: ["gpt-6.1-sol", "gpt-6.2-sol"] } }, [
    "--provider",
    "openai",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Recommended default: openai\/gpt-6\.2-sol/);
});

test("lists recommended defaults the registry contains", (t) => {
  const result = runInRegistry(
    t,
    {
      openai: { name: "OpenAI", models: ["gpt-6.2-sol"] },
      anthropic: { name: "Anthropic", models: ["claude-sonnet-5-5"] },
      google: { name: "Google", models: ["gemini-4-neon"] },
    },
    ["--list"],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /Recommended defaults:\n  openai\/gpt-6\.2-sol\n  anthropic\/claude-sonnet-5-5\n  google\/gemini-4-neon\n/,
  );
});

test("does not recommend a default that is missing or deprecated", (t) => {
  const providers = {
    openai: { name: "OpenAI", models: ["gpt-6.2-sol"], deprecatedModels: ["gpt-6.2-sol"] },
    anthropic: { name: "Anthropic", models: ["claude-opus-5"] },
  };
  for (const args of [["--provider", "openai"], ["--provider", "anthropic"], ["--list"]]) {
    const result = runInRegistry(t, providers, args);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /Recommended/);
  }
});

test("marks deprecated models without hiding them from the provider list", (t) => {
  const mistral = {
    name: "Mistral",
    models: ["codestral-2508", "mistral-large-latest"],
    deprecatedModels: ["codestral-2508"],
  };
  const result = runInRegistry(t, { mistral }, ["--provider", "mistral"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^  codestral-2508 \(deprecated\)$/m);
  assert.match(result.stdout, /^  mistral-large-latest$/m);
});
