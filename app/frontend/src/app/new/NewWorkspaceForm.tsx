"use client";

import { useState } from "react";
import { ActionForm } from "../admin/_components/ActionForm";
import { createWorkspaceAction } from "./actions";

/** Client copy of lib/slug.ts slugify (that module is shared with the server; keep in sync). */
function slugify(input: string, maxLen = 40) {
  return input.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, maxLen).replace(/-+$/g, "");
}

export function NewWorkspaceForm({ origin }: { origin: string }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [edited, setEdited] = useState(false);
  const [visibility, setVisibility] = useState("private");
  const shownSlug = edited ? slug : slugify(name);

  return (
    <ActionForm action={createWorkspaceAction} submitLabel="Create workspace">
      <div className="dn-field">
        <label htmlFor="name">Name</label>
        <input id="name" name="name" required maxLength={80} className="dn-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      <div className="dn-field">
        <label htmlFor="slug">Slug</label>
        <input id="slug" name="slug" required minLength={3} maxLength={40} pattern="[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?" className="dn-input"
          value={shownSlug} onChange={(e) => { setEdited(true); setSlug(e.target.value.toLowerCase()); }} />
        <span className="dn-hint">
          URL: {origin}/<strong>{shownSlug || "your-slug"}</strong>
          {edited && <> · <button type="button" className="dn-linkbtn" onClick={() => setEdited(false)}>derive from name</button></>}
        </span>
      </div>
      <div className="dn-field">
        <label htmlFor="description">Description <span className="dn-muted">(optional)</span></label>
        <textarea id="description" name="description" maxLength={500} rows={2} className="dn-textarea" />
      </div>
      <fieldset className="dn-field" style={{ border: 0, padding: 0 }}>
        <label>Visibility</label>
        <div className="dn-radio-row">
          <label className="dn-check"><input type="radio" name="visibility" value="private" checked={visibility === "private"} onChange={() => setVisibility("private")} />
            <span><strong>Private</strong><br /><span className="dn-hint">Only members can read.</span></span></label>
          <label className="dn-check"><input type="radio" name="visibility" value="public" checked={visibility === "public"} onChange={() => setVisibility("public")} />
            <span><strong>Public</strong><br /><span className="dn-hint">Anyone with the link can read.</span></span></label>
        </div>
      </fieldset>
      <p className="dn-hint">Review of API writes is on by default. Change it later in settings.</p>
    </ActionForm>
  );
}
