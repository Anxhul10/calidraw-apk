// Groq provider for AI Assist (Groq's fast inference cloud; not xAI's Grok):
// the OpenAI-compatible chat completions endpoint, called straight from the
// page with the user's own API key.
// Docs: https://console.groq.com/docs/vision, https://console.groq.com/docs/structured-outputs

import { createOpenAIChatProvider } from "./openaiChat";

/**
 * Groq's vision model, which also does json_schema structured output.
 * (It's listed as Preview on https://console.groq.com/docs/models.) Change here.
 */
export const GROQ_MODEL = "qwen/qwen3.8-27b";

export const askGroq = createOpenAIChatProvider({
  name: "Groq",
  model: GROQ_MODEL,
  endpoint: "https://api.groq.com/openai/v1/chat/completions",
  // Qwen on Groq: skip thinking for quick chat replies. Groq also requires a
  // non-"raw" reasoning_format in JSON mode, which "none" sidesteps.
  extraBody: { reasoning_effort: "none" },
  maxImages: 3, // Groq rejects requests with more than 3 images
});
