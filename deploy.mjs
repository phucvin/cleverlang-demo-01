#!/usr/bin/env node
// Deploy web/ to Puter hosting using the authenticated puter-sh profile
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const npmGlobalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
const puterShellBase = path.join(npmGlobalRoot, "@heyputer", "shell", "node_modules");

const { default: Conf } = await import(path.join(puterShellBase, "conf/dist/source/index.js"));
const { puter } = await import(path.join(puterShellBase, "@heyputer/puter.js/src/index.js"));

const config = new Conf({ projectName: "puter-sh" });
const uuid = config.get("selected_profile");
const profiles = config.get("profiles") ?? [];
const profile = profiles.find((v) => v.uuid === uuid) ?? profiles[0];
if (!profile?.token) {
  console.error("Not logged in to puter-sh. Run `puter-sh login` first.");
  process.exit(1);
}
puter.setAuthToken(profile.token);

const user = await puter.auth.getUser();
const subdomain = process.argv[2] || "clvr-arena";
const remoteDir = `/${user.username}/${subdomain}`;
const localDir = path.join(__dirname, "web");

await puter.fs.mkdir(remoteDir, { overwrite: true, createMissingParents: true }).catch(() => {});
for (const file of fs.readdirSync(localDir)) {
  const full = path.join(localDir, file);
  if (!fs.statSync(full).isFile()) continue;
  const buf = fs.readFileSync(full);
  await puter.fs.write(`${remoteDir}/${file}`, new Blob([buf]), { overwrite: true });
  console.log(`Uploaded ${file} (${buf.length} bytes)`);
}

let site;
try {
  site = await puter.hosting.create(subdomain, remoteDir);
} catch {
  site = await puter.hosting.update(subdomain, remoteDir);
}
console.log(`Live at: https://${site.subdomain}.puter.site`);
process.exit(0);
