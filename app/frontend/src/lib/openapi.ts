/** OpenAPI 3.1 description of /api/v1. Served as JSON at /api/v1/openapi.json and rendered at /api/docs. */

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const slugParam = { name: "slug", in: "path", required: true, schema: { type: "string" }, description: "Workspace slug" };
const projectParam = { name: "project", in: "path", required: true, schema: { type: "string" }, description: "Review project slug (separate from workspaces)" };
const err = (description: string) => ({ description, content: { "application/json": { schema: ref("Error") } } });
const ok = (schema: object, description = "OK") => ({ description, content: { "application/json": { schema } } });
const readSec = [{ bearer: [] }, { session: [] }, {}];
const writeSec = [{ bearer: [] }, { session: [] }];

const base = {
  openapi: "3.1.0",
  info: {
    title: "ATLAS API",
    version: "1.0.0",
    description:
      "Write and read ATLAS workspaces. All content writes are changesets. Keys are sent as `Authorization: Bearer at_...`: a workspace key is bound to one workspace, a user-level key reaches every workspace its owner belongs to. " +
      "Anonymous reads work only on public workspaces. Private workspaces answer 404 to callers without access.",
  },
  servers: [{ url: "/api/v1" }],
  components: {
    securitySchemes: {
      bearer: { type: "http", scheme: "bearer", description: "API key (at_...): workspace key or user-level key" },
      session: { type: "apiKey", in: "cookie", name: "atlas_session", description: "Browser session. Writes need a same-origin Origin header." },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" }, details: {} } } },
      },
      Conflict: {
        type: "object",
        properties: {
          seq: { type: "integer" },
          path: { type: "string" },
          group: { type: "string" },
          expected: { type: ["string", "null"] },
          current: { type: ["string", "null"] },
          reason: { type: "string" },
        },
      },
      Workspace: {
        type: "object",
        properties: {
          name: { type: "string" },
          slug: { type: "string" },
          description: { type: "string" },
          visibility: { enum: ["private", "public"] },
          require_review: { type: "boolean" },
          schema_revision: { type: ["string", "null"] },
          index_revision: { type: ["string", "null"] },
          access: { type: "object" },
        },
      },
      TreePage: {
        type: "object",
        properties: {
          path: { type: "string" },
          slug: { type: "string" },
          title: { type: "string" },
          is_index: { type: "boolean" },
          revision_id: { type: "string" },
          number: { type: "integer" },
          updated_at: { type: "string", format: "date-time" },
        },
      },
      Tree: {
        type: "object",
        properties: {
          root: { type: "object", properties: { pages: { type: "array", items: ref("TreePage") } } },
          groups: {
            type: "array",
            items: { type: "object", properties: { slug: { type: "string" }, name: { type: "string" }, description: { type: "string" }, pages: { type: "array", items: ref("TreePage") } } },
          },
        },
      },
      Page: {
        type: "object",
        properties: {
          path: { type: "string" },
          title: { type: "string" },
          revision_id: { type: "string" },
          number: { type: "integer" },
          is_head: { type: "boolean" },
          content: { type: "string" },
          created_at: { type: "string", format: "date-time" },
          updated_at: { type: "string", format: "date-time" },
        },
      },
      History: {
        type: "object",
        properties: {
          path: { type: "string" },
          revisions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                revision_id: { type: "string" },
                number: { type: "integer" },
                path: { type: "string" },
                title: { type: "string" },
                deleted: { type: "boolean" },
                created_at: { type: "string" },
                changeset: { type: "integer" },
                message: { type: "string" },
              },
            },
          },
        },
      },
      Attachment: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          filename: { type: "string" },
          mime: { type: "string" },
          size: { type: "integer" },
          sha256: { type: "string" },
          deduplicated: { type: "boolean" },
          linked: { type: "boolean" },
          url: { type: "string", description: "Raw file URL" },
          markdown: { type: "string", description: "Ready-to-paste link: ![name](att:<id>) for images, [name](att:<id>) otherwise" },
        },
      },
      Op: {
        oneOf: [
          {
            type: "object",
            required: ["op", "path", "content", "base_revision"],
            properties: {
              op: { const: "upsert" },
              path: { type: "string", description: "page, group/page or group/folder/.../page" },
              content: { type: "string", description: "Markdown with optional YAML frontmatter" },
              base_revision: { type: ["string", "null"], description: "Current head revision id; null to create" },
            },
          },
          { type: "object", required: ["op", "path", "base_revision"], properties: { op: { const: "delete" }, path: { type: "string" }, base_revision: { type: "string" } } },
          {
            type: "object",
            required: ["op", "path", "new_path", "base_revision"],
            properties: { op: { const: "move" }, path: { type: "string" }, new_path: { type: "string" }, base_revision: { type: "string" } },
          },
          { type: "object", required: ["op", "group", "name"], properties: { op: { const: "group.create" }, group: { type: "string" }, name: { type: "string" }, description: { type: "string" } } },
          {
            type: "object",
            required: ["op", "group"],
            properties: { op: { const: "group.rename" }, group: { type: "string" }, name: { type: "string" }, description: { type: "string" }, new_group: { type: "string" } },
          },
          { type: "object", required: ["op", "group"], properties: { op: { const: "group.delete" }, group: { type: "string" } } },
        ],
      },
      ChangesetInput: {
        type: "object",
        required: ["message", "ops"],
        properties: { message: { type: "string", maxLength: 1000 }, ops: { type: "array", minItems: 1, maxItems: 500, items: ref("Op") } },
      },
      Changeset: {
        type: "object",
        properties: {
          id: { type: "string" },
          number: { type: "integer" },
          status: { enum: ["pending", "applied", "rejected", "changes_requested"] },
          message: { type: "string" },
          author_type: { enum: ["user", "token", "system"] },
          author: { type: ["string", "null"] },
          created_at: { type: "string" },
          decided_at: { type: ["string", "null"] },
          decision_note: { type: ["string", "null"], description: "Reviewer note for rejected or changes requested" },
          ops: { type: "integer" },
        },
      },
      SubmitResult: {
        type: "object",
        properties: {
          changeset: ref("Changeset"),
          status: { enum: ["published", "pending_review"] },
          revisions: { type: "array", items: { type: "object", properties: { path: { type: "string" }, revision_id: { type: "string" }, number: { type: "integer" } } } },
          replayed: { type: "boolean", description: "true when the Idempotency-Key matched an earlier changeset" },
          review_url: { type: ["string", "null"] },
        },
      },
      FileChange: {
        type: "object",
        properties: {
          seq: { type: "integer" },
          op: { type: "string" },
          kind: { enum: ["added", "modified", "deleted", "moved", "group"] },
          path: { type: ["string", "null"] },
          new_path: { type: ["string", "null"] },
          group: { type: ["string", "null"] },
          old_content: { type: ["string", "null"] },
          new_content: { type: ["string", "null"] },
          base_revision: { type: ["string", "null"] },
          live_revision: { type: ["string", "null"] },
          stale: { type: "boolean" },
          summary: { type: ["string", "null"] },
        },
      },
      ReviewInput: {
        type: "object",
        required: ["task_id", "content"],
        properties: {
          task_id: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,128}$", description: "Your stable id. Same id = whole document replaced as a new revision." },
          content: { type: "string", maxLength: 1048576, description: "Markdown. Raw HTML is not rendered." },
          kind: { enum: ["task", "rfc"], default: "task", description: "A plan is an rfc. Cannot change later." },
          rfc_no: { type: "integer", minimum: 1, description: "Tasks only: reference to an RFC. RFC numbers are allocated by the server." },
        },
      },
      ReviewDecision: {
        type: "object",
        properties: {
          revision: { type: "integer" },
          status: { enum: ["approved", "changes_requested", "rejected"] },
          reason: { type: "string" },
          reviewer: { type: "string" },
          at: { type: "string", format: "date-time" },
        },
      },
      Review: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          url: { type: "string", description: "Review page path for the human" },
          task_id: { type: "string" },
          kind: { enum: ["task", "rfc"] },
          rfc_no: { type: ["integer", "null"] },
          rfc: { type: ["string", "null"], example: "RFC-0007" },
          title: { type: "string" },
          status: { enum: ["submitted", "changes_requested", "approved", "rejected"] },
          current_revision: { type: "integer" },
          approved_revision: { type: ["integer", "null"] },
          approved_is_current: { type: "boolean", description: "True only when the latest revision is the approved one" },
          open_comments: { type: "integer" },
          updated_at: { type: "string", format: "date-time" },
          decision: { anyOf: [ref("ReviewDecision"), { type: "null" }], description: "Latest decision; compare its revision with current_revision" },
          comments: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, revision: { type: "integer" }, body: { type: "string" }, author: { type: "string" }, resolved: { type: "boolean" }, at: { type: "string", format: "date-time" } } } },
          content: { type: "string", description: "Current revision (reads only)" },
          revision_created: { type: "boolean", description: "Submit only: false when the content was identical" },
        },
      },
      AuditEvent: {
        type: "object",
        properties: {
          id: { type: "integer" },
          ts: { type: "string", format: "date-time" },
          actor_type: { enum: ["user", "token", "system"] },
          actor: { type: "string" },
          action: { type: "string" },
          entity_type: { type: "string" },
          entity_id: { type: ["string", "null"] },
          before: {},
          after: {},
          changeset_id: { type: ["string", "null"] },
          ip: { type: ["string", "null"] },
          user_agent: { type: ["string", "null"] },
        },
      },
    },
  },
  paths: {
    "/workspaces": {
      get: {
        summary: "Workspaces this caller can reach",
        description:
          "With a user-level key, returns every workspace its owner belongs to, so one key can work across an account. " +
          "With a workspace key, returns that workspace. With a session cookie, returns the signed-in user's workspaces.",
        security: [{ bearer: [] }, { session: [] }],
        responses: {
          200: ok({
            type: "object",
            properties: {
              workspaces: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    slug: { type: "string" },
                    description: { type: "string" },
                    visibility: { enum: ["private", "public"] },
                    require_review: { type: "boolean" },
                    role: { type: ["string", "null"], enum: ["owner", "admin", "reviewer", "viewer", null] },
                    api_url: { type: "string" },
                    web_url: { type: "string" },
                  },
                },
              },
            },
          }),
          401: err("Authentication required"),
        },
      },
    },
    "/w/{slug}": {
      get: { summary: "Workspace info", parameters: [slugParam], security: readSec, responses: { 200: ok(ref("Workspace")), 404: err("Not found") } },
    },
    "/w/{slug}/tree": {
      get: { summary: "Groups and live pages", parameters: [slugParam], security: readSec, responses: { 200: ok(ref("Tree")), 404: err("Not found") } },
    },
    "/w/{slug}/pages/{path}": {
      get: {
        summary: "Live page, or a past revision with ?revision=",
        parameters: [
          slugParam,
          { name: "path", in: "path", required: true, schema: { type: "string" }, description: "page, group/page or group/folder/.../page" },
          { name: "revision", in: "query", schema: { type: "string" }, description: "Revision id or number" },
        ],
        security: readSec,
        responses: { 200: ok(ref("Page")), 404: err("Not found") },
      },
    },
    "/w/{slug}/pages/{path}/history": {
      get: {
        summary: "Revision history of a page (also ?history=1 on the page URL)",
        parameters: [slugParam, { name: "path", in: "path", required: true, schema: { type: "string" } }],
        security: readSec,
        responses: { 200: ok(ref("History")), 404: err("Not found") },
      },
    },
    "/w/{slug}/search": {
      get: {
        summary: "Full-text search over live pages",
        parameters: [slugParam, { name: "q", in: "query", required: true, schema: { type: "string" } }, { name: "limit", in: "query", schema: { type: "integer", maximum: 50 } }],
        security: readSec,
        responses: {
          200: ok({
            type: "object",
            properties: {
              query: { type: "string" },
              results: { type: "array", items: { type: "object", properties: { path: { type: "string" }, title: { type: "string" }, snippet: { type: "string" }, rank: { type: "number" } } } },
            },
          }),
        },
      },
    },
    "/w/{slug}/attachments": {
      post: {
        summary: "Upload an attachment (stored as is; no extraction)",
        description: "Allowed: png, jpg, jpeg, gif, webp, pdf, docx, doc, xlsx, xls, csv, pptx, md, txt. Max size MAX_UPLOAD_BYTES (default 25 MB). Same file in the same workspace is deduplicated.",
        parameters: [slugParam],
        security: writeSec,
        requestBody: { required: true, content: { "multipart/form-data": { schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } } } } },
        responses: { 201: ok(ref("Attachment"), "Created"), 200: ok(ref("Attachment"), "Already stored (deduplicated)"), 413: err("Too large"), 415: err("Type not allowed or content does not match extension") },
      },
    },
    "/w/{slug}/attachments/{id}": {
      get: {
        summary: "Attachment metadata",
        parameters: [slugParam, { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        security: readSec,
        responses: { 200: ok(ref("Attachment")), 404: err("Not found (unlinked attachments are hidden from anonymous readers)") },
      },
    },
    "/w/{slug}/attachments/{id}/raw": {
      get: {
        summary: "Attachment file",
        description: "Images (png, jpg, gif, webp) are served inline; other types as downloads. nosniff and a restrictive CSP are always set.",
        parameters: [slugParam, { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
        security: readSec,
        responses: { 200: { description: "File bytes" }, 304: { description: "Not modified" }, 404: err("Not found") },
      },
    },
    "/w/{slug}/changesets": {
      get: {
        summary: "List changesets (members and keys only)",
        parameters: [
          slugParam,
          { name: "status", in: "query", schema: { enum: ["pending", "applied", "rejected", "changes_requested"] } },
          { name: "limit", in: "query", schema: { type: "integer", maximum: 200 } },
          { name: "before", in: "query", schema: { type: "integer" }, description: "Return changesets with number lower than this" },
        ],
        security: writeSec,
        responses: { 200: ok({ type: "object", properties: { changesets: { type: "array", items: ref("Changeset") }, next_before: { type: ["integer", "null"] } } }) },
      },
      post: {
        summary: "Submit a changeset",
        description:
          "Atomic: all ops apply or none. When the workspace requires review and the caller is a key, the changeset is stored as pending_review. " +
          "Every page op carries base_revision; a mismatch returns 409 with details. Session writes require role admin or owner.",
        parameters: [slugParam, { name: "Idempotency-Key", in: "header", schema: { type: "string", maxLength: 200 } }],
        security: writeSec,
        requestBody: { required: true, content: { "application/json": { schema: ref("ChangesetInput") } } },
        responses: {
          201: ok(ref("SubmitResult"), "Created (published or pending_review)"),
          200: ok(ref("SubmitResult"), "Replayed (same Idempotency-Key)"),
          400: err("Invalid input"),
          403: err("Scope, group restriction or role"),
          409: { description: "Conflict with current state", content: { "application/json": { schema: { allOf: [ref("Error")], properties: { error: { properties: { details: { type: "array", items: ref("Conflict") } } } } } } } },
        },
      },
    },
    "/w/{slug}/changesets/{number}": {
      get: {
        summary: "Changeset status, review note and per-file diff input",
        parameters: [slugParam, { name: "number", in: "path", required: true, schema: { type: "integer" } }],
        security: writeSec,
        responses: { 200: ok({ type: "object", properties: { changeset: ref("Changeset"), files: { type: "array", items: ref("FileChange") } } }), 404: err("Not found") },
      },
    },
    "/review/projects": {
      get: {
        summary: "Review projects the caller can reach",
        description: "A project key sees its project; a user-level key or session sees every project the user belongs to. Workspace keys get 403.",
        security: writeSec,
        responses: { 200: ok({ type: "object", properties: { projects: { type: "array", items: { type: "object", properties: { slug: { type: "string" }, name: { type: "string" }, role: { type: ["string", "null"], enum: ["owner", "reviewer", "viewer", null] }, waiting: { type: ["integer", "null"] }, web_url: { type: "string" } } } } } }) },
      },
    },
    "/review/{project}/items": {
      get: {
        summary: "List tasks, plans and RFCs submitted for review (members and keys only)",
        description: "Project members, project keys and members' user-level keys only. Workspace keys get 403. Newest first, max 200.",
        parameters: [projectParam, { name: "status", in: "query", schema: { enum: ["submitted", "changes_requested", "approved", "rejected"] } }, { name: "kind", in: "query", schema: { enum: ["task", "rfc"] } }, { name: "rfc_no", in: "query", schema: { type: "integer" }, description: "The RFC and the tasks that reference it" }],
        security: writeSec,
        responses: { 200: ok({ type: "object", properties: { reviews: { type: "array", items: ref("Review") } } }), 404: err("Not found") },
      },
      post: {
        summary: "Submit or revise a task, plan or RFC",
        description:
          "Upsert by task_id. A changed body becomes a new immutable revision and returns the document to submitted. " +
          "Identical content changes nothing, so a retry is safe. task_id 'settings' is reserved. Keys can never approve or reject; only a signed-in reviewer decides in the web app.",
        parameters: [projectParam],
        security: writeSec,
        requestBody: { required: true, content: { "application/json": { schema: ref("ReviewInput") } } },
        responses: { 201: ok(ref("Review"), "Created"), 200: ok(ref("Review"), "Updated or unchanged"), 400: err("Invalid input"), 403: err("Scope, workspace key or role"), 409: err("Concurrent write, retry") },
      },
    },
    "/review/{project}/items/{task_id}": {
      get: {
        summary: "Read a review: status, decision, comments and current content",
        parameters: [projectParam, { name: "task_id", in: "path", required: true, schema: { type: "string" } }, { name: "history", in: "query", schema: { type: "boolean" }, description: "Add every decision" }],
        security: writeSec,
        responses: { 200: ok(ref("Review")), 404: err("Not found") },
      },
    },
    "/review/{project}/rfcs/{number}": {
      get: {
        summary: "Read an RFC by number",
        parameters: [projectParam, { name: "number", in: "path", required: true, schema: { type: "string" }, description: "7, 0007 or RFC-0007" }],
        security: writeSec,
        responses: { 200: ok(ref("Review")), 404: err("Not found") },
      },
    },
    "/w/{slug}/audit": {
      get: {
        summary: "Audit log (members with role reviewer or above, or a key with read scope)",
        parameters: [
          slugParam,
          { name: "actor", in: "query", schema: { type: "string" } },
          { name: "action", in: "query", schema: { type: "string" } },
          { name: "path", in: "query", schema: { type: "string" } },
          { name: "from", in: "query", schema: { type: "string", format: "date-time" } },
          { name: "to", in: "query", schema: { type: "string", format: "date-time" } },
          { name: "format", in: "query", schema: { enum: ["json", "csv"] } },
        ],
        security: writeSec,
        responses: { 200: ok({ type: "object", properties: { events: { type: "array", items: ref("AuditEvent") } } }), 404: err("Not found") },
      },
    },
  },
};

/** Every operation can answer 429 when the rate limit is hit. */
for (const item of Object.values(base.paths) as Record<string, { responses: Record<string, unknown> }>[]) {
  for (const op of Object.values(item)) op.responses[429] ??= err("Rate limited; retry after the Retry-After header (seconds)");
}

export const openapiSpec = base;
