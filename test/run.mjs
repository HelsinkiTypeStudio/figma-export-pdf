// Bundles test/pipeline.ts (or, with --clean first, test/clean.ts) for Node and runs it
// with the given arguments.
import * as esbuild from "esbuild";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const name = args[0] === "--clean" ? (args.shift(), "clean") : "pipeline";
await esbuild.build({
  entryPoints: [`test/${name}.ts`], bundle: true, platform: "node", format: "esm",
  outfile: `test/.build/${name}.mjs`, logLevel: "warning",
});
const r = spawnSync(process.execPath, [`test/.build/${name}.mjs`, ...args], { stdio: "inherit" });
process.exit(r.status ?? 1);
