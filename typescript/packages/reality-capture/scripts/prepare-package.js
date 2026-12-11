const { spawnSync } = require("node:child_process");
const path = require("node:path");

require("./sync-version");

const packageRoot = path.resolve(__dirname, "..");
const tscPath = require.resolve("typescript/bin/tsc");

for (const config of ["tsconfig.node.json", "tsconfig.web.json"]) {
  const result = spawnSync(process.execPath, [tscPath, "-p", config], {
    cwd: packageRoot,
    stdio: "inherit",
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
