import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const browser = import.meta.dirname;
const manifest = JSON.parse(readFileSync(join(browser, "manifest.json")));
const files = [
  "browser/popup.html",
  "browser/popup.js",
  "browser/digest.mjs",
  "browser/icon.png",
  "shared/report.mjs",
];

// Build fresh archives so zip never retains files from an older release.
const dir = mkdtempSync(join(browser, ".package-"));
try {
  for (const store of ["chromium", "firefox"]) {
    const config = { ...manifest };
    if (store === "firefox")
      config.browser_specific_settings = {
        gecko_android: { strict_min_version: "142.0" },
        gecko: {
          id: "campaign-guard@adport.dev",
          strict_min_version: "140.0",
          data_collection_permissions: { required: ["authenticationInfo"] },
        },
      };
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(config));
    const archive = join(dir, store + ".zip");
    execFileSync("zip", ["-q", archive, "manifest.json"], { cwd: dir });
    execFileSync("zip", ["-q", archive, ...files], { cwd: resolve(browser, "..") });
    renameSync(archive, join(browser, store + ".zip"));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
