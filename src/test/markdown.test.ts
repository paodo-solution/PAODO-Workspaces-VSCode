// The webview's Markdown and text helpers: agent output must never become live HTML.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { md } from "../webview/markdown";
import { esc, preview } from "../webview/text";

test("HTML in agent text is escaped, in prose, inline code and fences", () => {
  const out = md('<img src=x onerror="alert(1)"> `<b>` and\n\n```\n<script>alert(1)</script>\n```');
  assert.ok(!/<img|<script|<b>/.test(out), out);
  assert.ok(out.includes("&lt;script&gt;"));
});

test("basic Markdown renders", () => {
  assert.equal(md("**bold** _it_ `code`"), "<p><strong>bold</strong> <em>it</em> <code>code</code></p>");
  assert.equal(md("- a\n- b"), "<ul><li>a</li><li>b</li></ul>");
});

test("an unterminated fence renders while it streams", () => {
  assert.equal(md("```ts\nconst a = 1;"), "<pre><code>const a = 1;</code></pre>");
});

test("esc covers attribute quotes, and preview cuts long text", () => {
  assert.equal(esc(`"'<>&`), "&quot;&#39;&lt;&gt;&amp;");
  assert.equal(preview("a ".repeat(40), 10), "a a a a a...");
});
