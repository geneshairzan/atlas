/**
 * Decorative section visuals for the landing page. Motion is CSS in home.css and stops under
 * prefers-reduced-motion; every visual is hidden from assistive tech.
 */

// Knowledge: one source feeds its wiki pages, which link to each other.
const SOURCE: [number, number] = [56, 140];
const PAGES: { id: string; label: string; at: [number, number] }[] = [
  { id: "summary", label: "summary", at: [212, 64] },
  { id: "entity", label: "entity", at: [236, 160] },
  { id: "index", label: "index", at: [196, 236] },
  { id: "related", label: "related page", at: [368, 104] },
  { id: "log", label: "log", at: [372, 216] },
];
const FED = ["summary", "entity", "index"];
const LINKS: [string, string][] = [["summary", "entity"], ["summary", "related"], ["entity", "related"], ["entity", "log"], ["index", "log"]];
const at = (id: string) => PAGES.find((p) => p.id === id)!.at;
const line = ([x1, y1]: [number, number], [x2, y2]: [number, number]) => `M${x1} ${y1}L${x2} ${y2}`;

export function KnowledgeGraph() {
  return (
    <svg className="home-kg" viewBox="0 0 440 290" aria-hidden="true">
      {LINKS.map(([a, b], i) => (
        <path key={a + b} className="home-kg__link" d={line(at(a), at(b))} pathLength={1} style={{ animationDelay: `${1.6 + i * 0.25}s` }} />
      ))}
      {FED.map((id, i) => (
        <g key={id}>
          <path className="home-kg__feed" d={line(SOURCE, at(id))} />
          <path className="home-kg__packet" d={line(SOURCE, at(id))} pathLength={100} style={{ animationDelay: `${i * 0.45}s` }} />
        </g>
      ))}
      <g className="home-kg__source">
        <rect x={SOURCE[0] - 18} y={SOURCE[1] - 23} width={36} height={46} rx={4} />
        <path d={`M${SOURCE[0] - 9} ${SOURCE[1] - 8}h18M${SOURCE[0] - 9} ${SOURCE[1]}h18M${SOURCE[0] - 9} ${SOURCE[1] + 8}h11`} />
        <text x={SOURCE[0]} y={SOURCE[1] + 44} textAnchor="middle">source</text>
      </g>
      {PAGES.map(({ id, label, at: [x, y] }) => {
        const fed = FED.indexOf(id);
        const delay = fed >= 0 ? `${0.9 + fed * 0.45}s` : `${2.4 + (id === "log" ? 0.4 : 0)}s`;
        return (
          <g key={id} className="home-kg__page">
            <circle className="home-kg__ping" cx={x} cy={y} r={9} style={{ animationDelay: delay }} />
            <circle className="home-kg__node" cx={x} cy={y} r={9} style={{ animationDelay: delay }} />
            <text x={x} y={id === "summary" ? y - 18 : y + 28} textAnchor="middle">{label}</text>
          </g>
        );
      })}
    </svg>
  );
}

// Change tracking: a revision trail where the latest revision moves from review to approved.
export function RevisionTrail() {
  return (
    <div className="home-rt" aria-hidden="true">
      <div className="home-rt__head">
        <span>RFC-0007</span>
        <span className="home-rt__title">Retention policy for audit logs</span>
      </div>
      <ol>
        <li className="home-rt__rev">
          <span className="home-rt__dot home-rt__dot--warn" />
          <span className="home-rt__name">Revision 1</span>
          <span className="home-rt__state home-rt__state--warn">Changes requested</span>
        </li>
        <li className="home-rt__rev home-rt__rev--live">
          <span className="home-rt__dot home-rt__dot--live" />
          <span className="home-rt__name">Revision 2</span>
          <span className="home-rt__swap">
            <span className="home-rt__state home-rt__state--info">In review</span>
            <span className="home-rt__state home-rt__state--ok">
              <svg viewBox="0 0 16 16" width="13" height="13"><path d="M3.5 8.5l3 3 6-7" pathLength={1} /></svg>
              Approved
            </span>
          </span>
        </li>
      </ol>
      <p className="home-rt__foot">approved_is_current: <b className="home-rt__flag" /></p>
    </div>
  );
}

// Closing: contour rings closing in on the centre, over the map grid.
export function ConvergeBackdrop() {
  return (
    <div className="home-converge" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => <span key={i} style={{ animationDelay: `${i * -2}s` }} />)}
    </div>
  );
}
