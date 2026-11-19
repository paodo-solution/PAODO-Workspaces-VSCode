// The instance's tar transfer format, as the CLI writes it: one virtual `payload` root mapped to the workspace
// root. Pure, in memory: the extension already holds the files it compared.
import { Readable } from "node:stream";
import * as tar from "tar-stream";
import type { FileEntry } from "./types";

export const TRANSFER_MEDIA_TYPE = "application/x-tar";
const PAYLOAD = "payload";

/** The files of a pulled archive, with paths relative to the workspace root. Directories are implied. */
export async function unpack(bytes: Uint8Array): Promise<FileEntry[]> {
  const extract = tar.extract();
  const files: FileEntry[] = [];
  const done = new Promise<void>((resolve, reject) => {
    extract.on("entry", (header, stream, next) => {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk) => void chunks.push(chunk as Buffer));
      stream.on("end", () => {
        const name = header.name.replace(/\/$/, "");
        if (header.type === "file" && name.startsWith(`${PAYLOAD}/`)) {
          files.push({ path: name.slice(PAYLOAD.length + 1), content: new Uint8Array(Buffer.concat(chunks)) });
        }
        next();
      });
      stream.on("error", reject);
      stream.resume();
    });
    extract.on("finish", resolve);
    extract.on("error", reject);
  });
  Readable.from([Buffer.from(bytes)]).pipe(extract);
  await done;
  return files;
}

/** An archive of `files` under `payload/`, each parent directory written before what it holds. */
export async function pack(files: FileEntry[]): Promise<Uint8Array> {
  const archive = tar.pack();
  const chunks: Buffer[] = [];
  archive.on("data", (chunk) => void chunks.push(chunk as Buffer));
  const done = new Promise<void>((resolve, reject) => {
    archive.on("end", resolve);
    archive.on("error", reject);
  });
  const entry = (header: Partial<tar.Header> & { name: string }, content?: Uint8Array) =>
    new Promise<void>((resolve, reject) => {
      const done = (err?: Error | null) => (err ? reject(err) : resolve());
      if (content) archive.entry(header, Buffer.from(content), done);
      else archive.entry(header, done);
    });

  await entry({ name: PAYLOAD, type: "directory", mode: 0o755 });
  const dirs = new Set<string>();
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const parts = f.path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (dirs.has(dir)) continue;
      dirs.add(dir);
      await entry({ name: `${PAYLOAD}/${dir}`, type: "directory", mode: 0o755 });
    }
    await entry({ name: `${PAYLOAD}/${f.path}`, type: "file", mode: 0o644, size: f.content.byteLength }, f.content);
  }
  archive.finalize();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}
