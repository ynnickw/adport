import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const dir = fs.mkdtempSync(join(tmpdir(), "adport-"));
for (const file of ["popup.html", "popup.js", "report.mjs", "icon.png"])
  fs.copyFileSync(file, join(dir, file));
const manifest = JSON.parse(fs.readFileSync("manifest.json"));
for (const store of ["chromium", "firefox"]) {
  if (store === "firefox")
    manifest.browser_specific_settings = {
      gecko: {
        id: "campaign-guard@adport.dev",
        data_collection_permissions: { required: ["authenticationInfo"] },
      },
    };
  fs.writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  execFileSync("zip", ["-q", resolve(store + ".zip"), ...fs.readdirSync(dir)], {
    cwd: dir,
  });
}
fs.rmSync(dir, { recursive: true });
