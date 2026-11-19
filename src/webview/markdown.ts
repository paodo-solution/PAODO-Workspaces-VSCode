// Minimal Markdown for agent replies: fenced code (an unterminated fence renders while streaming), lists,
// paragraphs, `code`, **bold** and _italics_. Text is escaped before any markup is added.
import { esc } from "./text";

export function md(src: string): string {
  let out = "";
  let last = 0;
  const fence = /```[^\n]*\n?([\s\S]*?)(?:```|$)/g;
  for (let m; (m = fence.exec(src)); ) {
    out += blocks(src.slice(last, m.index)) + `<pre><code>${esc(m[1].replace(/\n$/, ""))}</code></pre>`;
    last = fence.lastIndex;
  }
  return out + blocks(src.slice(last));
}

function blocks(text: string): string {
  return text
    .split(/\n{2,}/)
    .filter((b) => b.trim())
    .map((b) => {
      const lines = b.split("\n").filter((l) => l.trim());
      if (lines.every((l) => /^\s*[-*] /.test(l))) {
        return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*] /, ""))}</li>`).join("")}</ul>`;
      }
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    })
    .join("");
}

function inline(s: string): string {
  return esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|\W)_([^_]+)_(?=\W|$)/g, "$1<em>$2</em>");
}
