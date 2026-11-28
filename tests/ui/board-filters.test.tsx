// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BoardFilters, useSizeParam } from "@/app/board/BoardFilters";
import { parseSize, withSize } from "@/app/board/filters";
import type { QuestionSize } from "@/lib/types";

function Harness({ initial }: { initial: QuestionSize | null }) {
  const [size, setSize] = useSizeParam(initial);
  return (
    <>
      <BoardFilters value={size} onChange={setSize} />
      <output data-testid="size">{size ?? "all"}</output>
    </>
  );
}

beforeEach(() => window.history.replaceState(null, "", "/board"));
afterEach(cleanup);

describe("board filter helpers", () => {
  it("parses only valid sizes", () => {
    expect(parseSize("practical")).toBe("practical");
    expect(parseSize("world_sized")).toBe("world_sized");
    expect(parseSize("huge")).toBeNull();
    expect(parseSize(null)).toBeNull();
  });
  it("sets and removes ?size= keeping other params and hash", () => {
    expect(withSize("http://x/board?foo=1#c", "everyday")).toBe("/board?foo=1&size=everyday#c");
    expect(withSize("http://x/board?size=everyday&foo=1", null)).toBe("/board?foo=1");
  });
});

describe("BoardFilters URL sync", () => {
  it("clicking a pill updates aria-pressed and the URL", () => {
    render(<Harness initial={null} />);
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Practical" }));
    expect(window.location.search).toBe("?size=practical");
    expect(screen.getByRole("button", { name: "Practical" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(window.location.search).toBe("");
    expect(screen.getByTestId("size").textContent).toBe("all");
  });

  it("starts from the initial size", () => {
    render(<Harness initial="world_sized" />);
    expect(screen.getByRole("button", { name: "World-sized" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("follows back/forward (popstate)", () => {
    render(<Harness initial={null} />);
    act(() => {
      window.history.pushState(null, "", "/board?size=everyday");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByTestId("size").textContent).toBe("everyday");
  });

  it("is keyboard accessible: real buttons in a labelled group, arrow keys move focus", () => {
    render(<Harness initial={null} />);
    const group = screen.getByRole("group", { name: "Filter by size" });
    const all = screen.getByRole("button", { name: "All" });
    all.focus();
    fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Everyday" }));
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "World-sized" }));
    fireEvent.keyDown(group, { key: "Home" });
    expect(document.activeElement).toBe(all);
  });
});
