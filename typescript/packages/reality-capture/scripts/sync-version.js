const fs = require("node:fs");
const path = require("node:path");
const packageJson = require("../package.json");

const versionFilePath = path.join(__dirname, "..", "src", "version.ts");
const versionSource = `export const SDK_VERSION = ${JSON.stringify(packageJson.version)};\n`;

if (fs.readFileSync(versionFilePath, "utf8") !== versionSource) {
  fs.writeFileSync(versionFilePath, versionSource);
}
