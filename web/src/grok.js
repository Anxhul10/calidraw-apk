// Grok (xAI) provider for AI Assist: the OpenAI-compatible chat completions
// endpoint, called straight from the page with the user's own API key.
// Docs: https://docs.x.ai/docs/models, https://docs.x.ai/docs/guides/image-understanding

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

/** xAI's recommended chat model; reads images and does structured output. Change here. */
export const GROK_MODEL = "grok-4.7";

const NAME = "Grok";
const ENDPOINT = "https://api.x.ai/v1/chat/completions";

function toChatMessages(messages) {
  return [
    { role: "system", content: SYSTEM_INSTRUCTION },
    ...toTurns(messages).map((turn) => {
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
                  detail: "high",
                },
              }
            : { type: "text", text: part.text },
        ),
      };
    }),
  ];
}

/**
 * Send the whole conversation. Same contract as askGemini: returns { text },
 * and for mode "improve" also { proposal }.
 */
export async function askGrok({ apiKey, messages, mode = "chat", signal }) {
  const chat = toChatMessages(messages);
  const body = { model: GROK_MODEL, messages: chat };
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
  console.log(`[AI Assist] asking ${GROK_MODEL} (${mode}, ${requestKb} KB)`);

  return withTimeout({ providerName: NAME, mode, signal }, async (s) => {
    const headers = { Authorization: `Bearer ${apiKey}` };
    const { response, data } = await postJson(ENDPOINT, headers, body, s, NAME);

    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    const usage = data?.usage;
    console.log(
      `[AI Assist] ${GROK_MODEL} answered in ${seconds}s` +
        (usage
          ? ` (input ${usage.prompt_tokens ?? "?"}, reasoning ${usage.completion_tokens_details?.reasoning_tokens ?? 0}, output ${usage.completion_tokens ?? "?"} tokens)`
          : ""),
    );

    if (!response.ok) {
      const detail =
        data?.error?.message ??
        (typeof data?.error === "string" ? data.error : null) ??
        `HTTP ${response.status}`;
      throw httpError(NAME, response.status, detail);
    }

    const choice = data?.choices?.[0];
    const text = String(choice?.message?.content ?? "").trim();
    if (!text) {
      const reason =
        choice?.message?.refusal ?? choice?.finish_reason ?? "no text";
      throw new AIError(`${NAME} sent no answer (${reason}).`);
    }
    return toReply(NAME, text, mode);
  });
}
