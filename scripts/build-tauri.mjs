import { execFileSync } from "node:child_process";
import { mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const platform = { win32: "win32", darwin: "darwin" }[process.platform];
const exe = platform === "win32" ? ".exe" : "";
const esbuild = require.resolve(`@esbuild/${platform}-${process.arch}/${exe ? "esbuild.exe" : "bin/esbuild"}`);
const build = args => execFileSync(esbuild, args, { stdio: "inherit" });
const runtime = "src-tauri/runtime";
mkdirSync(runtime, { recursive: true });
build(["src/main/tauri-service.ts", "--platform=node", "--format=esm", "--bundle", "--outfile="+runtime+"/service.mjs"]);
copyFileSync(process.execPath, runtime+"/node"+exe);
copyFileSync("assets/codex-logo.svg", runtime+"/codex-logo.svg");
build(["src/renderer/main.tsx", "--bundle", "--jsx=automatic", "--format=esm", "--define:import.meta.env.DEV=false", "--minify", "--outfile=dist/ui/main.js"]);
mkdirSync("dist/assets", { recursive: true });
copyFileSync("assets/logo-light-1.png", "dist/assets/logo-light-1.png");
copyFileSync("src/preload/tauri.js", "dist/bridge.js");
writeFileSync("dist/index.html", `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="ui/main.css"><title>Codex Multi Launcher</title></head>
<body><div id="root"></div><script src="bridge.js"></script><script type="module" src="ui/main.js"></script></body></html>`);
