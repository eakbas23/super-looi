/**
 * Musti persona + local Dutch stack configuration (preparation only).
 *
 * Wired into the cascaded voice pipeline for the local Dutch stack:
 * Whisper small ASR + Qwen2.5-3B via llama.cpp + system TTS nl-NL
 * (see docs/musti-local-nl.md). Piper is still a later phase.
 */
export const MUSTI_LOCAL_NL_CONFIG = {
  locale: "nl-NL",
  /** Target local ASR: whisper.cpp-style model, Dutch forced. Not bundled. */
  asr: { engine: "whisper", language: "nl", model: "sherpa-onnx-whisper-small-int8" },
  /** Target local LLM: small GGUF via llama.cpp. Not bundled. */
  llm: { engine: "llama.cpp", model: "qwen2.5-3b-instruct-q4_k_m.gguf", contextTokens: 2048 },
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
  "Spraakherkenning schrijft jouw naam soms als 'moestie' of 'moest die'; dat betekent altijd Musti.",
].join("\n");
