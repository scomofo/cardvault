import { createContext, useContext } from "react";
import { loadData, saveData } from "../lib/storage.js";

export const AutoIdentifyContext = createContext(null);
export const useAutoIdentify = () => useContext(AutoIdentifyContext);
export const providerNames = { openai: "OpenAI", anthropic: "Anthropic", local: "Local OCR only" };

export function identificationPreference(status) {
  const saved = loadData("identification", {});
  const provider = Object.hasOwn(providerNames, saved?.provider)
    ? saved.provider : status?.openai?.configured ? "openai" : status?.anthropic?.configured ? "anthropic" : "local";
  // Consent belongs to a specific provider. A missing key must never reroute photos.
  return { provider, requested: saved?.provider === provider && saved?.requested === true };
}
export function savePreference(provider, requested = false) {
  return saveData("identification", { provider, requested });
}
