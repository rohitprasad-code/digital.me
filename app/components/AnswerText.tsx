import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";

const list = { margin: "0.5em 0", paddingLeft: "1.4em" };

// Headings would shout inside a chat bubble, so every level is a bold line.
const Heading = ({ children }: { children?: ReactNode }) => (
  <p style={{ margin: "0.5em 0", fontWeight: 600 }}>{children}</p>
);

const components: Components = {
  // pre-wrap keeps the single line breaks that markdown would join up.
  p: ({ children }) => <p style={{ margin: "0.5em 0", whiteSpace: "pre-wrap" }}>{children}</p>,
  ul: ({ children }) => <ul style={{ ...list, listStyleType: "disc" }}>{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} style={{ ...list, listStyleType: "decimal" }}>
      {children}
    </ol>
  ),
  // The title shows where a link really goes, since its label can say anything.
  a: ({ children, href }) => (
    <a
      href={href}
      title={href}
      target="_blank"
      rel="noopener noreferrer"
      style={{ color: "var(--indigo-11)", textDecoration: "underline" }}
    >
      {children}
    </a>
  ),
  pre: ({ children }) => <pre style={{ margin: "0.5em 0", overflowX: "auto" }}>{children}</pre>,
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
};

/**
 * An answer with its markdown shown as formatting. Raw HTML stays text, unsafe
 * link addresses are dropped, and images are left out: loading one would let
 * text planted in a source send data to another site.
 */
export function AnswerText({ text }: { text: string }) {
  return (
    <div className="answer-text" style={{ overflowWrap: "anywhere" }}>
      <ReactMarkdown components={components} disallowedElements={["img"]}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
