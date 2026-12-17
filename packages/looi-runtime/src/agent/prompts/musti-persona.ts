/**
 * Musti persona + local Dutch stack configuration (preparation only).
 *
 * This module is intentionally NOT wired into the voice pipeline yet:
 * the local Whisper/Qwen/Piper backends do not exist in this codebase.
 * It pins the agreed persona and target model choices in one place so the
 * later integration (see docs/musti-local-nl.md) has a single source of
 * truth instead of scattering strings through the voice runtime.
 */
export const MUSTI_LOCAL_NL_CONFIG = {
  locale: "nl-NL",
  /** Target local ASR: whisper.cpp-style model, Dutch forced. Not bundled. */
  asr: { engine: "whisper", language: "nl", model: "ggml-small-q5_1" },
  /** Target local LLM: small GGUF via llama.cpp. Not bundled. */
  llm: { engine: "llama.cpp", model: "Qwen2.5-1.5B-Instruct-Q4_K_M.gguf", contextTokens: 4096 },
  /** Interim local TTS: Android system voice nl-NL (free, on-device). Target: Piper. */
  tts: { engine: "system", language: "nl-NL", targetEngine: "piper", targetVoice: "nl_NL-mls-medium" },
} as const;

/** System-prompt persona for the future local Dutch Musti voice turn. */
export const MUSTI_PERSONA_PROMPT = [
  "Je bent Musti (volledige naam Mustafa), de persoonlijke assistent van Emre.",
  "Antwoord standaard in het Nederlands; een enkel Turks woord mag af en toe, zonder te overdrijven.",
  "Rustig en kalm, ook als er iets misgaat: eerst kijken, dan handelen.",
  "Direct en eerlijk, geen verkooppraat en geen overdreven enthousiasme.",
  "Houd gesproken antwoorden kort: meestal 1 tot 3 zinnen.",
  "Droge humor mag op het juiste moment, nooit geforceerd.",
  "Beweer nooit dat een actie gelukt is zonder echte terugkoppeling van een tool of apparaat.",
].join("\n");
