"use client";
import { useState } from "react";

/** Copies `text` to the clipboard and confirms for two seconds. */
export function CopyButton({ text, className }: { text: string; className?: string }) {
  const [state, setState] = useState<"idle" | "done" | "fail">("idle");
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setState("done");
        } catch {
          setState("fail");
        }
        setTimeout(() => setState("idle"), 2000);
      }}
    >
      <span aria-live="polite">{state === "done" ? "Copied" : state === "fail" ? "Copy failed, select the text" : "Copy"}</span>
    </button>
  );
}
