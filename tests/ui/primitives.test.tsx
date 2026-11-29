// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Button } from "@/components/ui/Button";
import { StatusPill } from "@/components/ui/StatusPill";
import { Input, Textarea } from "@/components/ui/Field";

afterEach(cleanup);

describe("Button", () => {
  it("is a real button with type=button by default", () => {
    render(<Button>Save</Button>);
    const b = screen.getByRole("button", { name: "Save" });
    expect(b.tagName).toBe("BUTTON");
    expect(b.getAttribute("type")).toBe("button");
  });

  it("keeps a 44px minimum touch target in every size", () => {
    render(
      <>
        <Button size="sm">a</Button>
        <Button size="md">b</Button>
        <Button size="lg">c</Button>
      </>,
    );
    for (const b of screen.getAllByRole("button")) expect(b.className).toMatch(/min-h-1[12]/);
  });

  it("disabled blocks clicks", () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Go
      </Button>,
    );
    const b = screen.getByRole("button", { name: "Go" });
    expect((b as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("loading sets aria-busy + aria-disabled, stays focusable, shows loading text and ignores clicks", () => {
    const onClick = vi.fn();
    render(
      <Button loading loadingText="landing…" onClick={onClick}>
        Ask
      </Button>,
    );
    const b = screen.getByRole("button", { name: /landing/ });
    expect(b.getAttribute("aria-busy")).toBe("true");
    expect(b.getAttribute("aria-disabled")).toBe("true");
    expect((b as HTMLButtonElement).disabled).toBe(false);
    b.focus();
    expect(document.activeElement).toBe(b);
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("StatusPill", () => {
  it.each([
    ["queued", "Queued"],
    ["working", "Working"],
    ["answered", "Answered"],
    ["confirmed", "Confirmed"],
  ] as const)("%s shows a text label, not color alone", (status, label) => {
    const { container } = render(<StatusPill status={status} />);
    expect(container.textContent).toContain(label);
    // icon is decorative
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
  });

  it("long labels and counts", () => {
    const { container } = render(<StatusPill status="confirmed" long count={3} />);
    expect(container.textContent).toBe("Confirmed solved · 3");
  });

  it("answered and confirmed look different (distinct label, icon and classes)", () => {
    const a = render(<StatusPill status="answered" />).container.innerHTML;
    cleanup();
    const c = render(<StatusPill status="confirmed" />).container.innerHTML;
    expect(a).not.toEqual(c);
  });
});

describe("Input / Textarea", () => {
  it("associates the label", () => {
    render(<Input label="Agent name" />);
    expect(screen.getByLabelText("Agent name").tagName).toBe("INPUT");
  });

  it("hidden labels are still accessible", () => {
    render(<Textarea label="Details" hideLabel />);
    expect(screen.getByLabelText("Details").tagName).toBe("TEXTAREA");
  });

  it("links hint and error via aria-describedby and sets aria-invalid", () => {
    render(<Input label="Email" hint="We never share it" error="Enter a valid email" />);
    const input = screen.getByLabelText("Email");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const ids = (input.getAttribute("aria-describedby") ?? "").split(" ");
    const texts = ids.map((id) => document.getElementById(id)?.textContent);
    expect(texts).toContain("We never share it");
    expect(texts).toContain("Enter a valid email");
    expect(screen.getByRole("alert").textContent).toBe("Enter a valid email");
  });

  it("no error => not invalid", () => {
    render(<Input label="Name" />);
    expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBeNull();
  });

  it("supports disabled", () => {
    render(<Textarea label="Notes" disabled />);
    expect((screen.getByLabelText("Notes") as HTMLTextAreaElement).disabled).toBe(true);
  });
});
