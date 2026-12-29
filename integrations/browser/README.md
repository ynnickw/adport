# Adport Campaign Guard

From the repository root, run `node integrations/browser/package.mjs` with Node.js 22+ and `zip`. Both archives are written to this folder.

- **Chrome or Edge**. Extract `chromium.zip` and select **Load unpacked** in developer mode.
- **Firefox**. Select `firefox.zip` in `about:debugging` for a temporary installation.

Open Campaign Guard and enter a project key with only `tools:read`. The popup uses local extension storage, which is
not an encrypted vault. Remove clears the key. No tabs or page contents are read.
Only the key and report parameters go to app.adport.dev. No analytics.
[Privacy](https://adport.dev/privacy) · [Support](https://adport.dev/support)
