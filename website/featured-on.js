// Keep every original embed in the static HTML, including offscreen badges.
document.querySelectorAll(".featured-on").forEach((section) => {
  const viewport = section.querySelector(".featured-on-marquee");
  const items = [...section.querySelectorAll(".featured-on-list > li")];
  const controls = section.querySelector(".featured-on-controls");
  const rotation = section.querySelector(".featured-on-rotation");
  const pause = section.querySelector("[data-featured-pause]");
  const expand = section.querySelector("[data-featured-expand]");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let paused = reduced.matches;
  let expanded = false;
  let hovered = false;
  let visible = false;
  let timer = 0;
  let savedScroll = 0;

  // Advance to the first badge that wasn't fully visible. No clones, hidden
  // slides, or DOM reparenting; a native scroll position is the only state.
  const advance = (direction) => {
    const left = Math.max(0, viewport.scrollLeft);
    const end = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    if (end < 1 || expanded) return;
    const wrap = direction > 0 ? left >= end - 1 : left <= 1;
    const bounds = viewport.getBoundingClientRect();
    let target;
    if (wrap) {
      target = direction > 0 ? 0 : end;
    } else if (direction > 0) {
      const next = items.find(item => item.getBoundingClientRect().right > bounds.right - 4);
      const offset = next ? next.getBoundingClientRect().left - bounds.left - 4 : viewport.clientWidth;
      target = left + (offset > 1 ? offset : viewport.clientWidth);
    } else {
      target = left - viewport.clientWidth + 4;
    }
    viewport.scrollTo({
      left: Math.max(0, Math.min(end, target)),
      behavior: reduced.matches || wrap ? "auto" : "smooth",
    });
  };

  const schedule = () => {
    window.clearTimeout(timer);
    if (paused || expanded || hovered || !visible || reduced.matches || document.hidden) return;
    timer = window.setTimeout(() => {
      advance(1);
      schedule();
    }, 6000);
  };
  const stopMotion = () => {
    if (!expanded) viewport.scrollTo({ left: viewport.scrollLeft, behavior: "auto" });
  };
  const setPaused = (value) => {
    paused = value;
    pause.textContent = paused ? "Play" : "Pause";
    if (paused) stopMotion();
    schedule();
  };

  section.querySelector("[data-featured-prev]").addEventListener("click", () => {
    setPaused(true);
    advance(-1);
  });
  section.querySelector("[data-featured-next]").addEventListener("click", () => {
    setPaused(true);
    advance(1);
  });
  pause.addEventListener("click", () => setPaused(!paused));
  expand.addEventListener("click", () => {
    if (!expanded) savedScroll = viewport.scrollLeft;
    expanded = !expanded;
    section.classList.toggle("is-expanded", expanded);
    expand.setAttribute("aria-expanded", String(expanded));
    expand.textContent = expanded ? "Show less" : "View all";
    rotation.hidden = expanded;
    if (!expanded) viewport.scrollLeft = savedScroll;
    setPaused(true);
  });

  // Don't move a link under a mouse, finger, or keyboard focus. Manual
  // navigation stays paused until the visitor explicitly resumes rotation.
  viewport.addEventListener("mouseenter", () => { hovered = true; stopMotion(); schedule(); });
  viewport.addEventListener("mouseleave", () => { hovered = false; schedule(); });
  viewport.addEventListener("pointerdown", () => setPaused(true));
  viewport.addEventListener("wheel", (event) => {
    if (event.deltaX || event.shiftKey) setPaused(true);
  }, { passive: true });
  viewport.addEventListener("focusin", () => setPaused(true));
  document.addEventListener("visibilitychange", schedule);

  const updateMotion = () => {
    pause.hidden = reduced.matches;
    if (reduced.matches) setPaused(true);
    else schedule();
  };
  reduced.addEventListener("change", updateMotion);
  updateMotion();
  controls.hidden = false;

  // Avoid animating in the background or before the footer is reached.
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    schedule();
  }, { threshold: 0.25 });
  observer.observe(viewport);
});
