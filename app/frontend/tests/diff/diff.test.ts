import { describe, expect, it } from "vitest";
import { diffAllLines, diffStats, fileDiff, similarity, splitLines, splitRows, wordSegments } from "../../src/lib/diff";

const lines = (n: number, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n";

describe("splitLines", () => {
  it("handles null, empty and trailing newline", () => {
    expect(splitLines(null)).toEqual([]);
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\r\nb")).toEqual(["a", "b"]);
  });
});

describe("fileDiff", () => {
  it("marks identical content", () => {
    const d = fileDiff("a\nb\n", "a\nb\n");
    expect(d.identical).toBe(true);
    expect(d.additions).toBe(0);
    expect(d.blocks.every((b) => b.kind === "gap")).toBe(true);
  });

  it("new file: all lines added, old start 0", () => {
    const d = fileDiff(null, "x\ny\n");
    expect(d.additions).toBe(2);
    expect(d.deletions).toBe(0);
    expect(d.blocks).toHaveLength(1);
    const b = d.blocks[0];
    expect(b.kind).toBe("hunk");
    if (b.kind === "hunk") expect(b.hunk.header).toBe("@@ -0,0 +1,2 @@");
  });

  it("deleted file: all lines removed", () => {
    const d = fileDiff("x\ny\n", null);
    expect(d.deletions).toBe(2);
    expect(d.additions).toBe(0);
  });

  it("keeps 3 lines of context and collapses the rest into gaps", () => {
    const old = lines(20);
    const neu = old.replace("line 10\n", "line ten\n");
    const d = fileDiff(old, neu);
    expect(d.additions).toBe(1);
    expect(d.deletions).toBe(1);
    expect(d.blocks.map((b) => b.kind)).toEqual(["gap", "hunk", "gap"]);
    const hunk = d.blocks[1].kind === "hunk" ? d.blocks[1].hunk : null;
    expect(hunk?.oldStart).toBe(7);
    expect(hunk?.oldLines).toBe(7);
    expect(hunk?.newLines).toBe(7);
    expect(hunk?.header).toBe("@@ -7,7 +7,7 @@");
    const gap = d.blocks[0];
    if (gap.kind === "gap") expect(gap.lines).toHaveLength(6);
  });

  it("merges nearby changes into one hunk and splits distant ones", () => {
    const old = lines(40);
    const near = old.replace("line 10\n", "X\n").replace("line 14\n", "Y\n");
    expect(fileDiff(old, near).blocks.filter((b) => b.kind === "hunk")).toHaveLength(1);
    const far = old.replace("line 5\n", "X\n").replace("line 30\n", "Y\n");
    expect(fileDiff(old, far).blocks.filter((b) => b.kind === "hunk")).toHaveLength(2);
  });

  it("line numbers are continuous on both sides", () => {
    const all = diffAllLines("a\nb\nc\n", "a\nB\nc\nd\n");
    expect(all.map((l) => [l.type, l.oldNo, l.newNo])).toEqual([
      ["context", 1, 1],
      ["del", 2, null],
      ["add", null, 2],
      ["context", 3, 3],
      ["add", null, 4],
    ]);
  });

  it("shows frontmatter changes like any other line", () => {
    const d = fileDiff("---\ntitle: A\n---\nbody\n", "---\ntitle: B\n---\nbody\n");
    expect(d.additions).toBe(1);
    expect(d.deletions).toBe(1);
  });
});

describe("word highlights", () => {
  it("pairs changed lines and marks changed words", () => {
    const all = diffAllLines("The quick brown fox\n", "The quick red fox\n");
    const del = all.find((l) => l.type === "del")!;
    const add = all.find((l) => l.type === "add")!;
    expect(del.segments?.filter((s) => s.changed).map((s) => s.text.trim())).toEqual(["brown"]);
    expect(add.segments?.filter((s) => s.changed).map((s) => s.text.trim())).toEqual(["red"]);
  });

  it("skips highlights for unrelated lines", () => {
    expect(wordSegments("alpha beta gamma", "one two three four")).toBeNull();
  });
});

describe("splitRows", () => {
  it("pairs dels with adds and pads uneven runs", () => {
    const rows = splitRows(diffAllLines("a\nb\nc\nz\n", "a\nB\nz\n"));
    expect(rows.map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
      ["a", "a"],
      ["b", "B"],
      ["c", null],
      ["z", "z"],
    ]);
  });
});

describe("similarity and stats", () => {
  it("scores moves", () => {
    expect(similarity("a\nb\n", "a\nb\n")).toBe(1);
    expect(similarity("a\nb\nc\nd\n", "a\nb\nc\nX\n")).toBe(0.75);
    expect(similarity("a\n", "b\n")).toBe(0);
    expect(similarity(null, null)).toBe(1);
  });

  it("counts additions and deletions", () => {
    expect(diffStats("a\nb\n", "a\nc\nd\n")).toEqual({ additions: 2, deletions: 1 });
  });
});
