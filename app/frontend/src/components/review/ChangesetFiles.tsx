"use client";

import { Fragment, useEffect, useState } from "react";
import { splitRows, type DiffLine, type FileDiff, type Segment } from "@/lib/diff";
import type { FileView } from "./data";
import { KIND_LETTER, KIND_TITLE, fileAnchor } from "./labels";

type Mode = "unified" | "split";
const MODE_KEY = "dn-diff-mode";

/** All file diffs of one changeset, with a shared unified / split toggle. */
export function ChangesetFiles({ files, stalePending }: { files: FileView[]; stalePending: boolean }) {
  const [mode, setMode] = useState<Mode>("unified");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(MODE_KEY);
      if (saved === "split" || saved === "unified") setMode(saved);
    } catch {}
  }, []);
  const choose = (m: Mode) => {
    setMode(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {}
  };

  return (
    <div className="dn-cs-files">
      <div className="dn-cs-toolbar">
        <span className="dn-hint">
          {files.length} file{files.length === 1 ? "" : "s"} changed
        </span>
        <div className="dn-seg" role="group" aria-label="Diff layout">
          <button type="button" aria-pressed={mode === "unified"} onClick={() => choose("unified")}>
            Unified
          </button>
          <button type="button" aria-pressed={mode === "split"} onClick={() => choose("split")}>
            Split
          </button>
        </div>
      </div>
      {files.map((f) => (
        <FileBlock key={f.seq} file={f} mode={mode} showStale={stalePending && f.stale} />
      ))}
    </div>
  );
}

function FileBlock({ file, mode, showStale }: { file: FileView; mode: Mode; showStale: boolean }) {
  const [preview, setPreview] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const title =
    file.kind === "group"
      ? `group: ${file.group ?? ""}`
      : file.kind === "moved"
        ? `${file.path} → ${file.newPath}`
        : (file.path ?? "");
  return (
    <section className="dn-file" id={fileAnchor(file.seq)}>
      <header className="dn-file__head">
        <button
          type="button"
          className="dn-file__collapse"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand file" : "Collapse file"}
          onClick={() => setCollapsed((c) => !c)}
        >
          {collapsed ? "▸" : "▾"}
        </button>
        <span className={`dn-kind dn-kind--${file.kind}`} title={KIND_TITLE[file.kind]}>
          {KIND_LETTER[file.kind]}
        </span>
        <code className="dn-file__path">{title}</code>
        {file.similarity !== null && <span className="dn-badge">{Math.round(file.similarity * 100)}% similar</span>}
        {file.diff && (
          <span className="dn-file__stats">
            <span className="dn-add-count">+{file.diff.additions}</span> <span className="dn-del-count">−{file.diff.deletions}</span>
          </span>
        )}
        {file.previewHtml !== null && (
          <button type="button" className="dn-btn dn-btn--sm" aria-pressed={preview} onClick={() => setPreview((p) => !p)}>
            {preview ? "Show diff" : "Rendered preview"}
          </button>
        )}
      </header>
      {!collapsed && (
        <>
          {showStale && (
            <div className="dn-banner dn-banner--warn dn-file__banner">
              The live page changed after this changeset was written. Approving would overwrite newer content: reject it or
              request changes so the agent can re-read and resubmit.
            </div>
          )}
          {file.kind === "group" ? (
            <div className="dn-file__summary">{file.summary ?? "Group change"}</div>
          ) : preview && file.previewHtml !== null ? (
            <div className="dn-file__preview dn-md" dangerouslySetInnerHTML={{ __html: file.previewHtml }} />
          ) : file.diff ? (
            <DiffTable diff={file.diff} mode={mode} />
          ) : null}
        </>
      )}
    </section>
  );
}

function DiffTable({ diff, mode }: { diff: FileDiff; mode: Mode }) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  if (diff.identical && diff.blocks.every((b) => b.kind === "gap")) {
    return <div className="dn-file__summary">No content change.</div>;
  }
  const cols = mode === "split" ? 4 : 3;
  return (
    <div className="dn-diff-scroll">
      <table className={`dn-diff dn-diff--${mode}`}>
        <tbody>
          {diff.blocks.map((b, i) => {
            if (b.kind === "gap") {
              if (open.has(i)) return <Fragment key={i}>{renderLines(b.lines, mode)}</Fragment>;
              return (
                <tr key={i} className="dn-diff__gap">
                  <td colSpan={cols}>
                    <button type="button" onClick={() => setOpen((s) => new Set(s).add(i))}>
                      ↕ Show {b.lines.length} unchanged line{b.lines.length === 1 ? "" : "s"}
                    </button>
                  </td>
                </tr>
              );
            }
            return (
              <Fragment key={i}>
                <tr className="dn-diff__hunk">
                  <td colSpan={cols}>{b.hunk.header}</td>
                </tr>
                {renderLines(b.hunk.lines, mode)}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function renderLines(lines: DiffLine[], mode: Mode) {
  if (mode === "unified") {
    return lines.map((l, i) => (
      <tr key={i} className={`dn-diff__row dn-diff__row--${l.type}`}>
        <td className="dn-diff__num">{l.oldNo ?? ""}</td>
        <td className="dn-diff__num">{l.newNo ?? ""}</td>
        <td className="dn-diff__code">
          <span className="dn-diff__sign">{l.type === "add" ? "+" : l.type === "del" ? "-" : " "}</span>
          <LineText line={l} />
        </td>
      </tr>
    ));
  }
  return splitRows(lines).map((r, i) => (
    <tr key={i} className="dn-diff__row">
      <td className="dn-diff__num">{r.left?.oldNo ?? ""}</td>
      <td className={`dn-diff__code dn-diff__cell--${r.left ? r.left.type : "empty"}`}>{r.left && <LineText line={r.left} />}</td>
      <td className="dn-diff__num">{r.right?.newNo ?? ""}</td>
      <td className={`dn-diff__code dn-diff__cell--${r.right ? r.right.type : "empty"}`}>{r.right && <LineText line={r.right} />}</td>
    </tr>
  ));
}

function LineText({ line }: { line: DiffLine }) {
  if (!line.segments) return <span className="dn-diff__text">{line.text || " "}</span>;
  return (
    <span className="dn-diff__text">
      {line.segments.map((s: Segment, i) =>
        s.changed ? (
          <span key={i} className="dn-diff__word">
            {s.text}
          </span>
        ) : (
          <Fragment key={i}>{s.text}</Fragment>
        ),
      )}
    </span>
  );
}
