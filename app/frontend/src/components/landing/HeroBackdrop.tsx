/**
 * Animated hero background: drifting map contours, and a route along the grid that loops around the
 * changeset card with changes travelling on it. Decorative only; motion is CSS (see home.css) and
 * stops under prefers-reduced-motion.
 *
 * Coordinates are px in a 1440-wide box centred on the hero. The CSS grid (64px, centred) puts its
 * lines at x = 48 + 64k and y = 64k in this box, so nodes and routes sit exactly on grid lines.
 */
const ROUTE = "M816 128H1328V256H1392V704H944";
const NODES: [number, number][] = [[816, 128], [1328, 128], [1328, 256], [1392, 512], [1392, 704], [944, 704]];
const CONTOURS = [
  "M1080 150c150 0 290 90 300 230s-120 260-290 260-300-100-300-250 140-240 290-240z",
  "M1085 85c190 0 360 115 370 300s-160 320-370 320-370-130-370-310 180-310 370-310z",
  "M1090 20c230 0 430 140 440 360s-200 390-450 390-440-160-440-370 220-380 450-380z",
  "M1095 -45c270 0 500 165 510 420s-240 460-530 460-510-190-510-430 260-450 530-450z",
];

export function HeroBackdrop() {
  return (
    <div className="home-bg" aria-hidden="true">
      <svg width="1440" height="100%" overflow="visible">
        <g className="home-bg__contours">
          {CONTOURS.map((d) => <path key={d} d={d} />)}
        </g>
        <path className="home-bg__route" d={ROUTE} pathLength={1000} />
        <path className="home-bg__packet" d={ROUTE} pathLength={1000} />
        <path className="home-bg__packet home-bg__packet--late" d={ROUTE} pathLength={1000} />
        {NODES.map(([x, y], i) => (
          <g key={`${x}-${y}`} className="home-bg__node">
            <circle className="home-bg__ring" cx={x} cy={y} r={4} style={{ animationDelay: `${i * 1.1}s` }} />
            <circle className="home-bg__dot" cx={x} cy={y} r={3.5} />
          </g>
        ))}
      </svg>
    </div>
  );
}
