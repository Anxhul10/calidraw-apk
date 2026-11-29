// Gemini provider for AI Assist: the REST generateContent endpoint, called
// straight from the page with the user's own API key.
// Docs: https://ai.google.dev/gemini-api/docs/generate-content

import {
  IMPROVE_INSTRUCTION,
  IMPROVE_SCHEMA,
  SYSTEM_INSTRUCTION,
  AIError,
  httpError,
  postJson,
  toReply,
  toTurns,
  withTimeout,
} from "./aiShared";

/** Stable Flash model: quick and cheap, and it reads images. Change here. */
export const GEMINI_MODEL = "gemini-3.6-flash";

const NAME = "Gemini";
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

// Gemini 3 Flash thinks at "medium" by default, which can take tens of seconds.
// Google recommends "low" for fast chat. (If the endpoint ever rejects this
// field, askGemini retries once without it.)
const THINKING_CONFIG = { thinkingLevel: "low" };

/** Gemini's responseSchema wants OpenAPI-style upper-case type names. */
function toGeminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "type" && typeof value === "string")
      out.type = value.toUpperCase();
    else if (key === "properties") {
      out.properties = Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, toGeminiSchema(v)]),
      );
    } else if (key === "items") out.items = toGeminiSchema(value);
    else out[key] = value;
  }
  return out;
}

function toContents(messages) {
  return toTurns(messages).map((turn) => ({
    role: turn.role === "user" ? "user" : "model",
    parts: turn.parts.map((part) =>
      part.imageBase64
        ? { inlineData: { mimeType: "image/png", data: part.imageBase64 } }
        : { text: part.text },
    ),
  }));
}

/**
 * Send the whole conversation. Returns { text }, and for mode "improve" also
 * { proposal: { skeleton, preview } } with the improved diagram.
 * Pass `signal` to let the user cancel; a timeout applies either way.
 */
export async function askGemini({ apiKey, messages, mode = "chat", signal }) {
  const contents = toContents(messages);
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
    contents,
    generationConfig: { thinkingConfig: THINKING_CONFIG },
  };
  if (mode === "improve") {
    contents.at(-1)?.parts.push({ text: IMPROVE_INSTRUCTION });
    body.generationConfig.responseMimeType = "application/json";
    body.generationConfig.responseSchema = toGeminiSchema(IMPROVE_SCHEMA);
  }

  const started = performance.now();
  const requestKb = Math.round(JSON.stringify(body).length / 1024);
  console.log(`[AI Assist] asking ${GEMINI_MODEL} (${mode}, ${requestKb} KB)`);

  return withTimeout({ providerName: NAME, mode, signal }, async (s) => {
    const headers = { "x-goog-api-key": apiKey };
    let { response, data } = await postJson(ENDPOINT, headers, body, s, NAME);

    if (
      response.status === 400 &&
      /thinking/i.test(data?.error?.message ?? "")
    ) {
      console.warn(
        "[AI Assist] thinkingLevel not accepted; retrying without it",
      );
      delete body.generationConfig.thinkingConfig;
      ({ response, data } = await postJson(ENDPOINT, headers, body, s, NAME));
    }

    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    const usage = data?.usageMetadata;
    console.log(
      `[AI Assist] ${GEMINI_MODEL} answered in ${seconds}s` +
        (usage
          ? ` (input ${usage.promptTokenCount ?? "?"}, thinking ${usage.thoughtsTokenCount ?? 0}, output ${usage.candidatesTokenCount ?? "?"} tokens)`
          : ""),
    );

    if (!response.ok) {
      throw httpError(
        NAME,
        response.status,
        data?.error?.message ?? `HTTP ${response.status}`,
      );
    }

    const candidate = data?.candidates?.[0];
    const text = (candidate?.content?.parts ?? [])
      .filter((part) => part.text && !part.thought)
      .map((part) => part.text)
      .join("")
      .trim();

    if (!text) {
      const reason =
        data?.promptFeedback?.blockReason ??
        candidate?.finishReason ??
        "no text";
      throw new AIError(`${NAME} sent no answer (${reason}).`);
    }
    return toReply(NAME, text, mode);
  });
}
