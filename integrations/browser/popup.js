import { report, digest } from "./report.mjs";
const local = (globalThis.browser ?? chrome).storage.local;
const el = (s) => document.querySelector(s);
let revision = 0;
async function refresh() {
  const id = ++revision;
  let message = "Add a project key to see spend.";
  el("output").textContent = "Loading…";
  try {
    const { key } = await local.get("key");
    if (key) message = digest(await report(key));
    else el("details").open = true;
  } catch (e) {
    message = e.message;
  }
  if (revision === id) el("output").textContent = message;
}
el("form").onsubmit = async (e) => {
  e.preventDefault();
  await local.set({ key: el("input").value.trim() });
  el("input").value = "";
  el("details").open = false;
  refresh();
};
el("#remove").onclick = async () => {
  await local.remove("key");
  el("input").value = "";
  refresh();
};
el("#refresh").onclick = refresh;
refresh();
