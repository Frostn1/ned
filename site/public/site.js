// ned site: tabs, copy buttons, the portal mapping demo and scroll reveals.
// No dependencies. Everything on the page is readable without this file.
(() => {
  "use strict";
  const root = document.documentElement;
  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const motion = () => !motionQuery.matches;
  if (motion()) root.classList.add("anim");

  /* ---------- copy to clipboard ---------- */
  const announce = document.getElementById("announce");
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* fall through */ }
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  }
  document.querySelectorAll("button.copy").forEach(btn => {
    let timer;
    btn.addEventListener("click", async () => {
      const text = btn.dataset.copy;
      const ok = await copyText(text);
      const done = btn.querySelector(".done");
      if (done) done.textContent = ok ? "Copied" : "Press Ctrl+C";
      btn.classList.add("copied");
      announce.textContent = ok ? `Copied ${text}` : `Could not copy ${text}`;
      clearTimeout(timer);
      timer = setTimeout(() => btn.classList.remove("copied"), 1600);
    });
  });

  /* ---------- tabs ---------- */
  const tabs = [...document.querySelectorAll('.seg [role="tab"]')];
  const pill = document.querySelector(".seg .pill");
  const caps = [...document.querySelectorAll(".cap[data-for]")];
  function placePill(tab, animate) {
    if (!pill || !tab) return;
    if (!animate) pill.style.transition = "none";
    pill.style.width = tab.offsetWidth + "px";
    pill.style.transform = `translateX(${tab.offsetLeft}px)`;
    if (!animate) { void pill.offsetWidth; pill.style.transition = ""; }
  }
  function select(tab, focus) {
    tabs.forEach(t => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls"));
      panel.hidden = !on;
      panel.classList.remove("show");
      if (on) { void panel.offsetWidth; panel.classList.add("show"); }
    });
    caps.forEach(c => { c.hidden = c.dataset.for !== tab.getAttribute("aria-controls"); });
    placePill(tab, true);
    if (focus) tab.focus();
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(tab, false));
    tab.addEventListener("keydown", e => {
      let j = null;
      if (e.key === "ArrowRight") j = (i + 1) % tabs.length;
      else if (e.key === "ArrowLeft") j = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") j = 0;
      else if (e.key === "End") j = tabs.length - 1;
      if (j !== null) { e.preventDefault(); select(tabs[j], true); }
    });
  });
  const placeCurrent = () => placePill(tabs.find(t => t.getAttribute("aria-selected") === "true"), false);
  window.addEventListener("resize", placeCurrent);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(placeCurrent);
  placeCurrent();

  /* ---------- portal lines draw in ---------- */
  if (motion()) {
    document.querySelectorAll(".edge, .se, .sl").forEach(p => {
      p.style.setProperty("--len", Math.ceil(p.getTotalLength()) + 1);
      p.classList.add("draw");
    });
  }

  /* ---------- portal mapping ---------- */
  // The same rule ned uses: the fraction along the edge you leave is the
  // fraction along the edge you arrive on.
  const svg = document.getElementById("mapsvg");
  if (svg) {
    const A = { x: 280, y0: 106, y1: 232, name: "Display 1", side: "right" };
    const B = { x: 372, y0: 30, y1: 276, name: "Display 2", side: "left" };
    const el = id => document.getElementById(id);
    const dotA = el("mdotA"), dotB = el("mdotB"), pctA = el("mpctA"), pctB = el("mpctB"), jump = el("mjump"), read = el("mread");
    let t = 0.25, from = A, touched = false;
    const yAt = (e, f) => e.y0 + (e.y1 - e.y0) * f;
    function draw() {
      const pct = Math.round(t * 100);
      const ya = yAt(A, t), yb = yAt(B, t);
      dotA.setAttribute("cy", ya); dotB.setAttribute("cy", yb);
      jump.setAttribute("y1", ya); jump.setAttribute("y2", yb);
      pctA.setAttribute("y", ya + 4.5); pctB.setAttribute("y", yb + 4.5);
      pctA.textContent = pctB.textContent = pct + "%";
      const to = from === A ? B : A;
      read.textContent = `Leaves ${from.name} ${pct}% down its ${from.side} edge, arrives ${pct}% down ${to.name}'s ${to.side} edge.`;
      svg.setAttribute("aria-valuenow", pct);
      svg.setAttribute("aria-valuetext", `${pct}% along both edges`);
    }
    function fromPointer(e) {
      const m = svg.getScreenCTM();
      if (!m) return;
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      from = p.x < (A.x + B.x) / 2 ? A : B;
      t = Math.min(1, Math.max(0, (p.y - from.y0) / (from.y1 - from.y0)));
      touched = true;
      draw();
    }
    svg.addEventListener("pointermove", e => { if (e.pointerType === "mouse" || e.buttons) fromPointer(e); });
    svg.addEventListener("pointerdown", e => { svg.setPointerCapture(e.pointerId); fromPointer(e); });
    svg.addEventListener("keydown", e => {
      const step = { ArrowDown: 0.01, ArrowRight: 0.01, ArrowUp: -0.01, ArrowLeft: -0.01, PageDown: 0.1, PageUp: -0.1 }[e.key];
      if (step !== undefined) t = Math.min(1, Math.max(0, Math.round((t + step) * 100) / 100));
      else if (e.key === "Home") t = 0;
      else if (e.key === "End") t = 1;
      else return;
      e.preventDefault(); touched = true; draw();
    });
    draw();

    // One slow sweep when the section first comes into view, so the
    // mapping is visible before anyone hovers. Stops as soon as they do.
    svg.sweep = () => {
      if (!motion()) return;
      const keys = [0.25, 0.72, 0.4];
      const dur = 1400, start = performance.now() + 900;
      const ease = x => x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
      const frame = now => {
        if (touched) return;
        const k = (now - start) / dur;
        if (k < 0) return requestAnimationFrame(frame);
        const seg = Math.min(keys.length - 2, Math.floor(k));
        const f = Math.min(1, k - seg);
        t = keys[seg] + (keys[seg + 1] - keys[seg]) * ease(f);
        draw();
        if (k < keys.length - 1) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    };
  }

  /* ---------- reveal on scroll ---------- */
  const reveals = document.querySelectorAll(".rv");
  const shown = node => {
    node.classList.add("in");
    if (svg && node.contains(svg)) svg.sweep?.();
  };
  if (motion() && "IntersectionObserver" in window) {
    const io = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        shown(entry.target);
        io.unobserve(entry.target);
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -40px 0px" });
    reveals.forEach(r => io.observe(r));
  } else {
    reveals.forEach(r => r.classList.add("in"));
  }
  motionQuery.addEventListener?.("change", () => {
    if (!motion()) { root.classList.remove("anim"); reveals.forEach(r => r.classList.add("in")); }
  });
})();
