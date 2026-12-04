import { diffLines } from "diff";

/** Unified line diff between two revisions (read-only, history view). */
export function RevisionDiff({ oldText, newText, oldLabel, newLabel }: { oldText: string; newText: string; oldLabel: string; newLabel: string }) {
  const parts = diffLines(oldText, newText);
  let a = 1;
  let b = 1;
  const rows: { kind: "add" | "del" | "ctx"; a: number | null; b: number | null; text: string }[] = [];
  for (const p of parts) {
    const lines = p.value.replace(/\n$/, "").split("\n");
    for (const line of lines) {
      if (p.added) rows.push({ kind: "add", a: null, b: b++, text: line });
      else if (p.removed) rows.push({ kind: "del", a: a++, b: null, text: line });
      else rows.push({ kind: "ctx", a: a++, b: b++, text: line });
    }
  }
  const added = rows.filter((r) => r.kind === "add").length;
  const removed = rows.filter((r) => r.kind === "del").length;
  // Collapse long unchanged runs to 3 lines of context around changes.
  const keep = new Array(rows.length).fill(false);
  rows.forEach((r, i) => { if (r.kind !== "ctx") for (let k = Math.max(0, i - 3); k <= Math.min(rows.length - 1, i + 3); k++) keep[k] = true; });
  const out: (typeof rows[number] | { kind: "gap"; n: number })[] = [];
  for (let i = 0; i < rows.length; ) {
    if (keep[i]) { out.push(rows[i]); i++; continue; }
    let j = i;
    while (j < rows.length && !keep[j]) j++;
    out.push({ kind: "gap", n: j - i });
    i = j;
  }
  return (
    <div className="dn-rdiff">
      <div className="dn-rdiff__head">
        <span>{oldLabel} → {newLabel}</span>
        <span><span className="dn-rdiff__plus">+{added}</span> <span className="dn-rdiff__minus">−{removed}</span></span>
      </div>
      {added + removed === 0 ? (
        <div className="dn-rdiff__empty">No changes in content.</div>
      ) : (
        <table className="dn-rdiff__table">
          <tbody>
            {out.map((r, i) =>
              r.kind === "gap" ? (
                <tr key={i} className="dn-rdiff__gap"><td colSpan={3}>⋯ {r.n} unchanged line{r.n === 1 ? "" : "s"}</td></tr>
              ) : (
                <tr key={i} className={`dn-rdiff__row dn-rdiff__row--${r.kind}`}>
                  <td className="dn-rdiff__ln">{r.a ?? ""}</td>
                  <td className="dn-rdiff__ln">{r.b ?? ""}</td>
                  <td className="dn-rdiff__code"><span className="dn-rdiff__sign">{r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "}</span>{r.text}</td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}
