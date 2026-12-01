// Keep the headline still for reduced motion and while someone is reading it with the pointer.
const heroMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
[...document.querySelectorAll("[data-rotate]")].forEach((rotator, group) => {
  const items = [...rotator.children];
  let active = 0;
  const show = () => items.forEach((item, index) => item.classList.toggle("is-active", index === active));
  show();
  rotator.dataset.ready = "true";
  heroMotion.addEventListener("change", () => { active = 0; show(); });
  window.setInterval(() => {
    if (heroMotion.matches || document.hidden || rotator.closest("h1").matches(":hover, :focus-within")) return;
    active = (active + 1) % items.length;
    show();
  }, group === 0 ? 3200 : 4000);
});

// Each safety rule lights the policy line that sets it.
const policyLines = [...document.querySelectorAll(".policy-file .line[data-key]")];
document.querySelectorAll(".rule-grid [data-policy]").forEach((rule) => {
  const keys = rule.dataset.policy.split(" ");
  const light = (on) => {
    rule.classList.toggle("is-active", on);
    policyLines.forEach((line) => line.classList.toggle("is-lit", on && keys.includes(line.dataset.key)));
  };
  ["pointerenter", "focus"].forEach((name) => rule.addEventListener(name, () => light(true)));
  ["pointerleave", "blur"].forEach((name) => rule.addEventListener(name, () => light(false)));
});
