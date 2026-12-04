import type { Metadata } from "next";
import { DocsShell } from "@/components/docs/DocsHeader";
import { BackToTop } from "@/components/reader/BackToTop";
import { openapiSpec } from "@/lib/openapi";
import "@/styles/reader.css";
import "@/styles/apidocs.css";

export const dynamic = "force-static";
export const metadata: Metadata = { title: "API reference", description: "dnotes REST API: endpoints, parameters, request and response schemas." };

/* Loose OpenAPI shapes: the spec is our own literal, so only what the page reads is typed. */
type Schema = {
  $ref?: string; type?: string | string[]; enum?: unknown[]; const?: unknown; format?: string; description?: string;
  properties?: Record<string, Schema>; required?: string[]; items?: Schema; oneOf?: Schema[]; allOf?: Schema[];
  maximum?: number; maxLength?: number; minItems?: number; maxItems?: number;
};
type Param = { name: string; in: string; required?: boolean; schema?: Schema; description?: string };
type Response = { description: string; content?: Record<string, { schema: Schema }> };
type Operation = {
  summary: string; description?: string; parameters?: Param[]; security?: Record<string, unknown>[];
  requestBody?: { required?: boolean; content: Record<string, { schema: Schema }> }; responses: Record<string, Response>;
};

const spec = openapiSpec as unknown as {
  info: { title: string; version: string; description: string };
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema>; securitySchemes: Record<string, { description?: string }> };
};

const SECTIONS: { title: string; match: (p: string) => boolean }[] = [
  { title: "Workspace", match: (p) => p === "/w/{slug}" || p === "/w/{slug}/tree" },
  { title: "Pages", match: (p) => p.startsWith("/w/{slug}/pages") || p === "/w/{slug}/search" },
  { title: "Attachments", match: (p) => p.startsWith("/w/{slug}/attachments") },
  { title: "Changesets", match: (p) => p.startsWith("/w/{slug}/changesets") },
  { title: "Audit", match: (p) => p.startsWith("/w/{slug}/audit") },
];

const METHOD_ORDER = ["get", "post", "put", "patch", "delete"];
const anchor = (method: string, path: string) => `${method}-${path.replace(/[{}]/g, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "")}`;
const refName = (ref: string) => ref.split("/").pop()!;

function ops() {
  const all = Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.entries(item)
      .sort(([a], [b]) => METHOD_ORDER.indexOf(a) - METHOD_ORDER.indexOf(b))
      .map(([method, op]) => ({ path, method, op, id: anchor(method, path) })),
  );
  return SECTIONS.map((s) => ({ ...s, ops: all.filter((o) => s.match(o.path)) })).filter((s) => s.ops.length);
}

/** One-line type label: string, integer | null, Page[], "a" | "b". */
function typeLabel(s: Schema | undefined): React.ReactNode {
  if (!s) return "any";
  if (s.$ref) return <a href={`#schema-${refName(s.$ref)}`}>{refName(s.$ref)}</a>;
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (s.oneOf) return <>one of {s.oneOf.length} shapes</>;
  if (s.allOf) return <>{s.allOf.map((x, i) => <span key={i}>{typeLabel(x)}</span>)}</>;
  const t = Array.isArray(s.type) ? s.type.join(" | ") : s.type;
  if (t === "array") return <>{typeLabel(s.items)}[]</>;
  if (t) return s.format ? `${t} (${s.format})` : t;
  if (s.properties) return "object";
  return "any";
}

function constraints(s: Schema | undefined): string {
  if (!s) return "";
  const out: string[] = [];
  if (s.maximum !== undefined) out.push(`max ${s.maximum}`);
  if (s.maxLength !== undefined) out.push(`max length ${s.maxLength}`);
  if (s.minItems !== undefined) out.push(`min ${s.minItems} items`);
  if (s.maxItems !== undefined) out.push(`max ${s.maxItems} items`);
  return out.join(", ");
}

/** Property table for an object schema; nested inline objects expand one level. */
function Fields({ schema, depth = 0 }: { schema: Schema; depth?: number }) {
  if (schema.$ref) return <p className="dn-api__type">Schema: {typeLabel(schema)}</p>;
  if (schema.oneOf) {
    return (
      <div className="dn-api__oneof">
        {schema.oneOf.map((s, i) => (
          <div key={i}>
            <p className="dn-api__type">Shape {i + 1}{s.properties?.op?.const !== undefined && <> · <code>{String(s.properties.op.const)}</code></>}</p>
            <Fields schema={s} depth={depth + 1} />
          </div>
        ))}
      </div>
    );
  }
  const t = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (t.includes("array") && schema.items) {
    return schema.items.properties ? <><p className="dn-api__type">Array of:</p><Fields schema={schema.items} depth={depth} /></> : <p className="dn-api__type">{typeLabel(schema)}</p>;
  }
  if (!schema.properties) return <p className="dn-api__type">{typeLabel(schema)}</p>;
  const req = new Set(schema.required ?? []);
  return (
    <table className="dn-api__fields">
      <tbody>
        {Object.entries(schema.properties).map(([name, p]) => {
          const nested = depth < 2 && !p.$ref && (p.properties || (p.items && p.items.properties));
          return (
            <tr key={name}>
              <td className="dn-api__name"><code>{name}</code>{req.has(name) && <span className="dn-api__req">required</span>}</td>
              <td>
                <span className="dn-api__type">{typeLabel(p)}</span>
                {constraints(p) && <span className="dn-api__muted"> · {constraints(p)}</span>}
                {p.description && <div className="dn-api__desc">{p.description}</div>}
                {nested && <Fields schema={p.items?.properties ? p.items : p} depth={depth + 1} />}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Params({ params }: { params: Param[] }) {
  return (
    <table className="dn-api__fields">
      <tbody>
        {params.map((p) => (
          <tr key={`${p.in}-${p.name}`}>
            <td className="dn-api__name">
              <code>{p.name}</code>
              <span className="dn-api__in">{p.in}</span>
              {p.required && <span className="dn-api__req">required</span>}
            </td>
            <td>
              <span className="dn-api__type">{typeLabel(p.schema)}</span>
              {constraints(p.schema) && <span className="dn-api__muted"> · {constraints(p.schema)}</span>}
              {p.description && <div className="dn-api__desc">{p.description}</div>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function authLabel(security: Operation["security"]) {
  if (!security) return null;
  const names = security.map((s) => Object.keys(s)[0]);
  const parts = [names.includes("bearer") && "token", names.includes("session") && "session", names.some((n) => n === undefined) && "anonymous on public workspaces"].filter(Boolean);
  return parts.join(", ");
}

function Endpoint({ path, method, op, id }: { path: string; method: string; op: Operation; id: string }) {
  const params = op.parameters ?? [];
  const body = op.requestBody && Object.entries(op.requestBody.content)[0];
  return (
    <section className="dn-api__op" id={id}>
      <h3 className="dn-api__head">
        <span className={`dn-api__method dn-api__method--${method}`}>{method.toUpperCase()}</span>
        <code className="dn-api__path">{path}</code>
        <a className="dn-api__anchor" href={`#${id}`} aria-label="Link to this endpoint">#</a>
      </h3>
      <p className="dn-api__summary">{op.summary}</p>
      {op.description && <p className="dn-api__muted">{op.description}</p>}
      {authLabel(op.security) && <p className="dn-api__auth">Auth: {authLabel(op.security)}</p>}

      {params.length > 0 && (
        <>
          <h4>Parameters</h4>
          <Params params={params} />
        </>
      )}
      {body && (
        <>
          <h4>Request body <span className="dn-api__muted">{body[0]}</span></h4>
          {body[1].schema.$ref && <p className="dn-api__type">{typeLabel(body[1].schema)}</p>}
          <Fields schema={body[1].schema.$ref ? spec.components.schemas[refName(body[1].schema.$ref)] : body[1].schema} />
        </>
      )}
      <h4>Responses</h4>
      <ul className="dn-api__responses">
        {Object.entries(op.responses).map(([code, r]) => {
          const schema = r.content && Object.values(r.content)[0]?.schema;
          return (
            <li key={code}>
              <span className={`dn-api__status dn-api__status--${code[0]}xx`}>{code}</span>
              <span>{r.description}</span>
              {schema && <span className="dn-api__muted"> · {typeLabel(schema.allOf ? schema.allOf[0] : schema)}</span>}
              {schema && !schema.$ref && !schema.allOf && schema.properties && <Fields schema={schema} depth={1} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function ApiDocsPage() {
  const sections = ops();
  const schemas = Object.entries(spec.components.schemas);
  return (
    <DocsShell title="dnotes API" home="/api/docs">
      <div className="dn-reader dn-api">
        <aside className="dn-reader__nav">
          <nav className="dn-nav" aria-label="Endpoints">
            <label className="dn-nav__title" htmlFor="dn-drawer">API reference</label>
            <ul className="dn-nav__list">
              <li className="dn-nav__item"><a href="#overview">Overview</a></li>
              {sections.map((s) => (
                <li key={s.title} className="dn-nav__section is-open">
                  <a className="dn-nav__section-label" href={`#${s.ops[0].id}`}>{s.title}</a>
                  <ul className="dn-nav__list">
                    {s.ops.map((o) => (
                      <li key={o.id} className="dn-nav__item">
                        <a href={`#${o.id}`}><span className={`dn-api__dot dn-api__method--${o.method}`}>{o.method.toUpperCase()}</span> {o.path.replace("/w/{slug}", "") || "/"}</a>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
              <li className="dn-nav__section is-open">
                <a className="dn-nav__section-label" href="#schemas">Schemas</a>
              </li>
            </ul>
          </nav>
        </aside>

        <main className="dn-reader__content">
          <article className="dn-content dn-md">
            <h1 id="overview">{spec.info.title} <span className="dn-api__version">v{spec.info.version}</span></h1>
            <p className="dn-lead">{spec.info.description.replace(/`/g, "")}</p>
            <table>
              <tbody>
                <tr><th>Base URL</th><td><code>/api/v1</code></td></tr>
                <tr><th>Token</th><td><code>Authorization: Bearer dn_…</code> ({spec.components.securitySchemes.bearer?.description})</td></tr>
                <tr><th>Session</th><td>{spec.components.securitySchemes.session?.description}</td></tr>
                <tr><th>Errors</th><td><code>{`{"error": {"code", "message", "details"}}`}</code></td></tr>
                <tr><th>Spec</th><td><a href="/api/v1/openapi.json">/api/v1/openapi.json</a> (OpenAPI 3.1)</td></tr>
                <tr><th>Guide</th><td><a href="/docs/api">API overview</a>, <a href="/docs/agents">Connect an agent</a></td></tr>
              </tbody>
            </table>

            {sections.map((s) => (
              <div key={s.title}>
                <h2>{s.title}</h2>
                {s.ops.map((o) => <Endpoint key={o.id} {...o} />)}
              </div>
            ))}

            <h2 id="schemas">Schemas</h2>
            {schemas.map(([name, s]) => (
              <section key={name} id={`schema-${name}`} className="dn-api__schema">
                <h3><code>{name}</code></h3>
                <Fields schema={s} />
              </section>
            ))}
          </article>
        </main>
        <aside className="dn-reader__toc" />
      </div>
      <BackToTop />
    </DocsShell>
  );
}
