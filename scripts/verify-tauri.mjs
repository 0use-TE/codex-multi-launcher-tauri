import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const home = await mkdtemp(path.join(tmpdir(), "tauri-profile-"));
const exe = path.resolve("src-tauri/target/release/codex-multi-launcher.exe");
const worker = spawn("src-tauri/runtime/node.exe", ["src-tauri/runtime/service.mjs"], {
  env: { ...process.env, APPDATA: home, LOCALAPPDATA: home, TAURI_MANAGER_EXE: exe,
    CODEX_PROFILE_MANAGER_HOME_OVERRIDE: home },
  stdio: ["pipe", "pipe", "inherit"]
});
const responses = createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
let sequence = 0;
async function call(channel, input) {
  const id = ++sequence;
  worker.stdin.write(JSON.stringify({ id, channel, input }) + "\n");
  const response = JSON.parse((await responses.next()).value);
  assert.equal(response.id, id);
  if (response.error) throw Error(response.error);
  return response.result;
}
try {
  assert.deepEqual(await call("profiles:list"), []);
  const { profile } = await call("profiles:create", {
    name: "Tauri Smoke", inheritDefaultConfig: false,
    codexAppPath: path.join(home, "Codex.exe"),
    provider: { type: "third_party_responses", displayName: "Test", baseUrl: "https://example.com/v1",
      model: "gpt-5.2", apiKey: "fake-key-for-test", reasoningEffort: "medium" }
  });
  assert.ok((await readFile(profile.paths.launcherPath, "utf8")).includes(exe));
  assert.equal((await call("profiles:list")).length, 1);
  await call("profiles:delete", profile.id);
  assert.deepEqual(await call("profiles:list"), []);
  await call("profiles:restore", profile.id);
  assert.equal((await call("profiles:list")).length, 1);
  await call("profiles:delete-permanently", profile.id);
  assert.deepEqual(await call("profiles:list", true), []);
  await assert.rejects(call("invalid"), /Unknown command/);
  console.log("Profile lifecycle, shortcut and IPC passed");
} finally {
  worker.stdin.end();
  await rm(home, {recursive:true, force:true});
}
