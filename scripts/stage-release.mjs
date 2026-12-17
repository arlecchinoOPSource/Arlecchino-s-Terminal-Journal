// Copies one platform's signed bundles into a release folder under their release names (UPD-08, #78).
//
//   node scripts/stage-release.mjs <macos|windows> <bundle-dir> <out-dir>
//
// <bundle-dir> is Tauri's bundle folder from `tauri build` with updater artifacts, for example
// src-tauri/target/universal-apple-darwin/release/bundle. Each updater package must have a .sig bound to the
// app's version and made by the embedded key. Writes BUILD-INFO-<platform>.txt naming the commit, and refuses a
// working tree with uncommitted changes to tracked files, so a release is built only from a committed revision.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { versions } from "./check_version.mjs";
import { decode, embeddedPubkey, keyId, signedVersion, verifies } from "./minisign.mjs";
import { assetNames } from "./updater-feed.mjs";

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

const [platform, bundle, out] = process.argv.slice(2);
if (!["macos", "windows"].includes(platform) || !bundle || !out) fail("usage: stage-release.mjs <macos|windows> <bundle-dir> <out-dir>");
const found = new Set(Object.values(versions()));
if (found.size !== 1) fail("package.json, tauri.conf.json and Cargo.toml disagree on the version.");
const [version] = found;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const dirty = git("status", "--porcelain", "--untracked-files=no");
if (dirty) {
  // Name what changed (paths and line counts only), so a build step that rewrites a tracked file can be found.
  console.error(`${dirty}\n${git("diff", "--stat")}`);
  fail("Commit or discard changes to tracked files before staging a release.");
}
const commit = process.env.GITHUB_SHA ?? git("rev-parse", "HEAD");

const names = assetNames(version);
const find = (folder, suffix) => {
  const dir = join(bundle, folder);
  const matches = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(suffix)) : [];
  if (matches.length !== 1) fail(`Expected one ${suffix} in ${dir}, found ${matches.length}.`);
  return join(dir, matches[0]);
};
// [source, release name, signed for the updater]
const files = platform === "macos"
  ? [[find("macos", ".app.tar.gz"), names.app, true], [find("dmg", ".dmg"), names.dmg, false]]
  : [[find("nsis", "-setup.exe"), names.nsis, true], [find("msi", ".msi"), names.msi, true]];

const pubkey = embeddedPubkey();
mkdirSync(out, { recursive: true });
for (const [source, name, signed] of files) {
  copyFileSync(source, join(out, name));
  if (!signed) continue;
  if (!existsSync(`${source}.sig`)) fail(`${source} has no updater signature. Build with the updater key and createUpdaterArtifacts.`);
  const signature = readFileSync(`${source}.sig`, "utf8").trim();
  const text = decode(signature);
  if (signedVersion(text) !== version) fail(`${name}: the signature is not bound to ${version}.`);
  if (keyId(text) !== keyId(decode(pubkey))) fail(`${name}: signed by a key other than the embedded one.`);
  if (!verifies(readFileSync(source), signature, pubkey)) fail(`${name}: the signature does not match.`);
  writeFileSync(join(out, `${name}.sig`), `${signature}\n`);
}
writeFileSync(join(out, `BUILD-INFO-${platform}.txt`), `version: ${version}\ncommit: ${commit}\n`);
console.log(`Staged ${platform} ${version} from ${commit} in ${out}.`);
