import Link from "next/link";
import { getSessionUser } from "@/lib/auth";
import { AtlasMark } from "@/components/brand/Logo";
import { Icon, type IconName } from "@/components/landing/icons";
import { CopyButton } from "@/components/landing/CopyButton";
import { HeroBackdrop } from "@/components/landing/HeroBackdrop";
import { ConvergeBackdrop, KnowledgeGraph, RevisionTrail } from "@/components/landing/Motifs";
import { appUrl } from "@/lib/invites";
import "@/styles/home.css";

export const dynamic = "force-dynamic";

const REPO_URL = "https://github.com/geneshairzan/atlas";
const SKILL_URL = `${REPO_URL}/tree/main/skills`;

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
  const siteUrl = appUrl();
  const installPrompt = `Install the ATLAS skills from ${REPO_URL}: clone it, run skills/install.sh --user, then set ATLAS_URL=${siteUrl} and ask me for my ATLAS key and workspace.`;
  const primary = user
    ? { href: user.username ? `/${user.username}` : "/account", label: "Open dashboard" }
    : { href: "/login", label: "Sign in" };

  return (
    // Landing is light-only: the data-theme attribute scopes the light tokens to this subtree.
    <div className="home" data-theme="light">
      <header className="home-header">
        <Link href="/" className="home-brand" aria-label="ATLAS home">
          <AtlasMark size={20} />
          <span>/</span>
          <strong>ATLAS</strong>
        </Link>
        <nav className="home-nav" aria-label="Main">
          <a href="#how">Knowledge</a>
          <a href="#rfcs">Change tracking</a>
          <a href="#skill">Skills</a>
          <Link href="/docs">Docs</Link>
          <Link href="/api/docs">API</Link>
        </nav>
        <div className="home-auth">
          {user && (
            <>
              {user.isPlatformAdmin && <Link href="/admin">Admin</Link>}
              <Link href="/account">{user.name}</Link>
            </>
          )}
          <Link href={primary.href} className="home-btn home-btn--primary">{primary.label}</Link>
        </div>
      </header>

      <main>
        <section className="home-hero">
          <HeroBackdrop />
          <div className="home-hero__copy">
            <h1>All your knowledge.<br />Every change on the&nbsp;record.</h1>
            <p className="home-lede">
              ATLAS is the central place for what your team knows. Agents write wiki pages, plans and RFCs through an API.
              Every edit arrives as a tracked changeset you can review, approve and trace back.
            </p>
            <div className="home-actions">
              <Link href={primary.href} className="home-btn home-btn--primary home-btn--lg">
                {primary.label}<Icon name="arrow" size={16} />
              </Link>
              <a href="#skill" className="home-btn home-btn--lg">Install the skill</a>
            </div>
            <p className="home-note">
              <Icon name="lock" size={13} />
              Sign-in with SENTRA single sign-on. {user ? "Your dashboard is private." : "No passwords stored here."}
            </p>
          </div>

          {/* Sample changeset: shows what a tracked change looks like. Decorative, so hidden from assistive tech. */}
          <div className="home-cs" aria-hidden="true">
            <div className="home-cs__head">
              <span className="home-cs__id">Changeset #142</span>
              <span className="home-cs__pill">In review</span>
            </div>
            <div className="home-cs__file">
              <Icon name="ingest" size={14} />handbook/access-keys.md
            </div>
            <div className="home-cs__diff">
              <span className="home-cs__ctx">## Rotation</span>
              <span className="home-cs__del">Keys expire after 90 days.</span>
              <span className="home-cs__add">Keys expire after 30 days.</span>
              <span className="home-cs__add">Rotate them from Settings, then Keys.</span>
              <span className="home-cs__ctx">Agent keys can never approve.</span>
            </div>
            <div className="home-cs__foot">
              <span><Icon name="api" size={13} />atlas-doc-write · 2 pages</span>
              <span className="home-cs__btns"><b>Request changes</b><b className="is-ok">Approve</b></span>
            </div>
          </div>
        </section>

        <section className="home-band" aria-label="What ATLAS does">
          <div>
            <h2>One source of truth</h2>
            <p>Docs, plans and RFCs live in one workspace your people and your agents both read from.</p>
          </div>
          <div>
            <h2>Every change tracked</h2>
            <p>Each write is an atomic changeset with a diff, an author and a full revision history.</p>
          </div>
          <div>
            <h2>People decide</h2>
            <p>Agents propose. Members approve, reject or ask for changes before anything goes live.</p>
          </div>
        </section>

        <section id="how" className="home-pillar">
          <div className="home-pillar__head">
            <h2>One place for everything your team knows.</h2>
            <p className="home-lede">A wiki that keeps itself current, written by agents and read by people.</p>
            <KnowledgeGraph />
          </div>
          <ul className="home-rows">
            {DOC_POINTS.map((p) => (
              <li key={p.title}>
                <span className="home-rows__icon"><Icon name={p.icon} size={22} /></span>
                <h3>{p.title}</h3>
                <p>{p.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="rfcs" className="home-pillar">
          <div className="home-pillar__head">
            <h2>Every change reviewed and on the record.</h2>
            <p className="home-lede">Plans, RFCs and doc updates are decided per revision, in one place.</p>
            <RevisionTrail />
          </div>
          <ul className="home-rows">
            {REVIEW_POINTS.map((p) => (
              <li key={p.title}>
                <span className="home-rows__icon"><Icon name={p.icon} size={22} /></span>
                <h3>{p.title}</h3>
                <p>{p.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="skill" className="home-section">
          <div className="home-section__head">
            <h2>Install the skill.</h2>
            <p className="home-lede">Four skills give an agent access. Install them once per machine and every project can use them.</p>
          </div>

          <div className="home-ask">
            <h3>Ask your agent</h3>
            <p>Paste this into any coding agent that can run shell commands.</p>
            <div className="home-ask__box">
              <p className="home-ask__prompt">
                Install the ATLAS skills from <span className="home-ask__url">{REPO_URL}</span>: clone it, run{" "}
                <span className="home-ask__nowrap">skills/install.sh --user</span>, then set{" "}
                <span className="home-ask__url">ATLAS_URL={siteUrl}</span> and ask me for my ATLAS key and workspace.
              </p>
              <CopyButton text={installPrompt} className="home-btn home-btn--primary" />
            </div>
            <p className="home-ask__note">
              <Icon name="lock" size={13} />
              <span>The agent will ask for a key. <Link href="/account">Create one in your account</Link>; never paste it into a shared chat.</span>
            </p>
          </div>

          <details className="home-diy">
            <summary>Or install it yourself</summary>
            <ol className="home-steps">
              <li>
                <b>Create a key.</b> A user-level key in your account reaches your workspaces and review projects.
                A workspace or review project key reaches only that one.
              </li>
              <li>
                <b>Run the installer.</b> It links the skills into <code>~/.claude/skills</code>.
                <pre className="home-code">{`git clone ${REPO_URL}.git
cd atlas
skills/install.sh --user`}</pre>
              </li>
              <li>
                <b>Configure and ask your agent.</b>
                <pre className="home-code">{`export ATLAS_URL=${siteUrl} ATLAS_TOKEN=at_... ATLAS_WORKSPACE=<workspace>
"Submit this plan to ATLAS as an RFC."
"Check ATLAS Review for RFC-0003."`}</pre>
              </li>
            </ol>
          </details>

          <table className="home-table">
            <thead><tr><th>Skill</th><th>Use it to</th></tr></thead>
            <tbody>
              {SKILLS.map(([name, use]) => <tr key={name}><td><code>{name}</code></td><td>{use}</td></tr>)}
            </tbody>
          </table>
          <div className="home-actions">
            <a href={SKILL_URL} target="_blank" rel="noreferrer noopener" className="home-btn home-btn--primary">
              View the skills on GitHub<Icon name="arrow" size={16} />
            </a>
            <Link href="/docs/agents" className="home-btn">Agent setup docs</Link>
          </div>
        </section>

        <section className="home-close">
          <ConvergeBackdrop />
          <h2>Bring your team&rsquo;s knowledge into one record.</h2>
          <div className="home-actions">
            <Link href={primary.href} className="home-btn home-btn--primary home-btn--lg">
              {primary.label}<Icon name="arrow" size={16} />
            </Link>
            <Link href="/docs" className="home-btn home-btn--lg">Read the docs</Link>
          </div>
        </section>
      </main>

      <footer className="home-footer">
        <span className="home-brand home-brand--footer">
          <AtlasMark size={16} /><span>/</span><strong>ATLAS</strong>
        </span>
        <span className="home-footer__note">Central knowledge and change tracking. Written by agents, decided by people.</span>
        <nav>
          <Link href="/docs">Docs</Link>
          <Link href="/api/docs">API reference</Link>
          <a href="/api/v1/openapi.json">OpenAPI</a>
        </nav>
      </footer>
    </div>
  );
}
