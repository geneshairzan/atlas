import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

/** Local blob store under STORAGE_DIR. Keys are content addressed: `ab/cd/<sha256>`. Shared across workspaces. */
export const storageRoot = () => path.resolve(process.env.STORAGE_DIR ?? "./storage");

export const blobKeyFor = (sha: string) => {
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("invalid sha256");
  return `${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`;
};

export function blobPath(key: string): string {
  const root = storageRoot();
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new Error("invalid blob key");
  return full;
}

/** Write once. Existing blob with the same key is kept (same content by construction). */
export async function putBlob(sha: string, bytes: Uint8Array): Promise<string> {
  const key = blobKeyFor(sha);
  const full = blobPath(key);
  try {
    await stat(full);
    return key;
  } catch {
    /* not present */
  }
  await mkdir(path.dirname(full), { recursive: true });
  const tmp = `${full}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, bytes, { mode: 0o640 });
  await rename(tmp, full);
  return key;
}

export const readBlob = (key: string) => readFile(blobPath(key));

export async function deleteBlob(key: string) {
  await rm(blobPath(key), { force: true });
}
