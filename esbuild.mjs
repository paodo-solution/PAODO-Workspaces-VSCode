// Bundles the two halves of the extension. tsc only type-checks (npm run check); esbuild emits.
//   src/extension.ts   -> out/extension.js     Node, runs in VS Code's extension host
//   src/webview/chat.ts -> out/webview/chat.js  browser, runs inside the chat webview
//   src/test/*.test.ts  -> out/test/*.test.js   Node, unit tests of the pure modules (--tests only; never packaged)
import * as esbuild from "esbuild";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";

const watch = process.argv.includes("--watch");
const production = process.argv.includes("--production");
const tests = process.argv.includes("--tests");

const common = { bundle: true, sourcemap: !production, minify: production, logLevel: "info" };

if (tests) {
  const entryPoints = readdirSync("src/test").filter((f) => f.endsWith(".test.ts")).map((f) => `src/test/${f}`);
  await esbuild.build({ ...common, entryPoints, outdir: "out/test", platform: "node", format: "cjs", target: "node20", external: ["vscode"] });
  process.exit(0);
}

const builds = [
  {
    ...common,
    entryPoints: ["src/extension.ts"],
    outfile: "out/extension.js",
    platform: "node",
    format: "cjs",
    target: "node20",
    external: ["vscode"],
  },
  {
    ...common,
    entryPoints: ["src/webview/chat.ts"],
    outfile: "out/webview/chat.js",
    platform: "browser",
    format: "iife",
    target: "es2022",
  },
];

// VS Code's icon font, served to the webview next to its script.
mkdirSync("out/webview", { recursive: true });
for (const f of ["codicon.css", "codicon.ttf"]) copyFileSync(`node_modules/@vscode/codicons/dist/${f}`, `out/webview/${f}`);

if (watch) {
  for (const b of builds) await (await esbuild.context(b)).watch();
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
}
