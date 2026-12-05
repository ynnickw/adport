// Keep the canonical directory embeds in the HTML. The second list is only
// a presentation repeat so the native scroll position can wrap seamlessly.
document.querySelectorAll(".featured-on").forEach((section) => {
  const viewport = section.querySelector(".featured-on-marquee");
  const original = viewport.querySelector(".featured-on-list");
  const label = section.querySelector(".featured-on-label");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let repeat = null;
  let cycle = 0;
  let position = 0;
  let previous = 0;
  let frame = 0;
  let visible = false;
  let hovered = false;
  let pressed = false;
  let interacting = false;
  let paused = false;
  let resumeTimer = 0;

  const canScroll = () => repeat && cycle > viewport.clientWidth && visible &&
    !reduced.matches && !paused && !hovered && !pressed && !interacting &&
    !viewport.matches(":focus-within") && !document.hidden;

  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    previous = 0;
  };

  const tick = (now) => {
    frame = 0;
    if (!canScroll()) {
      previous = 0;
      return;
    }
    // Retain subpixel progress even in browsers that round scrollLeft.
    if (Math.abs(viewport.scrollLeft - position) > 1) position = Math.max(0, viewport.scrollLeft);
    if (previous) position += Math.min(now - previous, 50) * 0.044;
    previous = now;
    if (position >= cycle) position %= cycle;
    viewport.scrollLeft = position;
    frame = requestAnimationFrame(tick);
  };

  const update = () => {
    if (!canScroll()) {
      stop();
    } else if (!frame) {
      position = Math.max(0, viewport.scrollLeft);
      frame = requestAnimationFrame(tick);
    }
  };

  const measure = () => {
    cycle = original.getBoundingClientRect().width;
    update();
  };

  const updateMotion = () => {
    if (reduced.matches) {
      stop();
      if (repeat) {
        viewport.scrollLeft = cycle ? viewport.scrollLeft % cycle : 0;
        repeat.remove();
        repeat = null;
      }
    } else if (!repeat) {
      repeat = original.cloneNode(true);
      repeat.setAttribute("aria-hidden", "true");
      repeat.querySelectorAll("a").forEach(link => { link.tabIndex = -1; });
      viewport.append(repeat);
    }
    viewport.classList.toggle("is-marquee", Boolean(repeat));
    label.disabled = reduced.matches;
    label.title = reduced.matches ? "" : paused ? "Resume automatic scrolling" : "Pause automatic scrolling";
    label.setAttribute("aria-pressed", String(paused));
    measure();
  };

  // The plain section label doubles as the optional pause toggle, avoiding
  // visible carousel controls while allowing motion to be stopped at will.
  label.addEventListener("click", () => {
    paused = !paused;
    updateMotion();
  });

  const hold = () => {
    interacting = true;
    window.clearTimeout(resumeTimer);
    update();
    resumeTimer = window.setTimeout(() => {
      interacting = false;
      update();
    }, 1500);
  };
  viewport.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "touch") { hovered = true; update(); }
  });
  viewport.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") { hovered = false; update(); }
  });
  viewport.addEventListener("pointerdown", () => { pressed = true; hold(); });
  const release = () => {
    if (!pressed) return;
    pressed = false;
    hold();
  };
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);
  viewport.addEventListener("wheel", (event) => {
    if (event.deltaX || event.shiftKey) hold();
  }, { passive: true });
  viewport.addEventListener("scroll", () => {
    if (interacting) hold();
  }, { passive: true });
  viewport.addEventListener("focusin", update);
  viewport.addEventListener("focusout", () => queueMicrotask(update));
  document.addEventListener("visibilitychange", update);
  reduced.addEventListener("change", updateMotion);
  const resize = new ResizeObserver(measure);
  resize.observe(original);
  resize.observe(viewport);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }, { threshold: 0.25 }).observe(viewport);
  updateMotion();
});
