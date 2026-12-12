"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Hit = { path: string; title: string; snippet: string };

const urlFor = (ws: string, path: string, base?: string) => {
  const b = base ?? `/w/${ws}`;
  return path === "index" ? b : path.endsWith("/index") ? `${b}/${path.slice(0, -6)}` : `${b}/${path}`;
};

/** Header search with suggestions (search.suggest + search.highlight). Enter opens the full results page. */
export function SearchBox({ workspace, base }: { workspace: string; base?: string }) {
  const basePath = base ?? `/w/${workspace}`;
  const router = useRouter();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHits([]); return; }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/v1/w/${encodeURIComponent(workspace)}/search?q=${encodeURIComponent(term)}&limit=8`, {
          signal: ctrl.signal,
          credentials: "same-origin",
        });
        if (!res.ok) { setHits([]); return; }
        const j = await res.json();
        const list: Hit[] = Array.isArray(j) ? j : j.results ?? j.hits ?? j.items ?? [];
        setHits(list.slice(0, 8));
        setActive(-1);
      } catch {}
    }, 180);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q, workspace]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "/" || (e.key === "k" && (e.metaKey || e.ctrlKey))) && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        boxRef.current?.querySelector("input")?.focus();
      }
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, []);

  return (
    <div className="dn-search" ref={boxRef}>
      <form
        role="search"
        action={`${basePath}/search`}
        onSubmit={(e) => {
          e.preventDefault();
          if (active >= 0 && hits[active]) router.push(urlFor(workspace, hits[active].path, basePath));
          else if (q.trim()) router.push(`${basePath}/search?q=${encodeURIComponent(q.trim())}`);
          setOpen(false);
        }}
      >
        <svg className="dn-search__icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path fill="currentColor" d="M9.5 3A6.5 6.5 0 0 1 16 9.5c0 1.61-.59 3.09-1.56 4.23l.27.27h.79l5 5-1.5 1.5-5-5v-.79l-.27-.27A6.516 6.516 0 0 1 9.5 16 6.5 6.5 0 0 1 3 9.5 6.5 6.5 0 0 1 9.5 3m0 2C7 5 5 7 5 9.5S7 14 9.5 14 14 12 14 9.5 12 5 9.5 5z" />
        </svg>
        <input
          className="dn-search__input"
          type="search"
          name="q"
          placeholder="Search"
          autoComplete="off"
          aria-label="Search this workspace"
          aria-expanded={open && hits.length > 0}
          aria-controls="dn-search-results"
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(hits.length - 1, a + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(-1, a - 1)); }
            else if (e.key === "Escape") { setOpen(false); (e.target as HTMLInputElement).blur(); }
          }}
        />
      </form>
      {open && q.trim().length >= 2 && (
        <div className="dn-search__panel" id="dn-search-results" role="listbox">
          {hits.length === 0 ? (
            <div className="dn-search__empty">No matching pages</div>
          ) : (
            <>
              <div className="dn-search__meta">{hits.length} matching page{hits.length === 1 ? "" : "s"}</div>
              {hits.map((h, i) => (
                <a
                  key={h.path}
                  href={urlFor(workspace, h.path, basePath)}
                  role="option"
                  aria-selected={i === active}
                  className={`dn-search__hit${i === active ? " is-active" : ""}`}
                  onClick={() => setOpen(false)}
                >
                  <span className="dn-search__title">{h.title}</span>
                  {/* snippet is HTML-escaped server-side with <mark> highlights only */}
                  <span className="dn-search__snippet" dangerouslySetInnerHTML={{ __html: h.snippet }} />
                </a>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
