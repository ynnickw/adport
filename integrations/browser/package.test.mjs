import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import "./package.mjs";

for (const store of ["chromium", "firefox"]) {
  test(`${store} archive contains the popup and its local dependencies`, () => {
    const unzip = (flag, ...paths) =>
      execFileSync("unzip", [flag, store + ".zip", ...paths], {
        cwd: import.meta.dirname,
        encoding: "utf8",
      });
    const manifest = JSON.parse(unzip("-p", "manifest.json"));
    assert.equal(Boolean(manifest.browser_specific_settings), store === "firefox");
    const popup = manifest.action.default_popup;
    assert.match(unzip("-p", popup), /src="popup.js"/);
    const script = new URL("popup.js", "file:///" + popup);
    const imports = unzip("-p", script.pathname.slice(1)).matchAll(/from "(.+?)"/g);
    const dependencies = Array.from(imports, ([, path]) => new URL(path, script).pathname.slice(1));
    assert.deepEqual(unzip("-Z1").trim().split("\n").sort(), [
      "manifest.json", manifest.icons[128], popup, script.pathname.slice(1), ...dependencies,
    ].sort());
  });
}
