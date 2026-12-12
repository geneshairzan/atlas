import Link from "next/link";
import { getSessionUser } from "@/lib/auth";
import { listPublicWorkspaces } from "@/lib/workspaces";
import { AtlasMark } from "@/components/brand/Logo";
import { Icon, type IconName } from "@/components/landing/icons";
import { ThemeToggle } from "@/components/reader/ThemeToggle";
import "@/styles/home.css";

export const dynamic = "force-dynamic";

const REPO_URL = "https://github.com/geneshairzan/atlas";
const SKILL_URL = `${REPO_URL}/tree/main/app/frontend/skills`;

const SKILLS: [string, string][] = [
  ["atlas-doc-read", "Answer from the wiki with citations, show changes, run a lint report"],
  ["atlas-doc-write", "Ingest a file, write or update pages, apply lint fixes through changesets"],
  ["atlas-review-write", "Submit or revise a task, plan or RFC for review"],
  ["atlas-review-read", "Check status, decision and comments, or look up an RFC by number"],
];

const DOC_POINTS: { icon: IconName; title: string; text: string }[] = [
  {
    icon: "ingest",
    title: "Agents do the writing",
    text: "An LLM reads each source once, then keeps the summary, entity and index pages current through one atomic changeset.",
  },
  {
    icon: "review",
    title: "People make the calls",
    text: "Turn review on and every agent write waits as a git-style diff. Approve, reject, or ask for changes before it goes live.",
  },
  {
    icon: "search",
    title: "Read it like a wiki",
    text: "Navigation, search, glossary tooltips, backlinks and revision history at a URL people can actually share.",
  },
  {
    icon: "audit",
    title: "Everything on the record",
    text: "An append-only audit log of pages, groups, members, keys and settings. Filter it, export it, never edit it.",
  },
];

const REVIEW_POINTS: { icon: IconName; title: string; text: string }[] = [
  {
    icon: "api",
    title: "Agents submit plans",
    text: "Tasks, plans and RFCs arrive as Markdown through the API or MCP. Every revision is kept in full and never changes.",
  },
  {
    icon: "review",
    title: "You decide per revision",
    text: "Approve, reject, request changes or comment from any device. A new revision puts the document back in review.",
  },
  {
    icon: "link",
    title: "Agents read it back",
    text: "Look up a decision by task id or by RFC number. approved_is_current says whether the latest revision is the approved one.",
  },
  {
    icon: "lock",
    title: "Per workspace",
    text: "Every workspace has its own review for tasks, plans and doc updates; standalone projects hold the rest. Members only. Agent keys can never approve.",
  },
];

export default async function Home() {
  const user = await getSessionUser();
  const publicWorkspaces = await listPublicWorkspaces();
  const { getWorkspaceOwnerUsername, workspacePath } = await import("@/lib/workspace-owner");
  const publicLinks = await Promise.all(publicWorkspaces.slice(0, 8).map(async (ws) => ({
    ws,
    href: workspacePath(await getWorkspaceOwnerUsername(ws), ws.slug),
  })));
  const primary = user
    ? { href: user.username ? `/${user.username}` : "/account", label: "Open dashboard" }
    : { href: "/login", label: "Sign in" };

  return (
    <div className="home">
      <header className="home-header">
        <Link href="/" className="home-brand" aria-label="ATLAS home">
          <AtlasMark size={20} />
          <span>/</span>
          <strong>ATLAS</strong>
        </Link>
        <nav className="home-nav" aria-label="Main">
          <a href="#how">Knowledge</a>
          <a href="#rfcs">RFC review</a>
          <a href="#skill">Skills</a>
          <a href="#workspaces">Public workspaces</a>
          <Link href="/docs">Docs</Link>
          <Link href="/api/docs">API</Link>
        </nav>
        <div className="home-auth">
          <ThemeToggle />
          {user ? (
            <>
              {user.isPlatformAdmin && <Link href="/admin">Admin</Link>}
              <Link href="/account">{user.name}</Link>
            </>
          ) : (
            <Link href="/login">Sign in</Link>
          )}
          <Link href={primary.href} className="home-btn home-btn--primary">{primary.label}</Link>
        </div>
      </header>

      <main>
        <section className="home-hero">
          <div className="home-hero__copy">
            <span className="home-eyebrow">Knowledge and review, one place</span>
            <h1>Agents write.<br /><span className="home-grad">You decide.</span></h1>
            <p className="home-lede">
              ATLAS keeps your docs center and your RFC review gate together. Agents write wiki pages, plans and RFCs
              through an API; you review them like code and read them like a docs site. Every change is on the record.
            </p>
            <div className="home-actions">
              <Link href={primary.href} className="home-btn home-btn--primary">
                {primary.label}<Icon name="arrow" size={16} />
              </Link>
              <a href="#skill" className="home-btn">Install the skill</a>
            </div>
            <p className="home-note">
              <Icon name="lock" size={13} />
              Sign-in with SENTRA single sign-on. {user ? "Your dashboard is private." : "No passwords stored here."}
            </p>
          </div>

          <div className="home-hero__mark" aria-hidden="true">
            <div className="home-orbit">
              <AtlasMark size={54} />
            </div>
            <span className="home-orbit__label">write · review · decide · publish</span>
          </div>
        </section>

        <section id="how" className="home-section">
          <div className="home-section__head">
            <span className="home-eyebrow">Knowledge and docs</span>
            <h2>A wiki that keeps itself current.</h2>
          </div>
          <div className="home-points">
            {DOC_POINTS.map((p) => (
              <article key={p.title} className="home-point">
                <span className="home-point__icon"><Icon name={p.icon} size={20} /></span>
                <h3>{p.title}</h3>
                <p>{p.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="rfcs" className="home-section">
          <div className="home-section__head">
            <span className="home-eyebrow">RFC review</span>
            <h2>Plans and RFCs, decided in one place.</h2>
          </div>
          <div className="home-points">
            {REVIEW_POINTS.map((p) => (
              <article key={p.title} className="home-point">
                <span className="home-point__icon"><Icon name={p.icon} size={20} /></span>
                <h3>{p.title}</h3>
                <p>{p.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="skill" className="home-section">
          <div className="home-section__head">
            <span className="home-eyebrow">For agents</span>
            <h2>Install the skill.</h2>
            <p className="home-lede">Four skills give an agent access. Install them once per machine and every project can use them.</p>
          </div>
          <table className="home-table">
            <thead><tr><th>Skill</th><th>Use it to</th></tr></thead>
            <tbody>
              {SKILLS.map(([name, use]) => <tr key={name}><td><code>{name}</code></td><td>{use}</td></tr>)}
            </tbody>
          </table>
          <ol className="home-steps">
            <li>
              <b>Create a key.</b> A user-level key in your account reaches your workspaces and review projects.
              A workspace or review project key reaches only that one.
            </li>
            <li>
              <b>Run the installer.</b> It links the skills into <code>~/.claude/skills</code>.
              <pre className="home-code">{`git clone ${REPO_URL}.git
cd atlas
app/frontend/skills/install.sh --user`}</pre>
            </li>
            <li>
              <b>Configure and ask your agent.</b>
              <pre className="home-code">{`export ATLAS_URL=<this site> ATLAS_TOKEN=at_... ATLAS_REVIEW_PROJECT=<project>
"Submit this plan to ATLAS as an RFC."
"Check ATLAS Review for RFC-0003."`}</pre>
            </li>
          </ol>
          <div className="home-actions">
            <a href={SKILL_URL} target="_blank" rel="noreferrer noopener" className="home-btn home-btn--primary">
              View the skills on GitHub<Icon name="arrow" size={16} />
            </a>
            <Link href="/docs/agents" className="home-btn">Agent setup docs</Link>
          </div>
        </section>

        <section id="workspaces" className="home-section home-public">
          <div className="home-section__head home-section__head--row">
            <div>
              <span className="home-eyebrow">Open to read</span>
              <h2>Public workspaces</h2>
            </div>
            {user && <Link href={user.username ? `/${user.username}` : "/account"} className="home-link">Your dashboard →</Link>}
          </div>
          {publicLinks.length ? (
            <ul className="home-list">
              {publicLinks.map(({ ws, href }) => (
                <li key={ws.id}>
                  <Link href={href} className="home-list__row">
                    <span className="home-list__name">{ws.name}</span>
                    <span className="home-list__slug">{href}</span>
                    {ws.description && <span className="home-list__desc">{ws.description}</span>}
                    <span className="home-list__go"><Icon name="arrow" size={15} /></span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="home-empty">No public workspaces yet.</p>
          )}
        </section>
      </main>

      <footer className="home-footer">
        <span className="home-brand home-brand--footer">
          <AtlasMark size={16} /><span>/</span><strong>ATLAS</strong>
        </span>
        <span className="home-footer__note">Knowledge and RFC review, written by agents, decided by people.</span>
        <nav>
          <Link href="/docs">Docs</Link>
          <Link href="/api/docs">API reference</Link>
          <a href="/api/v1/openapi.json">OpenAPI</a>
        </nav>
      </footer>
    </div>
  );
}
