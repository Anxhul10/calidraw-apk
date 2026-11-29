// The assistants AI Assist Analyzer can talk to, in the order they are listed.
// Each one has the same contract: ask({ apiKey, messages, mode, signal })
// resolves to { text, proposal? }. Keys are stored per provider (aiKeys.js).

import { askGemini, GEMINI_MODEL } from "./gemini";
import { askGrok, GROK_MODEL } from "./grok";
import { askGroq, GROQ_MODEL } from "./groq";

export const AI_PROVIDERS = [
  {
    id: "gemini",
    name: "Gemini",
    model: GEMINI_MODEL,
    keyUrl: "https://aistudio.google.com/apikey",
    ask: askGemini,
  },
  {
    id: "grok",
    name: "Grok",
    model: GROK_MODEL,
    keyUrl: "https://console.x.ai",
    ask: askGrok,
  },
  {
    id: "groq",
    name: "Groq",
    model: GROQ_MODEL,
    keyUrl: "https://console.groq.com/keys",
    ask: askGroq,
  },
];

const STORAGE_KEY = "calidraw.ai.provider";

export function getProvider(id) {
  return AI_PROVIDERS.find((p) => p.id === id) ?? AI_PROVIDERS[0];
}

/** The provider the user picked last time (Gemini if none). */
export function loadProviderId() {
  try {
    return getProvider(window.localStorage.getItem(STORAGE_KEY)).id;
  } catch {
    return AI_PROVIDERS[0].id;
  }
}

export function saveProviderId(id) {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage unavailable: the choice just isn't remembered.
  }
}
