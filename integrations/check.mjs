import { execFileSync } from "node:child_process";
import { join } from "node:path";

const root = import.meta.dirname;
for (const adapter of ["automation/activepieces", "raycast", "automation/zapier"]) {
  const cwd = join(root, adapter);
  const npm = (...args) =>
    execFileSync("npm", args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  npm("ci", "--ignore-scripts", "--no-audit", "--no-fund");
  if (adapter === "automation/zapier") {
    npm("test");
    npm("run", "validate");
  } else {
    npm("run", "build");
  }
}

execFileSync(process.execPath, [
  "--test",
  "reports.test.mjs",
  "reporting/report.test.mjs",
  "browser/package.test.mjs",
  "discord/smoke.mjs",
  "supabase/edge.test.mjs",
], { cwd: root, stdio: "inherit" });
