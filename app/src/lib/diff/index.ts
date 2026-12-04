/**
 * Pure text diff helpers for the review UI. No server or DB imports.
 * Line diff via `diffArrays`, intra-line word highlights via `diffWordsWithSpace`.
 */
import { diffArrays, diffWordsWithSpace } from "diff";

export type Segment = { text: string; changed: boolean };

export type DiffLine = {
  type: "context" | "add" | "del";
  oldNo: number | null;
  newNo: number | null;
  text: string;
  /** Word-level segments, present only on paired changed lines. */
  segments?: Segment[];
};

export type Hunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: DiffLine[];
};

/** A file diff is a sequence of hunks and collapsed unchanged gaps (in order). */
export type DiffBlock = { kind: "hunk"; hunk: Hunk } | { kind: "gap"; lines: DiffLine[] };

export type FileDiff = {
  blocks: DiffBlock[];
  additions: number;
  deletions: number;
  /** true when old and new are identical. */
  identical: boolean;
};

export type SplitRow = { left: DiffLine | null; right: DiffLine | null };

export type DiffOptions = { context?: number; wordDiffMaxLen?: number };

/** Split text into lines. null/empty -> []. A trailing newline does not create an extra empty line. */
export function splitLines(text: string | null | undefined): string[] {
  if (!text) return [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Flat list of every line (context, del, add) with line numbers. */
export function diffAllLines(oldText: string | null, newText: string | null, opts: DiffOptions = {}): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const changes = diffArrays(a, b);
  const out: DiffLine[] = [];
  let o = 1;
  let n = 1;
  for (const c of changes) {
    for (const text of c.value) {
      if (c.added) out.push({ type: "add", oldNo: null, newNo: n++, text });
      else if (c.removed) out.push({ type: "del", oldNo: o++, newNo: null, text });
      else out.push({ type: "context", oldNo: o++, newNo: n++, text });
    }
  }
  pairWordHighlights(out, opts.wordDiffMaxLen ?? 2000);
  return out;
}

/** For each run of dels followed by adds, pair i-th del with i-th add and attach word segments. */
function pairWordHighlights(lines: DiffLine[], maxLen: number) {
  let i = 0;
  while (i < lines.length) {
    if (lines[i].type !== "del") {
      i++;
      continue;
    }
    const delStart = i;
    while (i < lines.length && lines[i].type === "del") i++;
    const addStart = i;
    while (i < lines.length && lines[i].type === "add") i++;
    const dels = lines.slice(delStart, addStart);
    const adds = lines.slice(addStart, i);
    const pairs = Math.min(dels.length, adds.length);
    for (let k = 0; k < pairs; k++) {
      const seg = wordSegments(dels[k].text, adds[k].text, maxLen);
      if (seg) {
        dels[k].segments = seg.old;
        adds[k].segments = seg.new;
      }
    }
  }
}

/**
 * Word-level segments for a changed line pair. Returns null when lines are too long
 * or too different (highlighting everything adds noise).
 */
export function wordSegments(oldLine: string, newLine: string, maxLen = 2000): { old: Segment[]; new: Segment[] } | null {
  if (oldLine.length > maxLen || newLine.length > maxLen) return null;
  const parts = diffWordsWithSpace(oldLine, newLine);
  const oldSeg: Segment[] = [];
  const newSeg: Segment[] = [];
  let common = 0;
  for (const p of parts) {
    if (p.added) newSeg.push({ text: p.value, changed: true });
    else if (p.removed) oldSeg.push({ text: p.value, changed: true });
    else {
      common += p.value.length;
      oldSeg.push({ text: p.value, changed: false });
      newSeg.push({ text: p.value, changed: false });
    }
  }
  const total = Math.max(oldLine.length, newLine.length);
  if (total > 0 && common / total < 0.3) return null;
  return { old: merge(oldSeg), new: merge(newSeg) };
}

function merge(segs: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && last.changed === s.changed) last.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

/** Unified diff with `context` lines around changes; unchanged regions between hunks become gaps. */
export function fileDiff(oldText: string | null, newText: string | null, opts: DiffOptions = {}): FileDiff {
  const context = opts.context ?? 3;
  const lines = diffAllLines(oldText, newText, opts);
  let additions = 0;
  let deletions = 0;
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, idx) => {
    if (l.type === "context") return;
    if (l.type === "add") additions++;
    else deletions++;
    for (let k = Math.max(0, idx - context); k <= Math.min(lines.length - 1, idx + context); k++) keep[k] = true;
  });

  const blocks: DiffBlock[] = [];
  let idx = 0;
  while (idx < lines.length) {
    const start = idx;
    const inHunk = keep[idx];
    while (idx < lines.length && keep[idx] === inHunk) idx++;
    const slice = lines.slice(start, idx);
    if (inHunk) blocks.push({ kind: "hunk", hunk: makeHunk(slice) });
    else blocks.push({ kind: "gap", lines: slice });
  }
  return { blocks, additions, deletions, identical: additions === 0 && deletions === 0 };
}

function makeHunk(lines: DiffLine[]): Hunk {
  const firstOld = lines.find((l) => l.oldNo !== null)?.oldNo ?? null;
  const firstNew = lines.find((l) => l.newNo !== null)?.newNo ?? null;
  const oldLines = lines.filter((l) => l.type !== "add").length;
  const newLines = lines.filter((l) => l.type !== "del").length;
  // A side with no lines in this hunk (pure add or pure delete file) starts at 0, as in git.
  const oldStart = firstOld ?? 0;
  const newStart = firstNew ?? 0;
  return {
    oldStart,
    oldLines,
    newStart,
    newLines,
    header: `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
    lines,
  };
}

/** Pair lines into side-by-side rows. Context lines appear on both sides; del runs pair with following add runs. */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.type === "context") {
      rows.push({ left: l, right: l });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === "del") dels.push(lines[i++]);
    while (i < lines.length && lines[i].type === "add") adds.push(lines[i++]);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
  }
  return rows;
}

/** Line-based similarity 0..1 (Dice coefficient over common lines). Used to label moves ("R87%"). */
export function similarity(oldText: string | null, newText: string | null): number {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  if (a.length === 0 && b.length === 0) return 1;
  let common = 0;
  for (const c of diffArrays(a, b)) if (!c.added && !c.removed) common += c.value.length;
  return (2 * common) / (a.length + b.length);
}

/** Additions/deletions only, cheaper than fileDiff when blocks are not needed. */
export function diffStats(oldText: string | null, newText: string | null): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const c of diffArrays(splitLines(oldText), splitLines(newText))) {
    if (c.added) additions += c.value.length;
    else if (c.removed) deletions += c.value.length;
  }
  return { additions, deletions };
}
