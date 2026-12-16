import { useMemo, type ReactNode } from "react";

// Adapted from drkshrk's dune2 build. Renders the small markdown subset the
// client setup notes use: headings,
// paragraphs, **bold**, *italic*, `code`, fenced code, lists (one nested
// level), quotes and rules. Builds React elements, never HTML, so the file's
// text cannot inject markup.

type ListItem = { text: string; children: ListItem[]; ordered: boolean };
type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "code"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "rule" }
  | { kind: "list"; ordered: boolean; items: ListItem[] };

const LIST_ITEM = /^(\s*)([-*]|\d+\.)\s+(.*)$/;

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.trimStart().startsWith("```")) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith("```")) code.push(lines[i++]);
      i++;
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push({ kind: "rule" }); i++; continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { blocks.push({ kind: "heading", level: heading[1].length, text: heading[2].trim() }); i++; continue; }
    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) quote.push(lines[i++].replace(/^>\s?/, ""));
      blocks.push({ kind: "quote", text: quote.join(" ") });
      continue;
    }
    const first = LIST_ITEM.exec(line);
    if (first) {
      const ordered = /\d/.test(first[2]);
      const items: ListItem[] = [];
      const baseIndent = first[1].length;
      while (i < lines.length && lines[i].trim()) {
        const m = LIST_ITEM.exec(lines[i]);
        if (m) {
          const item = { text: m[3], children: [], ordered: /\d/.test(m[2]) };
          if (m[1].length > baseIndent && items.length) items[items.length - 1].children.push(item);
          else items.push(item);
        } else if (/^\s+/.test(lines[i]) && items.length) {
          // A continuation line belongs to the last item written.
          const last = items[items.length - 1];
          const target = last.children.length ? last.children[last.children.length - 1] : last;
          target.text += ` ${lines[i].trim()}`;
        } else {
          break;
        }
        i++;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|>|```)/.test(lines[i].trimStart()) && !LIST_ITEM.test(lines[i])
      && !/^\s*(-{3,}|\*{3,})\s*$/.test(lines[i])) {
      paragraph.push(lines[i++].trim());
    }
    blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
  }
  return blocks;
}

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g).filter(Boolean).map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={index}>{inline(part.slice(2, -2))}</strong>;
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={index}>{part.slice(1, -1)}</em>;
    return part;
  });
}

function List({ items, ordered }: { items: ListItem[]; ordered: boolean }) {
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag>
      {items.map((item, index) => (
        <li key={index}>
          {inline(item.text)}
          {item.children.length > 0 && <List items={item.children} ordered={item.children[0].ordered} />}
        </li>
      ))}
    </Tag>
  );
}

export function SetupMarkdown({ markdown }: { markdown: string }) {
  // The tab re-renders while it polls; parse the notes only when they change.
  const blocks = useMemo(() => parseBlocks(markdown), [markdown]);
  return (
    <div className="gm-markdown">
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "heading": {
            // The notes sit inside a card under the section's h4.
            const Tag = block.level <= 1 ? "h5" : "h6";
            return <Tag key={index}>{inline(block.text)}</Tag>;
          }
          case "code": return <pre key={index}><code>{block.text}</code></pre>;
          case "quote": return <blockquote key={index}>{inline(block.text)}</blockquote>;
          case "rule": return <hr key={index} />;
          case "list": return <List key={index} items={block.items} ordered={block.ordered} />;
          default: return <p key={index}>{inline(block.text)}</p>;
        }
      })}
    </div>
  );
}
