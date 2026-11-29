// Shared pieces of AI Assist that don't depend on the provider: the prompts,
// the "improve it" schema, turning a selection into an attachment, turning
// the reply back into Excalidraw elements, and timeouts. Each provider module
// (gemini.js, grok.js) only translates these to and from its own API.

import {
  convertToExcalidrawElements,
  exportToBlob,
} from "@excalidraw/excalidraw";

import { normalizeReplyText } from "./replyFormat";

export const SYSTEM_INSTRUCTION = [
  "You are AI Assist inside Calidraw, a hand-drawn diagram app built on Excalidraw.",
  "When the user attaches shapes from their canvas, you get a PNG image of them",
  "and a JSON list of the elements (type, position, size, text, colours and arrow",
  "connections). Use both to analyze, explain and suggest improvements to the drawing.",
  "Answer in plain text without Markdown formatting, and keep replies short: they",
  "are shown in a small chat panel on a phone. The one exception: whenever you",
  "write a Mermaid diagram (for example when asked to fix or redraw a diagram as",
  "Mermaid) or any code, put it in a fenced Markdown code block tagged with its",
  "language, like ```mermaid on its own line, then the source, then ``` on its",
  "own line. Never nest that block inside another code block and never escape",
  "the backticks.",
].join(" ");

// "Improve it": the model answers with JSON (structured output) describing the
// improved diagram as a flat list, which we turn into Excalidraw elements.
export const IMPROVE_INSTRUCTION = [
  "Improve the attached diagram: fix layout and alignment, make spacing even,",
  "make labels clear, connect related shapes with arrows, and fill obvious gaps,",
  "while keeping the user's meaning. Return the complete improved diagram, not a",
  "diff. Use the same coordinate space as the input JSON (x/y are the top-left",
  'corner, in pixels). Put text inside shapes with `label`; use type "text" only',
  "for free-standing text. Connect arrows with startId/endId (ids of shapes in",
  "your output). Keep shapes at least 120x60 so labels fit. Colours are optional",
  "hex values. In `explanation`, say briefly in plain text what you changed.",
].join(" ");

/** JSON Schema of the "improve it" reply (lowercase types; Gemini upcases them). */
export const IMPROVE_SCHEMA = {
  type: "object",
  properties: {
    explanation: { type: "string" },
    elements: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          type: {
            type: "string",
            enum: ["rectangle", "ellipse", "diamond", "text", "arrow"],
          },
          x: { type: "number" },
          y: { type: "number" },
          width: { type: "number" },
          height: { type: "number" },
          label: {
            type: "string",
            description: "Text inside a shape or on an arrow",
          },
          text: { type: "string", description: "Only for type text" },
          startId: {
            type: "string",
            description: "Arrows: id of the shape it starts at",
          },
          endId: {
            type: "string",
            description: "Arrows: id of the shape it points to",
          },
          strokeColor: { type: "string" },
          backgroundColor: { type: "string" },
        },
        required: ["id", "type", "x", "y"],
      },
    },
  },
  required: ["explanation", "elements"],
};

/** An error whose message is fit to show in the chat. */
export class AIError extends Error {}

/** How long to wait before giving up. */
const TIMEOUT_MS = { chat: 60_000, improve: 90_000 };

/**
 * Run `request(signal)` with a timeout and the user's cancel signal.
 * A timeout becomes an AIError; a user cancel stays an AbortError.
 */
export async function withTimeout({ providerName, mode, signal }, request) {
  const timeoutMs = TIMEOUT_MS[mode] ?? TIMEOUT_MS.chat;
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel);

  try {
    return await request(controller.signal);
  } catch (error) {
    if (error.name === "AbortError" && timedOut) {
      console.error(`[AI Assist] no answer after ${timeoutMs / 1000}s`);
      throw new AIError(
        `${providerName} didn't answer within ${timeoutMs / 1000} seconds. Try again, or select fewer shapes.`,
      );
    }
    throw error; // includes a cancel by the user
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

/** fetch + JSON, with network failures turned into a readable AIError. */
export async function postJson(url, headers, body, signal, providerName) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new AIError(
      `Couldn't reach ${providerName}. Check your internet connection and try again.`,
    );
  }
  const data = await response.json().catch((error) => {
    if (error.name === "AbortError") throw error;
    return null;
  });
  return { response, data };
}

/** Common HTTP error -> AIError mapping. */
export function httpError(providerName, status, detail) {
  console.error(`[AI Assist] ${providerName} error`, status, detail);
  if (/api key/i.test(detail) || status === 401 || status === 403) {
    return new AIError(
      `${providerName} rejected the API key. Check it with the key button above.`,
    );
  }
  if (status === 429) {
    return new AIError(
      `${providerName}'s rate limit or quota was reached. Wait a moment and try again.`,
    );
  }
  return new AIError(`${providerName} returned an error: ${detail}`);
}

/**
 * Chat messages (as kept by the panel) -> provider-neutral turns
 * `{ role: "user" | "assistant", parts: [{ text } | { imageBase64 }] }`.
 * Failed replies are left out, and neighbouring turns from the same side are
 * merged so the conversation always alternates.
 */
export function toTurns(messages) {
  const turns = messages
    .filter((m) => m.role === "user" || m.status === "done")
    .map((m) => {
      const parts = [];
      const prepared = m.attachment?.prepared;
      if (prepared) {
        parts.push({ imageBase64: prepared.imageBase64 });
        parts.push({
          text: `Selected elements (JSON): ${prepared.elementsJson}`,
        });
      }
      if (m.text) parts.push({ text: m.text });
      if (parts.length === 0) parts.push({ text: "(attachment)" });
      return { role: m.role === "user" ? "user" : "assistant", parts };
    });

  const merged = [];
  for (const turn of turns) {
    const last = merged.at(-1);
    if (last?.role === turn.role) last.parts.push(...turn.parts);
    else merged.push(turn);
  }
  return merged;
}

/** The model's reply text -> { text } or, for "improve", { text, proposal }. */
export function toReply(providerName, text, mode) {
  // Chat replies: repair Mermaid/code fences (a no-op for plain text).
  if (mode !== "improve") return { text: normalizeReplyText(text) };

  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new AIError(
      `${providerName}'s improved diagram couldn't be read. Try again.`,
    );
  }
  const skeleton = toSkeleton(
    Array.isArray(result?.elements) ? result.elements : [],
  );
  if (skeleton.length === 0) {
    throw new AIError(
      `${providerName} didn't return an improved diagram. Try again.`,
    );
  }
  return {
    text: String(result.explanation || "Here's an improved version."),
    proposal: {
      skeleton,
      // Fresh elements just for the preview thumbnail; applying converts again.
      preview: convertToExcalidrawElements(skeleton),
    },
  };
}

const COLOR = /^(#[0-9a-f]{3,8}|transparent)$/i;

/** The model's flat element list -> Excalidraw element skeletons. */
function toSkeleton(items) {
  const shapeIds = new Set(
    items
      .filter((i) => i.type !== "arrow" && i.type !== "text")
      .map((i) => i.id),
  );
  const skeleton = [];
  for (const item of items) {
    const base = {
      id: item.id,
      x: Number(item.x) || 0,
      y: Number(item.y) || 0,
    };
    if (COLOR.test(item.strokeColor ?? "")) base.strokeColor = item.strokeColor;
    if (COLOR.test(item.backgroundColor ?? "")) {
      base.backgroundColor = item.backgroundColor;
      base.fillStyle = "solid";
    }

    if (item.type === "text") {
      const text = item.text || item.label;
      if (text) skeleton.push({ ...base, type: "text", text });
    } else if (item.type === "arrow") {
      const arrow = {
        ...base,
        type: "arrow",
        width: Number(item.width) || 100,
        height: Number(item.height) || 0,
      };
      if (shapeIds.has(item.startId)) arrow.start = { id: item.startId };
      if (shapeIds.has(item.endId)) arrow.end = { id: item.endId };
      if (item.label) arrow.label = { text: item.label };
      skeleton.push(arrow);
    } else if (["rectangle", "ellipse", "diamond"].includes(item.type)) {
      const shape = {
        ...base,
        type: item.type,
        width: Math.max(Number(item.width) || 160, 40),
        height: Math.max(Number(item.height) || 80, 40),
      };
      if (item.label) shape.label = { text: item.label };
      skeleton.push(shape);
    }
  }
  return skeleton;
}

/**
 * Turn a selection into what the model gets: a PNG (white background, so it
 * reads well whatever the app theme) and a compact JSON description of the
 * elements.
 */
export async function prepareAttachment({ elements, files }) {
  const blob = await exportToBlob({
    elements,
    files,
    mimeType: "image/png",
    exportPadding: 16,
    maxWidthOrHeight: 768, // plenty to read a diagram; smaller = faster upload
    appState: { exportBackground: true, viewBackgroundColor: "#ffffff" },
  });
  return {
    imageBase64: await blobToBase64(blob),
    elementsJson: JSON.stringify(elements.map(describeElement)),
  };
}

function describeElement(el) {
  const round = (n) => Math.round(n);
  const out = {
    id: el.id,
    type: el.type,
    x: round(el.x),
    y: round(el.y),
    width: round(el.width),
    height: round(el.height),
  };
  if (el.text) out.text = el.text;
  if (el.containerId) out.insideShape = el.containerId;
  if (el.strokeColor) out.strokeColor = el.strokeColor;
  if (el.backgroundColor && el.backgroundColor !== "transparent") {
    out.backgroundColor = el.backgroundColor;
  }
  if (el.startBinding?.elementId) out.from = el.startBinding.elementId;
  if (el.endBinding?.elementId) out.to = el.endBinding.elementId;
  return out;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
