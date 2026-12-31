import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";

/**
 * Reads the text, tables and headings out of a web page. Walks use a list
 * rather than recursion, so a very deeply nested page can't overflow the stack.
 */
type Node = Tree.ChildNode | Tree.Document | Tree.DocumentFragment;
type Element = Tree.Element;

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"];
const NOT_CONTENT = ["script", "style", "noscript", "nav", "footer", "header"];

const isElement = (n: Node): n is Element => "tagName" in n;

function childrenOf(n: Node): Node[] {
  // A <template> keeps its children in a separate fragment.
  if ("content" in n) return n.content.childNodes;
  return "childNodes" in n ? n.childNodes : [];
}

/** Everything below a node, in the order it appears on the page. */
function* below(root: Node): Generator<Node> {
  const stack = [...childrenOf(root)].reverse();
  for (let n = stack.pop(); n; n = stack.pop()) {
    yield n;
    const children = childrenOf(n);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}

function findAll(root: Node, tags: string[]): Element[] {
  const found: Element[] = [];
  for (const n of below(root)) if (isElement(n) && tags.includes(n.tagName)) found.push(n);
  return found;
}

function textOf(root: Node): string {
  let text = "";
  for (const n of below(root)) if (n.nodeName === "#text") text += (n as Tree.TextNode).value;
  return text;
}

/** Swaps an element for plain text, or removes it when there is none. */
function replaceWithText(el: Element, value: string) {
  const parent = el.parentNode;
  const at = parent ? parent.childNodes.indexOf(el) : -1;
  if (!parent || at < 0) return;
  const text: Tree.TextNode[] = value ? [{ nodeName: "#text", value, parentNode: parent }] : [];
  parent.childNodes.splice(at, 1, ...text);
}

const levelOf = (heading: Element) => Number(heading.tagName[1]);

function tableToMarkdown(table: Element): string {
  const rows = findAll(table, ["tr"]).map((tr) =>
    findAll(tr, ["th", "td"]).map((cell) => textOf(cell).trim().replace(/\n/g, " ")),
  );
  const lines = rows.map((cells) => "|" + cells.map((c) => ` ${c} |`).join(""));
  if (rows.length) lines.splice(1, 0, "|" + "---|".repeat(rows[0].length));
  return "\n" + lines.map((l) => l + "\n").join("") + "\n";
}

export interface PageFacts {
  title?: string;
  description?: string;
  headings?: { level: number; text: string }[];
}

export function pageFacts(html: string): PageFacts {
  const page = parse(html);
  const title = findAll(page, ["title"]).map(textOf).join("").trim();
  const attr = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value;
  const meta = findAll(page, ["meta"]).find((el) => attr(el, "name") === "description");
  const description = meta && attr(meta, "content");
  const headings = findAll(page, HEADINGS).map((el) => ({ level: levelOf(el), text: textOf(el).trim() }));
  return {
    ...(title && { title }),
    ...(description && { description }),
    ...(headings.length > 0 && { headings }),
  };
}

/** The page's text, with code blocks, tables and headings written as Markdown. */
export function pageToMarkdown(html: string): string {
  const page = parse(html);
  for (const el of findAll(page, NOT_CONTENT)) replaceWithText(el, "");
  for (const el of findAll(page, ["pre"])) replaceWithText(el, `\n\`\`\`\n${textOf(el).trim()}\n\`\`\`\n`);
  for (const el of findAll(page, ["table"])) replaceWithText(el, tableToMarkdown(el));
  for (const el of findAll(page, HEADINGS)) replaceWithText(el, `\n${"#".repeat(levelOf(el))} ${textOf(el)}\n`);
  return findAll(page, ["body"]).map(textOf).join("").replace(/\n\s*\n/g, "\n\n").trim();
}
