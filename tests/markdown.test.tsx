import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SafeMarkdown, safeUrl } from "@/components/SafeMarkdown";

const render = (md: string) => renderToStaticMarkup(<SafeMarkdown>{md}</SafeMarkdown>);

describe("SafeMarkdown renders the basics", () => {
  it("paragraphs, lists, emphasis, inline and fenced code, links", () => {
    const html = render("Hello **bold** and *it*.\n\n- one\n- two\n\n1. a\n2. b\n\n`x = 1`\n\n```js\nconst a = 1;\n```\n\n[docs](https://example.org/a?b=1)");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>it</em>");
    expect(html).toMatch(/<ul[^>]*>.*<li[^>]*>one<\/li>/s);
    expect(html).toMatch(/<ol[^>]*>/);
    expect(html).toMatch(/<code[^>]*>x = 1<\/code>/);
    expect(html).toMatch(/<pre[^>]*><code[^>]*>const a = 1;\n<\/code><\/pre>/);
    expect(html).toContain('href="https://example.org/a?b=1"');
    expect(html).toContain('rel="nofollow ugc noopener noreferrer"');
    expect(html).toContain("(example.org)");
  });
});

describe("SafeMarkdown XSS safety", () => {
  const payloads: [string, string][] = [
    ["script tag", "<script>alert(1)</script>"],
    ["img onerror", '<img src=x onerror="alert(1)">'],
    ["svg onload", "<svg onload=alert(1)></svg>"],
    ["iframe", '<iframe src="https://evil.example"></iframe>'],
    ["raw anchor with js", '<a href="javascript:alert(1)">click</a>'],
    ["md link javascript:", "[click](javascript:alert(1))"],
    ["md link uppercase", "[click](JAVASCRIPT:alert(1))"],
    ["md link padded", "[click](  javascript:alert(1))"],
    ["md link entity-encoded", "[click](&#106;avascript:alert(1))"],
    ["md link data:", "[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)"],
    ["md link vbscript:", "[click](vbscript:msgbox(1))"],
    ["autolink javascript", "<javascript:alert(1)>"],
    ["reference link", "[click][x]\n\n[x]: javascript:alert(1)"],
    ["markdown image", "![x](https://evil.example/pixel.png)"],
    ["image with js src", "![x](javascript:alert(1))"],
    ["attribute breakout", '[x](https://a.example" onmouseover="alert(1))'],
    ["style tag", "<style>body{display:none}</style>"],
    ["form", '<form action="https://evil.example"><input name=x></form>'],
  ];

  for (const [name, md] of payloads) {
    it(`neutralizes: ${name}`, () => {
      const html = render(md).toLowerCase();
      expect(html).not.toMatch(/<script|<img|<svg|<iframe|<style|<form|<input/);
      expect(html).not.toMatch(/<[^>]+\son[a-z]+=/); // no event-handler attributes on any tag
      expect(html).not.toMatch(/href="(?!https?:\/\/)/); // only http(s) hrefs
      expect(html).not.toMatch(/(href|src)="[^"]*javascript:/);
      expect(html).not.toMatch(/href="[^"]*(data:|vbscript:)/);
    });
  }

  it("escapes HTML inside code blocks instead of rendering it", () => {
    const html = render("```\n<script>alert(1)</script>\n```");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("only allows absolute http(s) URLs", () => {
    expect(safeUrl("https://example.org/x")).toBe("https://example.org/x");
    expect(safeUrl("http://example.org")).toBe("http://example.org/");
    for (const bad of ["javascript:alert(1)", "//evil.example", "/relative", "mailto:a@b.c", "data:text/html,x", " vbscript:x"]) {
      expect(safeUrl(bad)).toBe("");
    }
  });

  it("labels the actual hostname of links, including when credentials resemble another domain", () => {
    const html = render("[docs.python.org](https://docs.python.org@example.org:8443/path)");
    expect(html).toContain("(example.org)");
    expect(html).not.toContain("(docs.python.org)");
  });
});
