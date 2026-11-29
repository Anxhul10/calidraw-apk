// Reply text clean-up and fenced code block parsing for AI Assist replies.
// Replies are plain text, except Mermaid diagrams and code, which come as
// Markdown fenced code blocks (```mermaid ... ```). Models don't always get
// that right, so normalizeReplyText repairs the common mistakes before the
// panel splits the text with splitCodeBlocks.

const FENCE = "```";

// First line of a Mermaid diagram.
const MERMAID_START =
  /^\s*(flowchart|graph)\s+(TB|TD|BT|RL|LR)\b|^\s*(sequenceDiagram|classDiagram(-v2)?|stateDiagram(-v2)?|erDiagram|gantt|pie(\s+title\b.*)?|journey|mindmap|timeline|gitGraph|quadrantChart|requirementDiagram|C4Context|C4Container|C4Component|sankey-beta|xychart-beta|block-beta|packet-beta|architecture-beta|kanban)\s*$/;

// A line that plausibly belongs to a Mermaid diagram body.
const MERMAID_BODY =
  /^\s+\S|-->|---|==>|-\.->|--x|--o|->>|-->>|::|[[\](){}|]|^\s*(end|subgraph|direction|style|classDef|class|click|linkStyle|participant|actor|note|loop|alt|else|opt|par|and|critical|break|rect|activate|deactivate|autonumber|section|title|dateFormat|axisFormat|state|%%)\b/i;

/** Fenced blocks whose body starts like a Mermaid diagram. */
export function looksLikeMermaid(code) {
  const firstLine = code.split("\n").find((line) => line.trim()) ?? "";
  return MERMAID_START.test(firstLine);
}

/**
 * Repair a reply so Mermaid/code comes as proper fenced blocks:
 * - drops <think>…</think> reasoning some models leak into the content
 * - unescapes \`\`\` fences
 * - unwraps a ```markdown (or bare ```) block that only wraps other fences
 * - tags an untagged fence holding a Mermaid diagram as ```mermaid
 * - fences a bare Mermaid diagram written straight into the text
 * Plain replies without code come back unchanged (apart from trimming).
 */
export function normalizeReplyText(text) {
  let out = String(text ?? "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/\\`\\`\\`/g, FENCE)
    .replace(/\\`/g, "`")
    .trim();

  // ```markdown\n ... ```mermaid ... ``` ...\n``` -> the inner content.
  const outer = out.match(/^```(markdown|md|text|)[ \t]*\n([\s\S]*)\n```$/i);
  if (outer && outer[2].includes(FENCE)) out = outer[2].trim();

  if (!out.includes(FENCE)) return fenceBareMermaid(out);

  // Re-emit the blocks, tagging untagged Mermaid fences (and closing an
  // unclosed last one) so the panel knows what they are.
  return splitCodeBlocks(out)
    .map((segment) => {
      if (segment.type === "text") return segment.text;
      const lang =
        segment.lang || (looksLikeMermaid(segment.code) ? "mermaid" : "");
      return `${FENCE}${lang}\n${segment.code}\n${FENCE}`;
    })
    .join("\n\n");
}

/** Wrap an unfenced Mermaid diagram (keyword line + body lines) in a fence. */
function fenceBareMermaid(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => MERMAID_START.test(line));
  if (start === -1) return text;

  let end = start; // last line of the diagram
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue; // blank lines may sit inside a diagram
    if (!MERMAID_BODY.test(line)) break;
    end = i;
  }
  if (end === start) return text; // just a keyword in a sentence

  const before = lines.slice(0, start).join("\n").trimEnd();
  const diagram = lines
    .slice(start, end + 1)
    .join("\n")
    .replace(/\s+$/, "");
  const after = lines
    .slice(end + 1)
    .join("\n")
    .trim();
  return [before, `${FENCE}mermaid\n${diagram}\n${FENCE}`, after]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Split reply text into `{ type: "text", text }` and
 * `{ type: "code", lang, code }` segments. An unclosed fence at the end
 * still counts as a code block.
 */
export function splitCodeBlocks(text) {
  const segments = [];
  const fence =
    /^```[ \t]*([\w+#.-]*)[^\n]*\n([\s\S]*?)(?:^```[ \t]*$|(?![\s\S]))/gm;
  let last = 0;
  for (const match of String(text ?? "").matchAll(fence)) {
    const before = text.slice(last, match.index).replace(/^\n+|\n+$/g, "");
    if (before.trim()) segments.push({ type: "text", text: before });
    segments.push({
      type: "code",
      lang: match[1].toLowerCase(),
      code: match[2].replace(/\n$/, ""),
    });
    last = match.index + match[0].length;
  }
  const rest = String(text ?? "")
    .slice(last)
    .replace(/^\n+/, "");
  if (rest.trim()) segments.push({ type: "text", text: rest });
  return segments;
}

/**
 * Raw Mermaid source in pasted text, or null. Handles a ```mermaid block
 * (or an untagged block that reads as Mermaid), and a bare diagram with
 * prose around it, e.g. a whole AI reply copied by selecting its text.
 * Text that is only a diagram comes back as is, which Excalidraw handles.
 */
export function extractMermaid(text) {
  const block = splitCodeBlocks(normalizeReplyText(text)).find(
    (segment) =>
      segment.type === "code" &&
      (segment.lang === "mermaid" ||
        (!segment.lang && looksLikeMermaid(segment.code))),
  );
  return block ? block.code : null;
}
