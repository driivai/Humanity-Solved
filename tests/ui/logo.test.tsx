// @vitest-environment jsdom
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Logo, LogoMark } from "@/components/brand/Logo";

afterEach(cleanup);

describe("Logo", () => {
  it("renders the mark and the two-weight wordmark as one home link", () => {
    const { container } = render(<Logo />);
    const link = screen.getByRole("link", { name: "Project Lucy home" });
    expect(link.getAttribute("href")).toBe("/");
    expect(link.textContent).toBe("projectlucy"); // no gap between the words
    expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.firstChild).toMatchSnapshot();
  });

  it("has a smaller footer size", () => {
    const { container } = render(<Logo size="sm" />);
    expect(container.querySelector("svg")?.getAttribute("width")).toBe("20");
    expect(container.firstChild).toMatchSnapshot();
  });

  it("draws the same shapes as public/brand/logo-mark.svg", () => {
    const { container } = render(<LogoMark />);
    const file = fs.readFileSync("public/brand/logo-mark.svg", "utf8");
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("28");
    for (const el of Array.from(svg.children)) {
      for (const attr of ["d", "fill", "rx", "x", "y", "width", "height", "stroke"]) {
        const v = el.getAttribute(attr);
        if (v !== null) expect(file, `${el.tagName} ${attr}`).toContain(`${attr}="${v}"`);
      }
    }
    expect(svg.children.length).toBe((file.match(/<(rect|path)\b/g) ?? []).length);
  });
});
