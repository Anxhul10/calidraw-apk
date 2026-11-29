// Grok (xAI) provider for AI Assist: the OpenAI-compatible chat completions
// endpoint, called straight from the page with the user's own API key.
// Docs: https://docs.x.ai/docs/models, https://docs.x.ai/docs/guides/image-understanding

import { createOpenAIChatProvider } from "./openaiChat";

/** xAI's recommended chat model; reads images and does structured output. Change here. */
export const GROK_MODEL = "grok-4.7";

export const askGrok = createOpenAIChatProvider({
  name: "Grok",
  model: GROK_MODEL,
  endpoint: "https://api.x.ai/v1/chat/completions",
  imageDetail: "high",
});
