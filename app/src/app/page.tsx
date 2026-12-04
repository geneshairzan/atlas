import Link from "next/link";
import { Poppins } from "next/font/google";
import { getSessionUser } from "@/lib/auth";
import { listMyWorkspaces, listPublicWorkspaces, ROLE_LABEL } from "@/lib/workspaces";
import type { Workspace } from "@/db/schema";
import { Icon, type IconName } from "@/components/landing/icons";
import { CountUp, LandingEffects, ScrollWords, StickySteps, Typewriter, type Step } from "@/components/landing/motion";
import "@/styles/landing.css";

export const dynamic = "force-dynamic";

const poppins = Poppins({ subsets: ["latin"], weight: ["300", "400", "500", "600"], display: "swap" });

const CAPABILITIES: { icon: IconName; label: string }[] = [
  { icon: "ingest", label: "Ingest sources" },
  { icon: "link", label: "Cross-linking" },
  { icon: "glossary", label: "Glossary tooltips" },
  { icon: "review", label: "Git-style review" },
  { icon: "audit", label: "Audit trail" },
  { icon: "search", label: "Full-text search" },
  { icon: "attach", label: "Attachments" },
  { icon: "groups", label: "Groups" },
  { icon: "api", label: "API-only input" },
  { icon: "sso", label: "Single sign-on" },
];

const STEPS: Step[] = [
  {
    kicker: "01 / Write",
    title: "Your agent writes, not your team",
    text: "An LLM agent reads the source, then writes the summary, entity and concept pages, the index and the log. All of it goes in one atomic changeset through the API.",
    chips: ["dn CLI", "Atomic changesets", "409 on stale edits"],
  },
  {
    kicker: "02 / Review",
    title: "Review it like a pull request",
    text: "With review on, every write waits as a git-style diff. Approve, reject or ask for changes. Stale files are flagged before anything goes live.",
    chips: ["Unified and split diff", "Rendered preview", "Self-approval guard"],
  },
  {
    kicker: "03 / Read",
    title: "Read it like a docs site",
    text: "Each workspace is a wiki at its own URL: navigation, table of contents, search, admonitions, glossary tooltips, and inline images and files.",
    chips: ["/[workspace]", "Public or private", "Light and dark"],
  },
  {
    kicker: "04 / Trust",
    title: "Every change on the record",
    text: "Pages, groups, members, tokens and settings are all logged with actor, before and after, IP and time. The log is append-only and exports to CSV or JSON.",
    chips: ["Append-only", "CSV and JSON export", "Per-changeset trail"],
  },
];

const FEATURES: { icon: IconName; title: string; text: string; chips: string[] }[] = [
  { icon: "workspace", title: "Workspaces", text: "Private or public, each at its own slug, with owner, admin, reviewer and viewer roles.", chips: ["Slug from name", "Roles"] },
  { icon: "api", title: "API-only input", text: "Workspace tokens with read and write scopes, optionally limited to groups. Rate-limited.", chips: ["Bearer tokens", "Group scope"] },
  { icon: "review", title: "Review toggle", text: "Turn review on for agent writes, off for trusted pipelines. Pending work never leaks to readers.", chips: ["Per workspace", "Diff view"] },
  { icon: "groups", title: "Groups", text: "Root pages plus custom sections, each with its own landing page and nav section.", chips: ["Sections", "Landings"] },
  { icon: "attach", title: "Attachments", text: "Images, PDF, Word, Excel and PowerPoint stored as is, deduplicated, linked from pages.", chips: ["att: links", "Safe serving"] },
  { icon: "sso", title: "SENTRA sign-on", text: "One identity across apps. SENTRA permissions decide who can create workspaces and administer.", chips: ["OIDC + PKCE", "No passwords here"] },
];

const PANES = [
  <div key="t" className="lp-mock lp-mock--term">
    <div className="lp-mock__bar"><i /><i /><i /><span>agent</span></div>
    <pre>
      <span className="c">$ dn upload field-report.pdf</span>{"\n"}
      <span className="o">{"{ \"id\": \"8c1f…\", \"markdown\": \"[report](att:8c1f…)\" }"}</span>{"\n"}
      <span className="c">$ dn new-changeset -m &quot;ingest | Field report&quot; --submit stage/</span>{"\n"}
      <span className="o">{"{"}</span>{"\n"}
      <span className="o">{"  \"status\": "}</span><span className="a">&quot;pending_review&quot;</span><span className="o">,</span>{"\n"}
      <span className="o">{"  \"changeset\": { \"number\": 42 },"}</span>{"\n"}
      <span className="o">{"  \"review_url\": \"/demo/_/review/42\""}</span>{"\n"}
      <span className="o">{"}"}</span>
    </pre>
  </div>,
  <div key="d" className="lp-mock lp-mock--diff">
    <div className="lp-mock__bar"><i /><i /><i /><span>Changeset #42 · 6 files</span></div>
    <div className="lp-diff">
      <div className="lp-diff__file"><b>M</b> products/crop-monitor <em>+4 −1</em></div>
      <div className="lp-diff__l lp-diff__l--ctx">  ## Inputs</div>
      <div className="lp-diff__l lp-diff__l--del">− | Imagery | Weekly | 10 m |</div>
      <div className="lp-diff__l lp-diff__l--add">+ | Imagery | Daily | 3 m |</div>
      <div className="lp-diff__l lp-diff__l--add">+ | Boundaries | Once | Vector |</div>
      <div className="lp-diff__l lp-diff__l--ctx">  ## Outputs</div>
      <div className="lp-diff__l lp-diff__l--add">+ !!! note &quot;Source&quot;</div>
      <div className="lp-diff__l lp-diff__l--add">+     Summarised from the [report](att:8c1f…)</div>
      <div className="lp-diff__actions"><span className="lp-btn lp-btn--sm lp-btn--lime">Approve and apply</span><span className="lp-btn lp-btn--sm">Request changes</span></div>
    </div>
  </div>,
  <div key="p" className="lp-mock lp-mock--page">
    <div className="lp-mock__bar lp-mock__bar--indigo"><span>Demo</span><span className="lp-mock__search">Search</span></div>
    <div className="lp-page">
      <aside><b>Products</b><span className="on">Crop Monitor</span><span>Fleet Watch</span><b>Glossary</b><span>NDVI</span><span>SAR</span></aside>
      <article>
        <h4>Crop Monitor</h4>
        <p>Tracks field health with <u>NDVI</u> from multispectral imagery.</p>
        <div className="lp-adm">Source · field-report.pdf</div>
        <i className="lp-line" /><i className="lp-line lp-line--s" /><i className="lp-line" />
      </article>
      <nav><b>On this page</b><span className="on">Inputs</span><span>Outputs</span></nav>
    </div>
  </div>,
  <div key="a" className="lp-mock lp-mock--audit">
    <div className="lp-mock__bar"><i /><i /><i /><span>Audit log</span></div>
    <table>
      <tbody>
        <tr><td>15:30:04</td><td>reviewer@team</td><td className="k">changeset.approve</td><td>#42</td></tr>
        <tr><td>15:30:04</td><td>token:ingest-bot</td><td className="k">page.update</td><td>products/crop-monitor</td></tr>
        <tr><td>15:29:39</td><td>token:ingest-bot</td><td className="k">attachment.upload</td><td>field-report.pdf</td></tr>
        <tr><td>15:29:39</td><td>token:ingest-bot</td><td className="k">changeset.create</td><td>#42</td></tr>
        <tr><td>15:12:10</td><td>owner@team</td><td className="k">workspace.review.change</td><td>on</td></tr>
      </tbody>
    </table>
  </div>,
];

function WsCard({ ws, badge }: { ws: Workspace; badge?: string }) {
  return (
    <Link href={`/${ws.slug}`} className="lp-ws lp-spot" data-reveal>
      <span className="lp-ws__name">{ws.name}</span>
      <span className="lp-ws__slug">/{ws.slug}</span>
      {ws.description && <span className="lp-ws__desc">{ws.description}</span>}
      <span className="lp-ws__meta">
        <span className={ws.visibility === "public" ? "lp-chip lp-chip--lime" : "lp-chip"}>{ws.visibility === "public" ? "Public" : "Private"}</span>
        {badge && <span className="lp-chip">{badge}</span>}
        <Icon name="arrow" size={18} className="lp-ws__go" />
      </span>
    </Link>
  );
}

export default async function Home() {
  const user = await getSessionUser();
  const [mine, pub] = await Promise.all([user ? listMyWorkspaces(user.id) : Promise.resolve([]), listPublicWorkspaces()]);
  const mineIds = new Set(mine.map((w) => w.id));
  const otherPublic = pub.filter((w) => !mineIds.has(w.id));
  const primary = user
    ? user.canCreateWorkspace
      ? { href: "/new", label: "New workspace" }
      : { href: "#workspaces", label: "Your workspaces" }
    : { href: "/login", label: "Sign in" };

  return (
    <div className={`lp ${poppins.className}`}>
      <LandingEffects />

      <header className="lp-header">
        <Link href="/" className="lp-brand"><span className="lp-brand__mark">dn</span>dnotes</Link>
        <nav className="lp-header__nav">
          <a href="#how">How it works</a>
          <a href="#features">Features</a>
          <a href="#agents">Agents</a>
          <a href="#workspaces">Workspaces</a>
          <a href="/docs">Docs</a>
        </nav>
        <div className="lp-header__auth">
          {user ? (
            <>
              {user.isPlatformAdmin && <Link href="/admin">Admin</Link>}
              <Link href="/account" title={user.email}>{user.name}</Link>
              <form action="/logout" method="post"><button type="submit" className="lp-linkbtn">Sign out</button></form>
            </>
          ) : null}
          <Link href={primary.href} className="lp-btn lp-btn--lime lp-header__cta">{primary.label}</Link>
        </div>
      </header>

      {/* Hero */}
      <section className="lp-hero">
        <div className="lp-hero__copy">
          <span className="lp-eyebrow" data-reveal>dnotes / Knowledge workspaces</span>
          <h1 data-reveal style={{ ["--d" as string]: "80ms" }}>
            Knowledge that writes itself.<br />
            <span className="lp-grad">Reviewed like code.</span>
          </h1>
          <p data-reveal style={{ ["--d" as string]: "160ms" }}>
            Team wikis written by LLM agents through an API, checked as git-style diffs, and read like a docs site. Every change is on the record.
          </p>
          <div className="lp-hero__cta" data-reveal style={{ ["--d" as string]: "240ms" }}>
            <Link href={primary.href} className="lp-btn lp-btn--lime">{primary.label}<Icon name="arrow" size={18} /></Link>
            <a href="#how" className="lp-btn lp-btn--ghost">See how it works</a>
          </div>
          <span className="lp-hero__note" data-reveal style={{ ["--d" as string]: "320ms" }}><Icon name="lock" size={14} /> Sign-in with SENTRA single sign-on</span>
        </div>

        <div className="lp-radar" aria-hidden="true">
          <div className="lp-radar__grid" />
          <div className="lp-radar__rings" />
          <div className="lp-radar__sweep" />
          <span className="lp-blip" style={{ left: "22%", top: "34%", ["--d" as string]: "0s" }} />
          <span className="lp-blip" style={{ left: "70%", top: "26%", ["--d" as string]: "1.1s" }} />
          <span className="lp-blip" style={{ left: "78%", top: "64%", ["--d" as string]: "2.3s" }} />
          <span className="lp-blip" style={{ left: "30%", top: "72%", ["--d" as string]: "3.2s" }} />
          <span className="lp-blip" style={{ left: "55%", top: "14%", ["--d" as string]: "1.7s" }} />
          <div className="lp-radar__core"><span>dn</span></div>
          <span className="lp-float lp-float--a"><b>+</b> page.create · glossary/ndvi</span>
          <span className="lp-float lp-float--b"><b className="w">#42</b> pending review</span>
          <span className="lp-float lp-float--c"><b>✓</b> approved · 6 files</span>
          <span className="lp-float lp-float--d"><b className="r">409</b> stale base, re-read</span>
        </div>
        <a href="#manifesto" className="lp-scrollcue" aria-label="Scroll down"><span /></a>
      </section>

      {/* Manifesto with word-by-word reveal */}
      <section id="manifesto" className="lp-manifesto">
        <ScrollWords
          lines={[
            { text: "Wikis rot because nobody does the bookkeeping." },
            { text: "Agents do the bookkeeping. People make the calls.", accent: true },
          ]}
        />
      </section>

      {/* Capability marquee */}
      <section className="lp-marquee" aria-label="Capabilities">
        <div className="lp-marquee__track">
          {[...CAPABILITIES, ...CAPABILITIES].map((c, i) => (
            <div key={i} className="lp-cap" aria-hidden={i >= CAPABILITIES.length}>
              <span className="lp-cap__icon"><Icon name={c.icon} size={30} /></span>
              <span className="lp-cap__label">{c.label}</span>
            </div>
          ))}
        </div>
        <div className="lp-marquee__core" aria-hidden="true"><span>dn</span></div>
      </section>

      {/* How it works: sticky split */}
      <section id="how" className="lp-section">
        <div className="lp-section__head" data-reveal>
          <span className="lp-eyebrow">How it works</span>
          <h2>From source to trusted page, <span className="lp-grad">in four moves.</span></h2>
        </div>
        <StickySteps steps={STEPS} panes={PANES} />
      </section>

      {/* Stats */}
      <section className="lp-stats">
        <div className="lp-stat" data-reveal><strong><CountUp to={1} /></strong><span>changeset per ingest, all pages at once</span></div>
        <div className="lp-stat" data-reveal style={{ ["--d" as string]: "80ms" }}><strong><CountUp to={100} suffix="%" /></strong><span>of state changes in the audit log</span></div>
        <div className="lp-stat" data-reveal style={{ ["--d" as string]: "160ms" }}><strong><CountUp to={409} /></strong><span>returned on a stale edit; nothing is overwritten</span></div>
        <div className="lp-stat" data-reveal style={{ ["--d" as string]: "240ms" }}><strong><CountUp to={0} /></strong><span>passwords stored; identity lives in SENTRA</span></div>
      </section>

      {/* Features */}
      <section id="features" className="lp-section">
        <div className="lp-section__head" data-reveal>
          <span className="lp-eyebrow">Features</span>
          <h2>Built for teams that <span className="lp-grad">need a trail.</span></h2>
        </div>
        <div className="lp-features">
          {FEATURES.map((f, i) => (
            <article key={f.title} className="lp-feature lp-spot" data-reveal style={{ ["--d" as string]: `${(i % 3) * 90}ms` }}>
              <span className="lp-feature__icon"><Icon name={f.icon} size={26} /></span>
              <h3>{f.title}</h3>
              <p>{f.text}</p>
              <div className="lp-chips">{f.chips.map((c) => <span key={c} className="lp-chip">{c}</span>)}</div>
            </article>
          ))}
        </div>
      </section>

      {/* Agents */}
      <section id="agents" className="lp-section lp-agents">
        <div className="lp-agents__copy" data-reveal>
          <span className="lp-eyebrow">Connect an agent</span>
          <h2>Three commands to <span className="lp-grad">a living wiki.</span></h2>
          <ul className="lp-list">
            <li><Icon name="spark" size={18} /> Install the <code>dnotes</code> skill from <code>app/skills/dnotes</code>.</li>
            <li><Icon name="lock" size={18} /> Create an API token in the workspace settings.</li>
            <li><Icon name="api" size={18} /> Set <code>DNOTES_URL</code>, <code>DNOTES_TOKEN</code>, <code>DNOTES_WORKSPACE</code>.</li>
          </ul>
        </div>
        <div className="lp-term" data-reveal style={{ ["--d" as string]: "120ms" }}>
          <div className="lp-mock__bar"><i /><i /><i /><span>terminal</span></div>
          <Typewriter
            lines={[
              "$ dn info",
              '{ "slug": "demo", "require_review": true }',
              "$ dn upload report.pdf",
              '{ "markdown": "[report.pdf](att:8c1f…)" }',
              '$ dn new-changeset -m "ingest | Report" --submit stage/',
              '{ "status": "pending_review", "review_url": "/demo/_/review/42" }',
              "# stop here: a reviewer takes it from the link",
            ]}
          />
        </div>
      </section>

      {/* Workspaces */}
      <section id="workspaces" className="lp-section">
        {user && (
          <>
            <div className="lp-section__head" data-reveal>
              <span className="lp-eyebrow">Yours</span>
              <h2>Your workspaces</h2>
            </div>
            {mine.length ? (
              <div className="lp-ws-grid">{mine.map((w) => <WsCard key={w.id} ws={w} badge={ROLE_LABEL[w.role]} />)}</div>
            ) : (
              <p className="lp-muted" data-reveal>
                You are not a member of any workspace yet.
                {user.canCreateWorkspace && <> <Link href="/new">Create one</Link>.</>}
              </p>
            )}
          </>
        )}
        <div className="lp-section__head" data-reveal>
          <span className="lp-eyebrow">Open to read</span>
          <h2>Public workspaces</h2>
        </div>
        {otherPublic.length ? (
          <div className="lp-ws-grid">{otherPublic.map((w) => <WsCard key={w.id} ws={w} />)}</div>
        ) : (
          <p className="lp-muted" data-reveal>{user ? "No other public workspaces." : "No public workspaces yet."}</p>
        )}
      </section>

      {/* CTA */}
      <section className="lp-cta" data-reveal>
        <div className="lp-cta__glow" aria-hidden="true" />
        <h2>Give your agent a wiki.<br /><span className="lp-grad">Keep your team in control.</span></h2>
        <div className="lp-hero__cta">
          <Link href={primary.href} className="lp-btn lp-btn--lime">{primary.label}<Icon name="arrow" size={18} /></Link>
          <a href="#agents" className="lp-btn lp-btn--ghost">Connect an agent</a>
        </div>
      </section>

      <footer className="lp-footer">
        <span className="lp-brand"><span className="lp-brand__mark">dn</span>dnotes</span>
        <span className="lp-muted">Knowledge workspaces maintained through an API.</span>
        <nav className="lp-footer__links">
          <a href="/docs">Docs</a>
          <a href="/api/docs">API reference</a>
          <a href="/api/v1/openapi.json">OpenAPI</a>
        </nav>
      </footer>
    </div>
  );
}
