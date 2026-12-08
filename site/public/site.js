// ned site: the live hero canvas, the example canvases, the portal mapping
// demo, tabs, copy buttons, the nav and scroll reveals. No dependencies.
// Everything on the page is readable without this file.
(() => {
  "use strict";
  const root = document.documentElement;
  const NS = "http://www.w3.org/2000/svg";
  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const motion = () => !motionQuery.matches;
  if (motion()) root.classList.add("anim");

  const el = id => document.getElementById(id);
  const svgEl = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeInOut = x => x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
  const easeOut = x => 1 - (1 - x) ** 3;

  /* ---------- nav: transparent at the top, solid once scrolled ---------- */
  const nav = document.querySelector(".nav");
  let navQueued = false;
  const setNav = () => { navQueued = false; nav.classList.toggle("solid", window.scrollY > 8); };
  window.addEventListener("scroll", () => { if (!navQueued) { navQueued = true; requestAnimationFrame(setNav); } }, { passive: true });
  setNav();

  /* ---------- hero: a live ned canvas ---------- */
  // Two arrangements of the same three displays: wide for desktops, tall for
  // phones. Each portal joins the same stretch of two edges (s0 to s1), so the
  // fraction along one edge is the fraction along the other, as in ned.
  const LAYOUTS = {
    wide: {
      viewBox: [40, 100, 975, 390], font: 12, labels: "below",
      mons: {
        A: { name: "Display 1", res: "2560 × 1440", x: 90, y: 190, w: 320, h: 180 },
        B: { name: "Display 2", res: "1080 × 1920", x: 520, y: 130, w: 135, h: 240 },
        C: { name: "Display 3", res: "1920 × 1200", x: 760, y: 250, w: 208, h: 130 },
      },
      links: [
        { c: "sky", a: ["A", "right"], b: ["B", "left"], s: [0.15, 0.85], d: "M410 280C465 280 465 250 520 250" },
        { c: "amber", a: ["B", "right"], b: ["C", "top"], s: [0.2, 0.8], d: "M655 250C760 250 864 170 864 250" },
        { c: "mint", a: ["C", "right"], b: ["A", "left"], s: [0.2, 0.8], d: "M968 315H982Q994 315 994 327V448Q994 460 982 460H72Q60 460 60 448V292Q60 280 72 280H90" },
      ],
    },
    tall: {
      viewBox: [0, 0, 410, 420], font: 13, labels: "stack",
      mons: {
        A: { name: "Display 1", res: "2560 × 1440", x: 40, y: 40, w: 200, h: 112.5 },
        B: { name: "Display 2", res: "1080 × 1920", x: 290, y: 30, w: 90, h: 160 },
        C: { name: "Display 3", res: "1920 × 1200", x: 100, y: 250, w: 190, h: 118.75 },
      },
      links: [
        { c: "sky", a: ["A", "right"], b: ["B", "left"], s: [0.15, 0.85], d: "M240 96.25C265 96.25 265 110 290 110" },
        { c: "amber", a: ["B", "right"], b: ["C", "right"], s: [0.2, 0.8], d: "M380 110H392Q404 110 404 122V297.4Q404 309.4 392 309.4H290" },
        { c: "mint", a: ["C", "left"], b: ["A", "left"], s: [0.2, 0.8], d: "M100 309.4H32Q20 309.4 20 297.4V108.25Q20 96.25 32 96.25H40" },
      ],
    },
  };
  // The demo leaves each display through the "a" end of one portal: A, B, C, A.
  const DEMO_EXIT = { A: 0, B: 1, C: 2 };
  const DEMO_FRACTIONS = [0.38, 0.66, 0.5, 0.27, 0.74, 0.44, 0.6, 0.33];
  const NORMAL = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
  const SIDE_NAME = { left: "left", right: "right", top: "top", bottom: "bottom" };
  // Little windows so each shape reads as a screen, as fractions of the screen.
  const WINDOWS = {
    A: [[0.07, 0.1, 0.5, 0.62], [0.42, 0.24, 0.5, 0.56]],
    B: [[0.1, 0.07, 0.8, 0.36], [0.1, 0.48, 0.8, 0.34]],
    C: [[0.08, 0.12, 0.56, 0.64], [0.5, 0.3, 0.42, 0.48]],
  };

  function sidePoint(r, side, t) {
    if (side === "left") return [r.x, r.y + r.h * t];
    if (side === "right") return [r.x + r.w, r.y + r.h * t];
    if (side === "top") return [r.x + r.w * t, r.y];
    return [r.x + r.w * t, r.y + r.h];
  }
  const sideFraction = (r, side, p) =>
    side === "left" || side === "right" ? (p[1] - r.y) / r.h : (p[0] - r.x) / r.w;
  const inside = (r, p) => p[0] >= r.x && p[0] <= r.x + r.w && p[1] >= r.y && p[1] <= r.y + r.h;

  const scene = el("scene");
  const hero = document.querySelector(".hero");
  const readout = el("readout");
  if (scene && hero) {
    const wideQuery = window.matchMedia("(min-width: 901px)");
    const coarse = window.matchMedia("(hover: none)").matches;
    let L, linkEls, dot, fx;
    let cur = { m: "A", p: [0, 0] };
    const effects = [];

    function build() {
      L = LAYOUTS[wideQuery.matches ? "wide" : "tall"];
      scene.replaceChildren();
      scene.setAttribute("viewBox", L.viewBox.join(" "));
      const mons = svgEl("g", {}, scene);
      for (const id in L.mons) {
        const r = L.mons[id];
        const g = svgEl("g", {}, mons);
        svgEl("rect", { class: "s-outer", x: r.x, y: r.y, width: r.w, height: r.h, rx: 6 }, g);
        svgEl("rect", { class: "s-mon", x: r.x, y: r.y, width: r.w, height: r.h, rx: 6 }, g);
        for (const [fx0, fy0, fw, fh] of WINDOWS[id]) {
          svgEl("rect", { class: "s-win", x: r.x + r.w * fx0, y: r.y + r.h * fy0, width: r.w * fw, height: r.h * fh, rx: 3 }, g);
        }
        for (const side of ["top", "right", "bottom", "left"]) {
          const [x1, y1] = sidePoint(r, side, 0), [x2, y2] = sidePoint(r, side, 1);
          svgEl("line", { class: "s-edge", x1, y1, x2, y2 }, g);
        }
        const t = svgEl("text", { class: "s-name", x: r.x + 2, y: r.y + r.h + L.font * 1.9, "font-size": L.font }, g);
        t.textContent = r.name;
        const stack = L.labels === "stack";
        const res = svgEl("tspan", stack
          ? { class: "s-res", x: r.x + 2, dy: L.font * 1.35, "font-size": L.font * 0.9 }
          : { class: "s-res", dx: L.font * 0.6, "font-size": L.font * 0.9 }, t);
        res.textContent = stack ? r.res : r.res + " · 100%";
      }
      const portals = svgEl("g", {}, scene);
      linkEls = L.links.map(lk => {
        const g = svgEl("g", { class: "portal" }, portals);
        svgEl("path", { class: "p-halo " + lk.c, d: lk.d }, g);
        svgEl("path", { class: "p-line " + lk.c, d: lk.d }, g);
        for (const end of [lk.a, lk.b]) {
          const r = L.mons[end[0]];
          const [x1, y1] = sidePoint(r, end[1], lk.s[0]), [x2, y2] = sidePoint(r, end[1], lk.s[1]);
          svgEl("line", { class: "p-span " + lk.c, x1, y1, x2, y2 }, g);
        }
        const pulse = svgEl("path", { class: "p-pulse", d: lk.d, pathLength: 100, "stroke-dasharray": "9 300" }, g);
        return { g, pulse };
      });
      fx = svgEl("g", {}, scene);
      dot = svgEl("circle", { class: "cur", id: "scur", r: wideQuery.matches ? 5.5 : 6.5 }, scene);
      const a = L.mons.A;
      cur = { m: "A", p: [a.x + a.w * 0.42, a.y + a.h * 0.55] };
      effects.length = 0;
      place();
    }
    function place() {
      dot.setAttribute("cx", cur.p[0].toFixed(2));
      dot.setAttribute("cy", cur.p[1].toFixed(2));
    }
    function say(from, to, pct) {
      if (!readout) return;
      const b = s => { const n = document.createElement("b"); n.textContent = s; return n; };
      readout.replaceChildren(
        `${L.mons[from[0]].name}, ${SIDE_NAME[from[1]]} edge `, b(pct + "%"),
        `  →  ${L.mons[to[0]].name}, ${SIDE_NAME[to[1]]} edge `, b(pct + "%"));
    }

    // Move the cursor by d, the way ned does: inside a display it just moves;
    // across a portal it jumps to the same fraction of the linked edge, 3 units
    // in, and the rest of the move is swallowed; any other edge is a wall.
    function move(d) {
      const r = L.mons[cur.m];
      const q = [cur.p[0] + d[0], cur.p[1] + d[1]];
      if (inside(r, q)) { cur.p = q; return null; }
      let t = Infinity, side = null;
      const cand = (tt, s) => { if (tt >= 0 && tt < t) { t = tt; side = s; } };
      if (q[0] > r.x + r.w && d[0] > 0) cand((r.x + r.w - cur.p[0]) / d[0], "right");
      if (q[0] < r.x && d[0] < 0) cand((r.x - cur.p[0]) / d[0], "left");
      if (q[1] > r.y + r.h && d[1] > 0) cand((r.y + r.h - cur.p[1]) / d[1], "bottom");
      if (q[1] < r.y && d[1] < 0) cand((r.y - cur.p[1]) / d[1], "top");
      if (side) {
        const hit = [cur.p[0] + d[0] * t, cur.p[1] + d[1] * t];
        const f = clamp(sideFraction(r, side, hit), 0, 1);
        for (let i = 0; i < L.links.length; i++) {
          const lk = L.links[i];
          for (const [from, to, dir] of [[lk.a, lk.b, 1], [lk.b, lk.a, -1]]) {
            if (from[0] !== cur.m || from[1] !== side || f < lk.s[0] || f > lk.s[1]) continue;
            const tr = L.mons[to[0]];
            const [x, y] = sidePoint(tr, to[1], f);
            const n = NORMAL[to[1]];
            const exit = sidePoint(r, side, f);
            cur = { m: to[0], p: [x - n[0] * 3, y - n[1] * 3] };
            teleported(i, dir, exit, [x, y], from, to, f);
            return i;
          }
        }
      }
      cur.p = [clamp(q[0], r.x, r.x + r.w), clamp(q[1], r.y, r.y + r.h)];
      return null;
    }

    function teleported(i, dir, exit, entry, from, to, f) {
      const pct = Math.round(f * 100);
      say(from, to, pct);
      const lk = L.links[i];
      const colour = getComputedStyle(root).getPropertyValue("--" + lk.c).trim();
      const tag = (p, side, out) => {
        const n = NORMAL[side].map(v => v * out);
        // Beside a side edge the tag sits just above the point, clear of the
        // ring and of the cursor carrying on; by a top or bottom edge it
        // sits off the edge.
        const vertical = n[0] !== 0;
        const off = L.font * (vertical ? 0.55 : 1.2);
        const t = svgEl("text", {
          class: "ftag " + lk.c, x: p[0] + n[0] * off,
          y: vertical ? p[1] - L.font * 0.75 : p[1] + n[1] * off + L.font * 0.36, "font-size": L.font, opacity: 0,
          "text-anchor": n[0] > 0 ? "start" : n[0] < 0 ? "end" : "middle",
        }, fx);
        t.textContent = pct + "%";
        return t;
      };
      const tags = [tag(exit, from[1], 1), tag(entry, to[1], -1)];
      if (!motion()) {
        tags.forEach(t => t.setAttribute("opacity", 1));
        setTimeout(() => tags.forEach(t => t.remove()), 1600);
        return;
      }
      const ring = (p, delay) => {
        const c = svgEl("circle", { class: "ring", cx: p[0], cy: p[1], r: 4, stroke: colour }, fx);
        effects.push({ start: performance.now() + delay, dur: 560, done: () => c.remove(), step: k => {
          const e = easeOut(k);
          c.setAttribute("r", (4 + e * L.font * 1.7).toFixed(2));
          c.setAttribute("opacity", (0.95 * (1 - k)).toFixed(3));
        } });
      };
      ring(exit, 0); ring(entry, 110);
      const ghost = svgEl("circle", { class: "cur ghost", cx: exit[0], cy: exit[1], r: dot.getAttribute("r") }, fx);
      effects.push({ start: performance.now(), dur: 260, done: () => ghost.remove(), step: k => ghost.setAttribute("opacity", (1 - k).toFixed(3)) });
      const { g, pulse } = linkEls[i];
      g.classList.add("hot");
      effects.push({ start: performance.now(), dur: 380, done: () => { pulse.style.opacity = 0; g.classList.remove("hot"); }, step: k => {
        const e = easeInOut(k);
        pulse.style.opacity = 1;
        pulse.style.strokeDashoffset = dir > 0 ? 9 - e * 109 : -100 + e * 109;
      } });
      tags.forEach(t => effects.push({ start: performance.now(), dur: 1500, done: () => t.remove(), step: k => {
        t.setAttribute("opacity", k < 0.08 ? k / 0.08 : k > 0.72 ? (1 - k) / 0.28 : 1);
      } }));
    }

    // Demo: when nobody is moving the mouse, the cursor tours the portals.
    let demo = { on: false, leg: 0, legStart: 0, pauseUntil: 0 };
    let lastInput = -Infinity, visible = true, raf = 0, lastT = 0;
    const IDLE = 2600;

    function demoTarget() {
      const lk = L.links[DEMO_EXIT[cur.m]];
      const end = lk.a[0] === cur.m ? lk.a : lk.b;
      const f = lerp(lk.s[0], lk.s[1], DEMO_FRACTIONS[demo.leg % DEMO_FRACTIONS.length]);
      const [x, y] = sidePoint(L.mons[cur.m], end[1], f);
      const n = NORMAL[end[1]];
      return [x + n[0] * 14, y + n[1] * 14];
    }
    function tick(now) {
      raf = 0;
      const dt = Math.min(48, now - (lastT || now));
      lastT = now;
      if (motion() && visible && now - lastInput > IDLE) {
        if (!demo.on) { demo.on = true; demo.legStart = now; demo.pauseUntil = now + 500; }
        if (now >= demo.pauseUntil) {
          const tgt = demoTarget();
          const dx = tgt[0] - cur.p[0], dy = tgt[1] - cur.p[1];
          const len = Math.hypot(dx, dy) || 1;
          const speed = L.viewBox[2] * 0.3 * easeInOut(clamp((now - demo.legStart) / 450, 0, 1));
          const step = Math.min(len, speed * dt / 1000);
          if (move([dx / len * step, dy / len * step]) !== null) {
            demo.leg++; demo.legStart = now + 650; demo.pauseUntil = now + 650;
          }
          place();
        } else demo.legStart = now;
      } else demo.on = false;
      for (let i = effects.length - 1; i >= 0; i--) {
        const fxi = effects[i];
        const k = (now - fxi.start) / fxi.dur;
        if (k < 0) continue;
        if (k >= 1) { fxi.step(1); fxi.done(); effects.splice(i, 1); } else fxi.step(k);
      }
      if (visible && (motion() || effects.length)) raf = requestAnimationFrame(tick);
    }
    const kick = () => { if (!raf) { lastT = 0; raf = requestAnimationFrame(tick); } };

    // Input: the cursor moves by the mouse's movement, like a real one, so it
    // can go through a portal while your own pointer carries on. When you
    // start moving after a pause it snaps to your pointer if that is on a
    // display.
    let last = null;
    function toScene(e) {
      const m = scene.getScreenCTM();
      if (!m) return null;
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      return [p.x, p.y];
    }
    function onMove(e) {
      if (e.pointerType !== "mouse" && !e.buttons && e.type !== "pointerdown") return;
      const now = performance.now();
      const fresh = !last || now - lastInput > IDLE;
      lastInput = now;
      if (demo.on) demo.on = false;
      if (fresh) {
        last = [e.clientX, e.clientY];
        const p = toScene(e);
        if (p) for (const id in L.mons) if (inside(L.mons[id], p)) { cur = { m: id, p }; break; }
        place(); kick();
        return;
      }
      const m = scene.getScreenCTM();
      const s = m ? m.a : 1;
      const d = [(e.clientX - last[0]) / s, (e.clientY - last[1]) / s];
      last = [e.clientX, e.clientY];
      // Split long moves so a fast flick cannot skip over a whole display.
      const n = Math.max(1, Math.ceil(Math.hypot(d[0], d[1]) / 20));
      for (let i = 0; i < n; i++) if (move([d[0] / n, d[1] / n]) !== null) break;
      place(); kick();
    }
    hero.addEventListener("pointermove", onMove);
    hero.addEventListener("pointerleave", () => { last = null; });
    scene.addEventListener("pointerdown", e => { last = null; onMove(e); });
    if (coarse && readout) readout.textContent = "Drag across the screens";

    build();
    wideQuery.addEventListener?.("change", () => { build(); kick(); });
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) kick(); }).observe(scene);
    }
    lastInput = performance.now() - IDLE + 900;
    kick();
    motionQuery.addEventListener?.("change", kick);
  }

  /* ---------- example canvases: a cursor goes through each portal ---------- */
  const minis = [...document.querySelectorAll("svg.mini")].map(svg => {
    const parse = s => { const v = s.split(",").map(Number); return { p0: [v[0], v[1]], p1: [v[2], v[3]], n: [v[4], v[5]] }; };
    const a = parse(svg.dataset.a), b = parse(svg.dataset.b);
    const colour = svg.dataset.c;
    const line = svg.querySelector(".sl");
    const pulse = svgEl("path", { class: "p-pulse", d: line.getAttribute("d"), pathLength: 100, "stroke-dasharray": "9 300" }, svg);
    const ringA = svgEl("circle", { class: "ring " + colour, r: 3, opacity: 0 }, svg);
    const ringB = svgEl("circle", { class: "ring " + colour, r: 3, opacity: 0 }, svg);
    const dot = svgEl("circle", { class: "cur", r: 4, opacity: 0 }, svg);
    return { svg, a, b, pulse, ringA, ringB, dot, on: false, t0: 0, lap: 0, raf: 0 };
  });
  const MINI_F = [0.3, 0.7, 0.5];
  const at = (e, g, out) => [lerp(e.p0[0], e.p1[0], g) + e.n[0] * out, lerp(e.p0[1], e.p1[1], g) + e.n[1] * out];
  function miniFrame(m, now) {
    m.raf = 0;
    if (!m.on) return;
    const T = now - m.t0, LAP = 2900;
    if (T < 0) { m.raf = requestAnimationFrame(t => miniFrame(m, t)); return; }
    const lap = Math.floor(T / LAP), k = T % LAP;
    const g = MINI_F[lap % MINI_F.length];
    const set = (n, attrs) => { for (const key in attrs) n.setAttribute(key, attrs[key]); };
    let p, op = 1;
    if (k < 1000) {                              // glide to the edge
      const e = easeInOut(k / 1000);
      p = at(m.a, g, lerp(-36, 0, e));
      op = clamp(k / 200, 0, 1);
    } else if (k < 1900) {                       // arrive and carry on inward
      p = at(m.b, g, lerp(-2, -28, easeOut((k - 1000) / 900)));
    } else {
      p = at(m.b, g, -28);
      op = clamp(1 - (k - 1900) / 300, 0, 1);
    }
    set(m.dot, { cx: p[0].toFixed(2), cy: p[1].toFixed(2), opacity: op.toFixed(3) });
    const ring = (n, e, k0) => {
      const r = (k - k0) / 520;
      if (r < 0 || r > 1) { n.setAttribute("opacity", 0); return; }
      const c = at(e, g, 0);
      set(n, { cx: c[0], cy: c[1], r: (3 + easeOut(r) * 11).toFixed(2), opacity: (0.9 * (1 - r)).toFixed(3) });
    };
    ring(m.ringA, m.a, 1000); ring(m.ringB, m.b, 1080);
    const pk = (k - 1000) / 340;
    if (pk >= 0 && pk <= 1) {
      m.pulse.style.opacity = 1;
      m.pulse.style.strokeDashoffset = 9 - easeInOut(pk) * 109;
    } else m.pulse.style.opacity = 0;
    m.raf = requestAnimationFrame(t => miniFrame(m, t));
  }
  if (minis.length && "IntersectionObserver" in window) {
    const io = new IntersectionObserver(entries => entries.forEach(en => {
      const m = minis.find(x => x.svg === en.target);
      if (!m) return;
      m.on = en.isIntersecting && motion();
      if (m.on && !m.raf) {
        m.t0 = performance.now() + 600 + minis.indexOf(m) * 380;
        m.raf = requestAnimationFrame(t => miniFrame(m, t));
      }
      if (!m.on) m.dot.setAttribute("opacity", 0);
    }), { threshold: 0.4 });
    minis.forEach(m => io.observe(m.svg));
  }

  /* ---------- copy to clipboard ---------- */
  const announce = el("announce");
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
  const bar = document.querySelector(".seg .bar");
  const caps = [...document.querySelectorAll(".cap[data-for]")];
  function placeBar(tab, animate) {
    if (!bar || !tab) return;
    if (!animate) bar.style.transition = "none";
    bar.style.width = tab.offsetWidth + "px";
    bar.style.transform = `translateX(${tab.offsetLeft}px)`;
    if (!animate) { void bar.offsetWidth; bar.style.transition = ""; }
  }
  function select(tab, focus) {
    tabs.forEach(t => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = el(t.getAttribute("aria-controls"));
      panel.hidden = !on;
      panel.classList.remove("show");
      if (on) { void panel.offsetWidth; panel.classList.add("show"); }
    });
    caps.forEach(c => { c.hidden = c.dataset.for !== tab.getAttribute("aria-controls"); });
    placeBar(tab, true);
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
  const placeCurrent = () => placeBar(tabs.find(t => t.getAttribute("aria-selected") === "true"), false);
  window.addEventListener("resize", placeCurrent);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(placeCurrent);
  placeCurrent();

  /* ---------- portal lines draw in ---------- */
  if (motion()) {
    document.querySelectorAll(".map .edge, .map .halo, .exg .se, .exg .sl, .exg .sh").forEach(p => {
      p.style.setProperty("--len", Math.ceil(p.getTotalLength()) + 1);
      p.classList.add("draw");
    });
  }

  /* ---------- portal mapping ---------- */
  // The same rule ned uses: the fraction along the edge you leave is the
  // fraction along the edge you arrive on.
  const svg = el("mapsvg");
  if (svg) {
    const A = { x: 280, y0: 106, y1: 232, name: "Display 1", side: "right" };
    const B = { x: 372, y0: 30, y1: 276, name: "Display 2", side: "left" };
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
      t = clamp((p.y - from.y0) / (from.y1 - from.y0), 0, 1);
      touched = true;
      draw();
    }
    svg.addEventListener("pointermove", e => { if (e.pointerType === "mouse" || e.buttons) fromPointer(e); });
    svg.addEventListener("pointerdown", e => { svg.setPointerCapture(e.pointerId); fromPointer(e); });
    svg.addEventListener("keydown", e => {
      const step = { ArrowDown: 0.01, ArrowRight: 0.01, ArrowUp: -0.01, ArrowLeft: -0.01, PageDown: 0.1, PageUp: -0.1 }[e.key];
      if (step !== undefined) t = clamp(Math.round((t + step) * 100) / 100, 0, 1);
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
      const frame = now => {
        if (touched) return;
        const k = (now - start) / dur;
        if (k < 0) return requestAnimationFrame(frame);
        const seg = Math.min(keys.length - 2, Math.floor(k));
        const f = Math.min(1, k - seg);
        t = keys[seg] + (keys[seg + 1] - keys[seg]) * easeInOut(f);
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
