import { Component, memo, type ReactNode } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { CopyButton } from "@/components/copy-button";
import "./markdown.css";

// Model output is untrusted (SECURITY §9). HTML in it is shown as text: never add `rehype-raw`.
// react-markdown empties addresses other than http(s), mailto and the like.

type Element = NonNullable<ExtraProps["node"]>;
type Child = Element["children"][number];

const textOf = (node: Child): string =>
  node.type === "text"
    ? node.value
    : node.type === "element"
      ? node.children.map(textOf).join("")
      : "";

/** The text of a link: an image in it is only its description, because it is not loaded. */
const imageText = (node: Element | undefined): string | undefined => {
  const image = node?.children.find((c) => c.type === "element" && c.tagName === "img");
  if (image?.type !== "element") return undefined;
  const { alt } = image.properties;
  return typeof alt === "string" && alt !== "" ? alt : "image";
};

const LINK = { target: "_blank", rel: "noopener noreferrer nofollow" } as const;

const components: Components = {
  a: ({ node, href, children }) => {
    const text = imageText(node) ?? children;
    return href === undefined || href === "" ? (
      <span>{text}</span>
    ) : (
      <a href={href} {...LINK}>
        {text}
      </a>
    );
  },
  // Loading an image would tell its server that the chat was read.
  img: ({ src, alt }) => {
    const text = alt === undefined || alt === "" ? "image" : alt;
    return typeof src === "string" && src !== "" ? (
      <a href={src} {...LINK}>
        {text}
      </a>
    ) : (
      <span>{text}</span>
    );
  },
  pre: ({ node, children }) => {
    const code = node?.children.find((c) => c.type === "element");
    const classes = code?.type === "element" ? code.properties.className : undefined;
    const language = (Array.isArray(classes) ? classes : [])
      .map(String)
      .find((name) => name.startsWith("language-"));
    return (
      <div className="overflow-hidden rounded-lg border bg-muted/50">
        <div className="flex items-center justify-between border-b px-3 py-1 text-xs text-muted-foreground">
          <span>{language?.slice("language-".length) ?? "code"}</span>
          <CopyButton
            label="Copy code"
            text={(node === undefined ? "" : textOf(node)).replace(/\n$/, "")}
          />
        </div>
        <pre className="overflow-x-auto p-3 text-sm leading-relaxed">{children}</pre>
      </div>
    );
  },
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
};

const REMARK = [remarkGfm];
const HIGHLIGHT = [rehypeHighlight];

/**
 * Text that cannot be formatted, such as thousands of nested quotes, is shown as it was written: without
 * this, one answer would close the whole chat page every time it is opened.
 */
class PlainOnFailure extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidUpdate(before: { text: string }) {
    // Not for the same answer that got longer: that would fail again with every word.
    if (this.state.failed && !this.props.text.startsWith(before.text)) {
      this.setState({ failed: false });
    }
  }

  override render() {
    return this.state.failed ? (
      <p className="break-words whitespace-pre-wrap">{this.props.text}</p>
    ) : (
      this.props.children
    );
  }
}

/** `finished` false leaves out the colours of code, which take time on every change. */
export const Markdown = memo(function Markdown({
  children,
  finished = true,
}: {
  children: string;
  finished?: boolean;
}) {
  return (
    <div className="markdown">
      <PlainOnFailure text={children}>
        <ReactMarkdown
          remarkPlugins={REMARK}
          rehypePlugins={finished ? HIGHLIGHT : []}
          components={components}
        >
          {children}
        </ReactMarkdown>
      </PlainOnFailure>
    </div>
  );
});
