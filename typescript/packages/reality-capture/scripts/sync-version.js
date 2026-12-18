const fs = require("node:fs");
const path = require("node:path");
const packageJson = require("../package.json");

const versionFilePath = path.join(__dirname, "..", "src", "version.ts");
const versionSource = `export const SDK_VERSION = ${JSON.stringify(packageJson.version)};\n`;

// Ignore line endings: Windows checkouts (core.autocrlf) have CRLF, which must not dirty the file.
if (fs.readFileSync(versionFilePath, "utf8").replace(/\r\n/g, "\n") !== versionSource) {
  fs.writeFileSync(versionFilePath, versionSource);
}
