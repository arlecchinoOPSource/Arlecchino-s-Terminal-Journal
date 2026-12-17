// Checks an updater manifest before it may become the stable feed (UPD-08, #78; adapted from Unhollowed 2).
//
//   node scripts/updater-feed.mjs <manifest.json> [--current <feed.json>]
//        [--release-tag <tag>] [--assets <folder>] [--allow-older] [--targets <a,b>]
//
// Every package the manifest names is fetched anonymously from its public URL (or read from --assets, for
// tests), checked against the release's SHA256SUMS and verified with the embedded key for the manifest's
// version. Promotion must be to a strictly newer stable version than --current (the live feed) unless
// --allow-older (withdrawal to an earlier good release). Any problem fails and nothing should be published.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { decode, embeddedPubkey, keyId, signedVersion, verifies } from "./minisign.mjs";

export const REPOSITORY = "arlecchinoOPSource/Arlecchino-s-Terminal-Journal";
/** Hosts a public release download may pass through: GitHub, then its asset storage. */
const DOWNLOAD_HOSTS = new Set(["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** Release asset names for one version. The DMG is for manual installs and is not in the feed. */
export const assetNames = (version) => ({
  app: `Terminal_${version}_universal.app.tar.gz`,
  dmg: `Terminal_${version}_universal.dmg`,
  nsis: `Terminal_${version}_x64-setup.exe`,
  msi: `Terminal_${version}_x64_en-US.msi`,
});
/**
 * Each installer family has its own key, and there is no bare `windows-x86_64`, so an MSI install never
 * falls through to the NSIS setup (ADR-004). The universal app serves both Mac architectures.
 */
export const TARGETS = {
  "darwin-aarch64-app": "app",
  "darwin-x86_64-app": "app",
  "windows-x86_64-nsis": "nsis",
  "windows-x86_64-msi": "msi",
};
/**
 * The targets a feed offers. Empty means all four. A smaller set leaves the rest on manual download (the app
 * reports `Manual` for a platform the feed does not list), so an unverified automatic path stays disabled.
 */
export function offeredTargets(list) {
  if (!list) return Object.keys(TARGETS).sort();
  const targets = [...new Set(list.split(",").map((t) => t.trim()).filter(Boolean))].sort();
  const unknown = targets.filter((t) => !(t in TARGETS));
  if (unknown.length) throw new Error(`Unknown updater target: ${unknown.join(", ")}.`);
  if (!targets.length) throw new Error("A feed must offer at least one target.");
  return targets;
}
export const releaseBase = (tag) => `https://github.com/${REPOSITORY}/releases/download/${tag}/`;

/** SemVer 2.0 precedence: negative, zero, or positive, like a comparator. */
export function compareVersions(a, b) {
  const [, ...x] = SEMVER.exec(a);
  const [, ...y] = SEMVER.exec(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return Number(x[i]) - Number(y[i]);
  if (!x[3] || !y[3]) return x[3] ? -1 : y[3] ? 1 : 0;
  const p = x[3].split(".");
  const q = y[3].split(".");
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    if (p[i] === q[i]) continue;
    const [m, n] = [/^\d+$/.test(p[i]), /^\d+$/.test(q[i])];
    if (m && n) return Number(p[i]) - Number(q[i]);
    if (m !== n) return m ? -1 : 1;
    return p[i] < q[i] ? -1 : 1;
  }
  return 0;
}

/** A stable version, or the reason it cannot be one. */
export function stableVersionProblem(version) {
  if (typeof version !== "string" || !SEMVER.test(version)) return "The manifest has no valid SemVer version.";
  if (SEMVER.exec(version)[4]) return `${version} is a prerelease; the stable feed never offers prereleases.`;
  return null;
}

/** Fetches a public release asset without credentials, following redirects only over HTTPS to GitHub hosts. */
async function fetchPublic(url) {
  let target = url;
  for (let hop = 0; hop < 5; hop++) {
    const parsed = new URL(target);
    if (parsed.protocol !== "https:" || !DOWNLOAD_HOSTS.has(parsed.hostname))
      throw new Error(`${target} is not an HTTPS GitHub release address.`);
    const response = await fetch(target, { redirect: "manual" });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      target = new URL(response.headers.get("location") ?? "", target).href;
      continue;
    }
    if (!response.ok) throw new Error(`${url} is not publicly available (HTTP ${response.status}).`);
    return Buffer.from(await response.arrayBuffer());
  }
  throw new Error(`${url} redirects too many times.`);
}

export async function checkFeed(manifest, { releaseTag, assets, current, allowOlder = false, targets: offered } = {}) {
  const { version, platforms } = manifest ?? {};
  const versionProblem = stableVersionProblem(version);
  if (versionProblem) throw new Error(versionProblem);
  if (Number.isNaN(Date.parse(manifest.pub_date ?? ""))) throw new Error("The manifest has no valid pub_date.");
  if (typeof manifest.notes !== "string") throw new Error("The manifest has no notes.");
  if (process.env.GITHUB_REPOSITORY && process.env.GITHUB_REPOSITORY !== REPOSITORY)
    throw new Error(`Only ${REPOSITORY} publishes Terminal's feed, not ${process.env.GITHUB_REPOSITORY}.`);
  const tag = releaseTag ?? `v${version}`;
  if (tag !== `v${version}` && tag !== `dry-run-v${version}`) throw new Error(`Release ${tag} does not hold version ${version}.`);
  const targets = Object.keys(platforms ?? {}).sort();
  const expected = offeredTargets(offered);
  if (targets.join() !== expected.join()) throw new Error(`The manifest must list exactly: ${expected.join(", ")}.`);

  const base = releaseBase(tag);
  const names = assetNames(version);
  const pubkey = embeddedPubkey();
  const key = keyId(decode(pubkey));
  const download = async (name) => {
    if (!assets) return fetchPublic(base + encodeURIComponent(name));
    const path = join(assets, name);
    if (!existsSync(path)) throw new Error(`Release asset not found: ${name}`);
    return readFileSync(path);
  };
  const sums = new Map(
    (await download("SHA256SUMS")).toString("utf8").split("\n")
      .map((line) => /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim())).filter(Boolean)
      .map(([, digest, name]) => [name, digest]),
  );
  for (const name of Object.values(names))
    if (!sums.has(name)) throw new Error(`SHA256SUMS does not list ${name}.`);

  const checked = new Map();
  for (const [target, entry] of Object.entries(platforms)) {
    const name = names[TARGETS[target]];
    if (entry?.url !== base + encodeURIComponent(name)) throw new Error(`${target} must point at ${base}${name}, not ${entry?.url}.`);
    const text = decode(entry.signature ?? "");
    if (signedVersion(text) !== version) throw new Error(`${target}: the signature is not bound to version ${version}.`);
    if (keyId(text) !== key) throw new Error(`${target}: the signature was made by a different key.`);
    if (!checked.has(name)) {
      const data = await download(name);
      const digest = createHash("sha256").update(data).digest("hex");
      if (sums.get(name) !== digest) throw new Error(`${name}: SHA-256 ${digest} does not match SHA256SUMS.`);
      checked.set(name, data);
    }
    if (!verifies(checked.get(name), entry.signature, pubkey)) throw new Error(`${target}: the signature does not match ${name}.`);
  }
  if (current) {
    const live = current.version;
    if (!allowOlder && compareVersions(version, live) <= 0) throw new Error(`${version} is not newer than the live feed's ${live}.`);
  }
  return `Feed OK: ${version}, ${targets.length} targets, ${checked.size} packages verified from ${tag}.`;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { current: { type: "string" }, "release-tag": { type: "string" }, assets: { type: "string" }, "allow-older": { type: "boolean", default: false }, targets: { type: "string" } },
  });
  try {
    const [file] = positionals;
    if (!file) throw new Error("usage: updater-feed.mjs <manifest.json> [options]");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    const current = values.current && existsSync(values.current) ? JSON.parse(readFileSync(values.current, "utf8")) : undefined;
    console.log(await checkFeed(manifest, { releaseTag: values["release-tag"], assets: values.assets, current, allowOlder: values["allow-older"], targets: values.targets }));
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
}

// Runs as a script; tests import checkFeed without running it.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
