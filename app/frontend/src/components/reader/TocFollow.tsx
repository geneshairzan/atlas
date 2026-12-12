"use client";
import { useEffect, useState } from "react";
import type { TocItem } from "@/lib/markdown";

/** Right-hand table of contents that highlights the section in view (toc.follow). */
export function TocFollow({ items }: { items: TocItem[] }) {
  const [activeId, setActiveId] = useState<string | null>(items[0]?.id ?? null);
  useEffect(() => {
    const els = items.map((i) => document.getElementById(i.id)).filter((e): e is HTMLElement => !!e);
    if (!els.length) return;
    const onScroll = () => {
      const offset = 80;
      let current = els[0].id;
      for (const el of els) {
        if (el.getBoundingClientRect().top - offset <= 0) current = el.id;
        else break;
      }
      setActiveId(current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [items]);

  return (
    <nav className="dn-toc" aria-label="Table of contents">
      <div className="dn-toc__title">Table of contents</div>
      <ul>
        {items.map((i) => (
          <li key={i.id} className={`dn-toc__item dn-toc__item--h${i.depth}${i.id === activeId ? " is-active" : ""}`}>
            <a href={`#${i.id}`}>{i.text}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
