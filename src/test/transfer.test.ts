// The tar transfer, as the CLI and the instance write it: files under one `payload` root.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as tar from "tar-stream";
import { pack, unpack } from "../client/transfer";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

async function entries(bytes: Uint8Array): Promise<string[]> {
  const extract = tar.extract();
  const names: string[] = [];
  const done = new Promise<void>((resolve, reject) => {
    extract.on("entry", (header, stream, next) => {
      names.push(`${header.type} ${header.name}`);
      stream.on("end", next);
      stream.resume();
    });
    extract.on("finish", resolve);
    extract.on("error", reject);
  });
  extract.end(Buffer.from(bytes));
  await done;
  return names;
}

test("packs the payload root, each parent folder once and before its files, then unpacks the same files", async () => {
  const files = [
    { path: "skills/review/SKILL.md", content: enc("# review\n") },
    { path: "AGENTS.md", content: enc("agent\n") },
    { path: "skills/review/notes.md", content: enc("") },
  ];
  const bytes = await pack(files);
  assert.deepEqual(await entries(bytes), [
    "directory payload",
    "file payload/AGENTS.md",
    "directory payload/skills",
    "directory payload/skills/review",
    "file payload/skills/review/notes.md",
    "file payload/skills/review/SKILL.md",
  ]);
  const back = await unpack(bytes);
  assert.deepEqual(
    back.map((f) => [f.path, dec(f.content)]).sort(),
    files.map((f) => [f.path, dec(f.content)]).sort(),
  );
});

test("unpacks only files under payload/, whatever else the archive holds", async () => {
  const archive = tar.pack();
  archive.entry({ name: "payload", type: "directory" });
  archive.entry({ name: "payload/a.md" }, "a");
  archive.entry({ name: "outside.md" }, "no");
  archive.entry({ name: "payloadx/b.md" }, "no");
  archive.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of archive) chunks.push(chunk as Buffer);
  const files = await unpack(new Uint8Array(Buffer.concat(chunks)));
  assert.deepEqual(files.map((f) => f.path), ["a.md"]);
});

test("an empty push packs just the payload root", async () => {
  assert.deepEqual(await entries(await pack([])), ["directory payload"]);
});
