/** ATLAS mark: a compass (material/compass-outline), the same logo the local ATLAS wiki uses. */
export function AtlasMark({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="m7 17 3.2-6.8L17 7l-3.2 6.8zm5-5.9a.9.9 0 0 0-.9.9.9.9 0 0 0 .9.9.9.9 0 0 0 .9-.9.9.9 0 0 0-.9-.9M12 2a10 10 0 0 1 10 10 10 10 0 0 1-10 10A10 10 0 0 1 2 12 10 10 0 0 1 12 2m0 2a8 8 0 0 0-8 8 8 8 0 0 0 8 8 8 8 0 0 0 8-8 8 8 0 0 0-8-8" />
    </svg>
  );
}

/**
 * The ATLAS wordmark: compass mark, brand name, and an optional section after a slash.
 * Rendered as a link so every shell (home, reader, docs) shares one brand.
 */
export function AtlasBrand({
  href = "/",
  section,
  className,
  markSize = 20,
}: {
  href?: string;
  section?: React.ReactNode;
  className?: string;
  markSize?: number;
}) {
  return (
    <a href={href} className={["atlas-brand", className].filter(Boolean).join(" ")} aria-label="ATLAS">
      <AtlasMark size={markSize} className="atlas-brand__mark" />
      <span className="atlas-brand__sep" aria-hidden="true">/</span>
      <span className="atlas-brand__name">ATLAS</span>
      {section ? (
        <>
          <span className="atlas-brand__sep" aria-hidden="true">/</span>
          <span className="atlas-brand__section">{section}</span>
        </>
      ) : null}
    </a>
  );
}
