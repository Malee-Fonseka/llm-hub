import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "@/components/markdown";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = (text: string, finished = true) =>
  render(<Markdown finished={finished}>{text}</Markdown>).container;

describe("model output", () => {
  it("is formatted", () => {
    const page = show("# Title\n\n**bold**\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |");
    expect(screen.getByRole("heading", { name: "Title" })).toBeDefined();
    expect(page.querySelector("strong")?.textContent).toBe("bold");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["1", "2"]);
  });

  it("shows HTML as text", () => {
    const html = '<script>alert(1)</script>\n\n<img src="https://evil.test/x.png" onerror="x()">';
    const page = show(`${html}\n\nHi <b onclick="x()">there</b>`);
    expect(page.querySelector("script, img, b, [onclick], [onerror]")).toBeNull();
    expect(page.textContent).toContain("<script>alert(1)</script>");
    expect(page.textContent).toContain('<b onclick="x()">there</b>');
  });

  it("does not load images", () => {
    const page = show(
      "![a cat](https://img.test/cat.png) and [![logo](https://img.test/l.png)](https://site.test)",
    );
    expect(page.querySelector("img")).toBeNull();
    const links = screen.getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["a cat", "https://img.test/cat.png"],
      ["logo", "https://site.test"],
    ]);
  });

  it("opens links in a new tab, and has none that run code", () => {
    const page = show(
      "[good](https://site.test) [bad](javascript:alert(1)) [data](data:text/html,x) ![img](javascript:x)",
    );
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    expect(page.textContent).toContain("bad data img");
    expect(page.innerHTML).not.toContain("javascript:");
  });

  it("colours code once it is finished, and copies it as written", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const code = 'const a = "<b>";\n  return a;';
    const text = `\`\`\`js\n${code}\n\`\`\``;
    expect(show(text, false).querySelector(".hljs-keyword")).toBeNull();
    cleanup();
    expect(show(text).querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(screen.getByText("js")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(await screen.findByText("Copied")).toBeDefined();
    expect(writeText).toHaveBeenCalledWith(code);
  });

  it("is shown as written when it cannot be formatted", () => {
    // React reports what the boundary caught.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Formatting fails from about 3,000 levels on. Many more only make the test slow.
    const nested = `${">".repeat(10_000)} deep`;
    const { container, rerender } = render(<Markdown finished={false}>{nested}</Markdown>);
    expect(container.textContent).toBe(nested);
    rerender(<Markdown>{`${nested}er`}</Markdown>);
    expect(container.textContent).toBe(`${nested}er`);
    rerender(<Markdown>**short**</Markdown>);
    expect(container.querySelector("strong")?.textContent).toBe("short");
  });

  it("copes with half-written text and unknown languages", () => {
    expect(show("```nosuchlang\nx = 1").querySelector("code")?.textContent).toContain("x = 1");
    cleanup();
    expect(show("**half [link](http", false).textContent).toContain("half");
  });
});
