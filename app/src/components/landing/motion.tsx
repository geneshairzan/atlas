"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Page-wide effects for the landing page:
 * - [data-reveal] elements get .is-in when they enter the viewport (staggered with --d)
 * - header gets .is-scrolled after 40px
 * - .lp-spot cards track the pointer (--mx/--my) for the spotlight
 */
export function LandingEffects() {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("lp-js");
    const els = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]"));
    let io: IntersectionObserver | null = null;
    if (reduced()) els.forEach((e) => e.classList.add("is-in"));
    else {
      io = new IntersectionObserver(
        (entries) => entries.forEach((en) => {
          if (en.isIntersecting) {
            en.target.classList.add("is-in");
            io?.unobserve(en.target);
          }
        }),
        { rootMargin: "0px 0px -10% 0px", threshold: 0.12 },
      );
      els.forEach((e) => io!.observe(e));
    }

    const header = document.querySelector<HTMLElement>(".lp-header");
    const onScroll = () => header?.classList.toggle("is-scrolled", window.scrollY > 40);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });

    const onMove = (e: PointerEvent) => {
      const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(".lp-spot");
      if (!card) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - r.left}px`);
      card.style.setProperty("--my", `${e.clientY - r.top}px`);
    };
    document.addEventListener("pointermove", onMove, { passive: true });

    return () => {
      io?.disconnect();
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("pointermove", onMove);
      root.classList.remove("lp-js");
    };
  }, []);
  return null;
}

/** Words light up one by one as the block scrolls through the viewport. */
export function ScrollWords({ lines }: { lines: { text: string; accent?: boolean }[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const words = lines.map((l) => l.text.split(" "));
  const total = words.reduce((n, w) => n + w.length, 0);
  const [lit, setLit] = useState(0);

  useEffect(() => {
    if (reduced()) {
      setLit(total);
      return;
    }
    let raf = 0;
    const update = () => {
      raf = 0;
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      // 0 when the block's top hits 85% of the viewport, 1 when its bottom reaches 40%.
      const start = vh * 0.85;
      const end = vh * 0.4;
      const p = (start - r.top) / (start - end + r.height);
      setLit(Math.round(Math.min(1, Math.max(0, p)) * total));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [total]);

  let i = 0;
  return (
    <div ref={ref} className="lp-words" aria-label={lines.map((l) => l.text).join(" ")}>
      {lines.map((l, li) => (
        <p key={li} className={l.accent ? "lp-words__line lp-words__line--accent" : "lp-words__line"} aria-hidden="true">
          {words[li].map((w, wi) => {
            const on = i++ < lit;
            return (
              <span key={wi} className={on ? "lp-word is-lit" : "lp-word"}>
                {w}{" "}
              </span>
            );
          })}
        </p>
      ))}
    </div>
  );
}

export type Step = { kicker: string; title: string; text: string; chips: string[] };

/** Left column scrolls through steps; right column is a sticky stage that crossfades to the active step's mock-up. */
export function StickySteps({ steps, panes }: { steps: Step[]; panes: ReactNode[] }) {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLLIElement | null)[]>([]);

  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((en) => {
          if (en.isIntersecting) setActive(Number((en.target as HTMLElement).dataset.idx));
        });
      },
      { rootMargin: "-45% 0px -45% 0px", threshold: 0 },
    );
    refs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div className="lp-sticky">
      <ol className="lp-sticky__steps">
        {steps.map((s, i) => (
          <li
            key={s.title}
            ref={(el) => {
              refs.current[i] = el;
            }}
            data-idx={i}
            className={i === active ? "lp-sstep is-active" : "lp-sstep"}
          >
            <span className="lp-sstep__kicker">{s.kicker}</span>
            <h3>{s.title}</h3>
            <p>{s.text}</p>
            <div className="lp-chips">
              {s.chips.map((c) => <span key={c} className="lp-chip">{c}</span>)}
            </div>
            <div className="lp-sstep__pane">{panes[i]}</div>
          </li>
        ))}
      </ol>
      <div className="lp-sticky__stage" aria-hidden="true">
        <div className="lp-stage">
          {panes.map((p, i) => (
            <div key={i} className={i === active ? "lp-stage__pane is-active" : "lp-stage__pane"}>{p}</div>
          ))}
        </div>
        <div className="lp-grid-floor"><span className="lp-glow" /></div>
      </div>
    </div>
  );
}

/** Counts from 0 to `to` when scrolled into view. */
export function CountUp({ to, suffix = "", prefix = "" }: { to: number; suffix?: string; prefix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (reduced()) {
      setN(to);
      return;
    }
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const io = new IntersectionObserver(([en]) => {
      if (!en.isIntersecting) return;
      io.disconnect();
      const t0 = performance.now();
      const dur = 1400;
      const tick = (t: number) => {
        const k = Math.min(1, (t - t0) / dur);
        setN(Math.round(to * (1 - Math.pow(1 - k, 3))));
        if (k < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }, { threshold: 0.6 });
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [to]);
  return <span ref={ref}>{prefix}{n}{suffix}</span>;
}

/** Terminal that types its lines once visible. Lines starting with "$ " are commands; others are output. */
export function Typewriter({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLPreElement>(null);
  const full = lines.join("\n");
  const [len, setLen] = useState(0);
  useEffect(() => {
    if (reduced()) {
      setLen(full.length);
      return;
    }
    const el = ref.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(([en]) => {
      if (!en.isIntersecting) return;
      io.disconnect();
      let i = 0;
      const step = () => {
        // Commands type character by character; output lines appear whole.
        const nl = full.indexOf("\n", i);
        const lineStart = full.lastIndexOf("\n", i - 1) + 1;
        const isCmd = full.startsWith("$ ", lineStart);
        i = isCmd ? i + 1 : nl === -1 ? full.length : nl + 1;
        setLen(i);
        if (i < full.length) timer = setTimeout(step, isCmd ? 28 : 160);
      };
      step();
    }, { threshold: 0.4 });
    io.observe(el);
    return () => {
      io.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [full]);
  const shown = full.slice(0, len);
  return (
    <pre ref={ref} className="lp-term__body" aria-label={full}>
      <code aria-hidden="true">
        {shown.split("\n").map((l, i, arr) => (
          <span key={i} className={l.startsWith("$ ") ? "lp-term__cmd" : l.startsWith("#") ? "lp-term__note" : "lp-term__out"}>
            {l}
            {i < arr.length - 1 ? "\n" : ""}
          </span>
        ))}
        <span className="lp-term__caret" />
      </code>
    </pre>
  );
}
