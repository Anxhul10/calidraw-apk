// Shared client for providers with an OpenAI-compatible chat completions API
// (Grok, Groq). Each provider module passes its endpoint, model and quirks.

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

/**
 * Chat messages -> OpenAI-style `messages`. With `maxImages`, only the most
 * recent images are sent; older ones are replaced by a short note (their
 * element JSON is still there).
 */
function toChatMessages(messages, { maxImages, imageDetail }) {
  const turns = toTurns(messages);
  let imagesLeft = maxImages ?? Infinity;
  // Walk backwards so the newest images are the ones kept.
  for (let t = turns.length - 1; t >= 0; t--) {
    const parts = turns[t].parts;
    for (let p = parts.length - 1; p >= 0; p--) {
      if (!parts[p].imageBase64) continue;
      if (imagesLeft > 0) imagesLeft--;
      else parts[p] = { text: "(Earlier image of the selection omitted.)" };
    }
  }

  return [
    { role: "system", content: SYSTEM_INSTRUCTION },
    ...turns.map((turn) => {
      // Assistant turns are plain text; user turns may carry the image.
      if (turn.role === "assistant") {
        return {
          role: "assistant",
          content: turn.parts.map((p) => p.text ?? "").join("\n\n"),
        };
      }
      return {
        role: "user",
        content: turn.parts.map((part) =>
          part.imageBase64
            ? {
                type: "image_url",
                image_url: {
                  url: `data:image/png;base64,${part.imageBase64}`,
                  ...(imageDetail ? { detail: imageDetail } : {}),
                },
              }
            : { type: "text", text: part.text },
        ),
      };
    }),
  ];
}

/**
 * Make an `ask` function with the same contract as askGemini: it resolves to
 * { text }, and for mode "improve" also { proposal }.
 *
 * Options: name, model, endpoint, `extraBody` (merged into every request),
 * `maxImages` and `imageDetail`.
 */
export function createOpenAIChatProvider({
  name,
  model,
  endpoint,
  extraBody = {},
  maxImages,
  imageDetail,
}) {
  return async function ask({ apiKey, messages, mode = "chat", signal }) {
    const chat = toChatMessages(messages, { maxImages, imageDetail });
    const body = { model, messages: chat, ...extraBody };
    if (mode === "improve") {
      const last = chat.at(-1);
      if (last?.role === "user") {
        last.content.push({ type: "text", text: IMPROVE_INSTRUCTION });
      }
      body.response_format = {
        type: "json_schema",
        json_schema: { name: "improved_diagram", schema: IMPROVE_SCHEMA },
      };
    }

    const started = performance.now();
    const requestKb = Math.round(JSON.stringify(body).length / 1024);
    console.log(`[AI Assist] asking ${model} (${mode}, ${requestKb} KB)`);

    return withTimeout({ providerName: name, mode, signal }, async (s) => {
      const headers = { Authorization: `Bearer ${apiKey}` };
      const { response, data } = await postJson(
        endpoint,
        headers,
        body,
        s,
        name,
      );

      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      const usage = data?.usage;
      console.log(
        `[AI Assist] ${model} answered in ${seconds}s` +
          (usage
            ? ` (input ${usage.prompt_tokens ?? "?"}, reasoning ${usage.completion_tokens_details?.reasoning_tokens ?? 0}, output ${usage.completion_tokens ?? "?"} tokens)`
            : ""),
      );

      if (!response.ok) {
        const detail =
          data?.error?.message ??
          (typeof data?.error === "string" ? data.error : null) ??
          `HTTP ${response.status}`;
        throw httpError(name, response.status, detail);
      }

      const choice = data?.choices?.[0];
      const text = String(choice?.message?.content ?? "").trim();
      if (!text) {
        const reason =
          choice?.message?.refusal ?? choice?.finish_reason ?? "no text";
        throw new AIError(`${name} sent no answer (${reason}).`);
      }
      return toReply(name, text, mode);
    });
  };
}
