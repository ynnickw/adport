// Shared header, setup tabs, and copy buttons. Page-specific scripts load alongside.

const header = document.querySelector(".site-header");
if (header) {
  let queued = false;
  const update = () => {
    header.dataset.scrolled = String(window.scrollY > 8);
    queued = false;
  };
  window.addEventListener("scroll", () => {
    if (!queued) { queued = true; requestAnimationFrame(update); }
  }, { passive: true });
  update();
}

// Header previews: hovering (or focusing) a nav link opens one floating panel that
// switches destinations immediately. Clicking the link still navigates.
const navPreview = header?.querySelector(".nav-preview");
if (navPreview) initNavPreview(header, navPreview);

function initNavPreview(bar, preview) {
  const canHover = window.matchMedia("(hover: hover) and (pointer: fine) and (min-width: 52rem)");
  const panes = new Map([...preview.querySelectorAll(".nav-pane")].map((pane) => [pane.dataset.pane, pane]));
  const triggers = [...bar.querySelectorAll("[data-preview]")];
  let current = null;
  let openTimer = 0;
  let closeTimer = 0;

  const show = (trigger, immediate = false) => {
    window.clearTimeout(openTimer);
    window.clearTimeout(closeTimer);
    const name = trigger.dataset.preview;
    const pane = panes.get(name);
    if (!pane) return;
    const opening = !preview.classList.contains("is-open");
    const barBox = bar.getBoundingClientRect();
    const linkBox = trigger.getBoundingClientRect();
    const width = pane.offsetWidth;
    const center = linkBox.left + linkBox.width / 2 - barBox.left;
    const x = Math.min(Math.max(center - width / 2, 16), barBox.width - width - 16);
    // One short entrance; an adjacent hover or keyboard focus never waits for a resize animation.
    preview.classList.toggle("is-instant", immediate || !opening);
    preview.style.setProperty("--x", `${x}px`);
    preview.style.setProperty("--ax", `${center - x}px`);
    preview.style.setProperty("--w", `${width}px`);
    preview.style.setProperty("--h", `${pane.offsetHeight}px`);
    panes.forEach((other, key) => other.classList.toggle("is-active", key === name));
    triggers.forEach((link) => link.classList.toggle("is-previewing", link === trigger));
    preview.classList.add("is-open");
    current = name;
  };

  const hide = () => {
    window.clearTimeout(openTimer);
    window.clearTimeout(closeTimer);
    preview.classList.remove("is-open", "is-instant");
    panes.forEach(pane => pane.classList.remove("is-active"));
    triggers.forEach((link) => link.classList.remove("is-previewing"));
    current = null;
  };
  const scheduleHide = () => {
    window.clearTimeout(openTimer);
    window.clearTimeout(closeTimer);
    closeTimer = window.setTimeout(hide, 160);
  };

  triggers.forEach((trigger) => {
    trigger.addEventListener("pointerenter", (event) => {
      if (!canHover.matches || event.pointerType === "touch") return;
      window.clearTimeout(closeTimer);
      window.clearTimeout(openTimer);
      // Small intent delay on first open; instant once the panel is already showing.
      if (current) show(trigger, true);
      else openTimer = window.setTimeout(() => show(trigger), 180);
    });
    trigger.addEventListener("pointerleave", scheduleHide);
    trigger.addEventListener("focus", () => { if (canHover.matches && trigger.matches(":focus-visible")) show(trigger, true); });
    trigger.addEventListener("blur", scheduleHide);
    trigger.addEventListener("click", hide);
  });
  bar.querySelectorAll(".header-meta a:not([data-preview]), .brand-lockup").forEach((link) => link.addEventListener("pointerenter", scheduleHide));
  preview.addEventListener("pointerenter", () => window.clearTimeout(closeTimer));
  preview.addEventListener("pointerleave", scheduleHide);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") hide(); });
  window.addEventListener("resize", hide);
}

// Agent setup tabs. Without JavaScript every panel stays visible and the tab list stays hidden.
document.querySelectorAll("[data-agent-tabs]").forEach((setup) => {
  const list = setup.querySelector('[role="tablist"]');
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const panels = [...setup.querySelectorAll('[role="tabpanel"]')];
  const select = (tab, focus) => {
    tabs.forEach((other) => {
      const selected = other === tab;
      other.setAttribute("aria-selected", String(selected));
      other.tabIndex = selected ? 0 : -1;
    });
    panels.forEach((panel) => { panel.hidden = panel.id !== tab.getAttribute("aria-controls"); });
    if (focus) tab.focus();
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => select(tab, false));
    tab.addEventListener("keydown", (event) => {
      const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      select(tabs[(target + tabs.length) % tabs.length], true);
    });
  });
  list.hidden = false;
  select(tabs.find((tab) => tab.getAttribute("aria-selected") === "true") ?? tabs[0], false);
});

document.querySelectorAll("[data-copy-command]").forEach((button) => {
  const label = button.querySelector(".copy-label");
  const original = label.innerHTML;
  let reset = 0;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copyCommand);
      label.textContent = "Copied";
    } catch {
      label.textContent = "Select text";
    }
    window.clearTimeout(reset);
    reset = window.setTimeout(() => { label.innerHTML = original; }, 2000);
  });
});
