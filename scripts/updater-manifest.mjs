// Writes the stable updater manifest (latest.json) for one release from its signed packages (UPD-08, #78;
// adapted from Unhollowed 2). See docs/UPDATER_SIGNING.md and docs/RELEASE.md.
//
//   node scripts/updater-manifest.mjs <folder> <version> [notes-file]
//
// <folder> holds the release assets under their release names (assetNames in updater-feed.mjs) with a .sig
// beside each package. The manifest is printed to stdout; nothing is uploaded here. It fails, and prints
// nothing, for a prerelease, a missing package or signature, a signature bound to another version, or one made
// by a key other than the embedded one (or UPDATER_PUBKEY, for tests).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, embeddedPubkey, keyId, signedVersion, verifies } from "./minisign.mjs";
import { TARGETS, assetNames, offeredTargets, releaseBase, stableVersionProblem } from "./updater-feed.mjs";

const [dir, version, notesFile] = process.argv.slice(2);
// The release that holds the packages: v<version>, or an isolated dry-run release.
const releaseTag = process.env.UPDATER_RELEASE_TAG ?? `v${version}`;
// The targets to offer (comma-separated); unset offers all four. Unlisted platforms get manual guidance.
let offered;
try {
  offered = offeredTargets(process.env.UPDATER_TARGETS);
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exit(1);
}

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

if (!dir || !version) fail("usage: updater-manifest.mjs <folder> <version> [notes-file]");
const problem = stableVersionProblem(version);
if (problem) fail(problem);

const names = assetNames(version);
const pubkey = embeddedPubkey();
const expectedKey = keyId(decode(pubkey));
const signatures = {};
for (const kind of new Set(Object.values(TARGETS))) {
  const name = names[kind];
  if (!existsSync(join(dir, name))) fail(`Missing updater package: ${name}`);
  const sigPath = join(dir, `${name}.sig`);
  if (!existsSync(sigPath)) fail(`Missing updater signature: ${name}.sig`);
  const signature = readFileSync(sigPath, "utf8").trim();
  const text = decode(signature);
  if (signedVersion(text) !== version) fail(`${name}.sig is not bound to version ${version}.`);
  if (keyId(text) !== expectedKey) fail(`${name}.sig was made by a different key than the embedded one.`);
  if (!verifies(readFileSync(join(dir, name)), signature, pubkey)) fail(`${name}.sig does not match the package.`);
  signatures[kind] = signature;
}

const manifest = {
  version,
  notes: notesFile ? readFileSync(notesFile, "utf8").trim() : "",
  pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  platforms: Object.fromEntries(
    offered.map((target) => [target, TARGETS[target]]).map(([target, kind]) => [target, { url: releaseBase(releaseTag) + encodeURIComponent(names[kind]), signature: signatures[kind] }]),
  ),
};
console.log(JSON.stringify(manifest, null, 2));
