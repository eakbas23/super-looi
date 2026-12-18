import assert from "node:assert/strict";
import { test } from "node:test";
import type { Vault } from "../runtime/vault.js";
import { VoiceCredentialStore } from "../runtime/voice/credentials.js";
import { resolveTtsLanguage, TtsBackend } from "../runtime/voice/cascaded/tts.js";
import type { VoiceAudioPort } from "../runtime/voice/types.js";

function makeVault(initial: Record<string, string> = {}): Vault {
  const slots = new Map<string, string>(Object.entries(initial));
  return {
    get: (k) => slots.get(k) ?? "",
    set: (k, v) => { slots.set(k, v); },
    remove: (k) => { slots.delete(k); },
  };
}

test("Musti NL: ttsLanguage nl-NL persists, validates, and wins over conversation language", () => {
  const vault = makeVault();
  const store = new VoiceCredentialStore(vault);
  assert.equal(store.cascadedConfig.ttsLanguage, "");
  assert.equal(resolveTtsLanguage(store.cascadedConfig, "en-US"), "en-US");

  store.setCascadedConfig({ ttsSource: "system", ttsLanguage: "nl-NL" });
  assert.equal(store.cascadedConfig.ttsSource, "system");
  assert.equal(store.cascadedConfig.ttsLanguage, "nl-NL");
  assert.equal(store.cascadedSnapshot().ttsLanguage, "nl-NL");
  // Explicit nl-NL must not be silently treated as zh-CN/en-US.
  assert.equal(resolveTtsLanguage(store.cascadedConfig, "zh-CN"), "nl-NL");
  assert.equal(resolveTtsLanguage(store.cascadedConfig, "en-US"), "nl-NL");

  const reloaded = new VoiceCredentialStore(vault);
  assert.equal(reloaded.cascadedConfig.ttsLanguage, "nl-NL");

  assert.throws(() => store.setCascadedConfig({ ttsLanguage: "nl NL!" }), /Invalid ttsLanguage/);
  store.setCascadedConfig({ ttsLanguage: "" });
  assert.equal(resolveTtsLanguage(store.cascadedConfig, "en-US"), "en-US");
});

test("Musti NL: system TTS channel speaks with lang nl-NL and needs no API key", async () => {
  const vault = makeVault();
  const store = new VoiceCredentialStore(vault);
  store.setCascadedConfig({ ttsSource: "system", ttsLanguage: "nl-NL" });

  const calls: Array<{ id: string; text: string; lang: string }> = [];
  let backend!: TtsBackend;
  const audio = {
    speakSystemTts: (id: string, text: string, lang: string) => {
      calls.push({ id, text, lang });
      queueMicrotask(() => backend.notifySystemTtsDone(id, false));
    },
    stopSystemTts: () => {},
  } as unknown as VoiceAudioPort;
  backend = new TtsBackend({ audio, vault, credentials: store, config: () => store.cascadedConfig });

  const target = backend.resolveTarget();
  assert.equal(target.channel, "system");
  assert.equal(target.apiKey, "");

  await backend.synthesizeChunk("Hallo Emre, ik ben Musti.", target, {
    lang: resolveTtsLanguage(store.cascadedConfig, "en-US"),
    signal: new AbortController().signal,
    onPcmChunk: () => {},
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].lang, "nl-NL");
  assert.equal(calls[0].text, "Hallo Emre, ik ben Musti.");
});

import { CASCADED_MODEL_MANIFESTS } from "../runtime/voice/cascaded/model-types.js";

test("Musti NL ASR: whisper-nl engine persists and validates", () => {
  const vault = makeVault();
  const store = new VoiceCredentialStore(vault);
  assert.equal(store.cascadedConfig.localAsrEngine, "sensevoice");
  store.setCascadedConfig({ asrMode: "local", localAsrEngine: "whisper-nl" });
  assert.equal(store.cascadedSnapshot().localAsrEngine, "whisper-nl");
  const reloaded = new VoiceCredentialStore(vault);
  assert.equal(reloaded.cascadedConfig.localAsrEngine, "whisper-nl");
  assert.throws(
    () => store.setCascadedConfig({ localAsrEngine: "bogus" as never }),
    /Invalid localAsrEngine/,
  );
});

test("Musti NL ASR: whisper manifest is pinned, sized and hashed", () => {
  const m = CASCADED_MODEL_MANIFESTS.whisper;
  assert.equal(m.id, "whisper");
  assert.equal(m.files.length, 3);
  assert.equal(m.totalBytes, m.files.reduce((s, f) => s + f.bytes, 0));
  for (const f of m.files) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
    assert.ok(f.url.includes("8f3c18b358db4d1f2fc1eae49d75cd20989e4309"), f.url);
    assert.ok(f.bytes > 0);
  }
  assert.deepEqual(
    m.files.map((f) => f.filename),
    ["small-encoder.int8.onnx", "small-decoder.int8.onnx", "small-tokens.txt"],
  );
});

import { buildMustiLocalPrompt, runCascadedLlmTurn } from "../runtime/voice/cascaded/llm-turn.js";

test("Musti brein: qwen3b-nl engine persists and validates", () => {
  const vault = makeVault();
  const store = new VoiceCredentialStore(vault);
  assert.equal(store.cascadedConfig.localLlmEngine, "none");
  store.setCascadedConfig({ localLlmEngine: "qwen3b-nl" });
  assert.equal(store.cascadedSnapshot().localLlmEngine, "qwen3b-nl");
  const reloaded = new VoiceCredentialStore(vault);
  assert.equal(reloaded.cascadedConfig.localLlmEngine, "qwen3b-nl");
  assert.throws(
    () => store.setCascadedConfig({ localLlmEngine: "bogus" as never }),
    /Invalid localLlmEngine/,
  );
});

test("Musti brein: qwen3b manifest is pinned, sized and hashed", () => {
  const m = CASCADED_MODEL_MANIFESTS.qwen3b;
  assert.equal(m.id, "qwen3b");
  assert.equal(m.files.length, 1);
  assert.equal(m.totalBytes, 2_104_932_768);
  assert.equal(m.totalBytes, m.files.reduce((s, f) => s + f.bytes, 0));
  assert.equal(m.files[0].filename, "qwen2.5-3b-instruct-q4_k_m.gguf");
  assert.match(m.files[0].sha256, /^[0-9a-f]{64}$/);
  assert.ok(m.files[0].url.includes("Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/7dabda4d13d513e3e842b20f0d435c732f172cbe"), m.files[0].url);
});

test("Musti brein: prompt carries persona, moestie note and trimmed history", () => {
  const prompt = buildMustiLocalPrompt("Hallo moestie, hoe gaat het?", [
    { role: "user", content: "Eerste vraag" },
    { role: "assistant", content: "Eerste antwoord" },
  ]);
  assert.ok(prompt.startsWith("<|im_start|>system\nJe bent Musti"));
  assert.ok(prompt.includes("'moestie'"));
  assert.ok(prompt.includes("<|im_start|>user\nEerste vraag<|im_end|>"));
  assert.ok(prompt.includes("<|im_start|>assistant\nEerste antwoord<|im_end|>"));
  assert.ok(prompt.endsWith("<|im_start|>user\nHallo moestie, hoe gaat het?<|im_end|>\n<|im_start|>assistant\n"));
});

test("Musti brein: local turn streams pieces without any provider or API key", async () => {
  const requests: unknown[] = [];
  let polls = 0;
  const audio = {
    startLocalLlm: (request: unknown) => { requests.push(request); },
    pollLocalLlm: () => {
      polls++;
      if (polls === 1) return { pieces: ["Hallo Emre, ", "met mij gaat het goed."], done: false, error: null };
      return { pieces: [], done: true, error: null };
    },
    cancelLocalLlm: () => {},
  } as unknown as VoiceAudioPort;
  const deltas: string[] = [];
  const result = await runCascadedLlmTurn({
    userText: "Hallo moestie, hoe gaat het?",
    language: "en-US",
    llmOverride: null,
    localBrain: { audio, modelPath: "/models/qwen3b/qwen2.5-3b-instruct-q4_k_m.gguf" },
    vault: makeVault(),
    signal: new AbortController().signal,
    onTextDelta: (d) => deltas.push(d),
  });
  assert.equal(result.text, "Hallo Emre, met mij gaat het goed.");
  assert.equal(result.providerId, "musti-local");
  assert.deepEqual(deltas, ["Hallo Emre, ", "met mij gaat het goed."]);
  const request = requests[0] as { modelPath: string; maxTokens: number; nCtx: number; prompt: string };
  assert.equal(request.modelPath, "/models/qwen3b/qwen2.5-3b-instruct-q4_k_m.gguf");
  assert.equal(request.maxTokens, 96);
  assert.equal(request.nCtx, 2048);
  assert.ok(request.prompt.includes("Je bent Musti"));
});

import { SpeechChunker } from "../runtime/voice/cascaded/chunker.js";
import {
  AssistantEchoGuard,
  ASSISTANT_ECHO_COOLDOWN_MS,
  isLikelyEchoTranscript,
} from "../runtime/voice/cascaded/echo-guard.js";
import { TtsSynthesisQueue } from "../runtime/voice/cascaded/tts.js";

test("Musti echo guard: speech and cooldown suppress overlapping utterances", () => {
  const guard = new AssistantEchoGuard();
  guard.noteSystemUtteranceStarted("turn_1", "Hallo Emre, met mij gaat het goed.", 1_000);
  assert.equal(guard.isGuarding("turn_1", 1_500), true);
  assert.equal(guard.shouldSuppressUtterance(1_200, 2_200, "turn_1", 2_200), true);

  guard.noteSystemUtteranceDone(2_000);
  // Between sentence chunks the active turn remains half-duplex.
  assert.equal(guard.isGuarding("turn_1", 2_000 + ASSISTANT_ECHO_COOLDOWN_MS + 1), true);
  guard.noteTurnEnded("turn_1", 2_100);
  assert.equal(guard.isGuarding(undefined, 2_100 + ASSISTANT_ECHO_COOLDOWN_MS - 1), true);
  assert.equal(guard.isGuarding(undefined, 2_100 + ASSISTANT_ECHO_COOLDOWN_MS), false);
  // An utterance that began in the cooldown is echo/tail even if it ends later.
  assert.equal(guard.shouldSuppressUtterance(2_500, 3_500, undefined, 3_500), true);
  // A fresh utterance after the cooldown is allowed again.
  assert.equal(guard.shouldSuppressUtterance(3_100, 4_000, undefined, 4_000), false);
});

test("Musti echo guard: partial and misheard own speech matches, new speech does not", () => {
  const spoken = "Hallo Emre, ik ben Musti en met mij gaat het goed. Waar kan ik je mee helpen?";
  assert.equal(isLikelyEchoTranscript("met mij gaat het goed", spoken), true);
  assert.equal(isLikelyEchoTranscript("Hallo Emre ik ben moestie en met mij gaat het goed", spoken), true);
  assert.equal(isLikelyEchoTranscript("waar kan ik je mee helpen", spoken), true);
  assert.equal(isLikelyEchoTranscript("Ik werk morgen in het tankstation", spoken), false);
  assert.equal(isLikelyEchoTranscript("Vertel een grap over Paşa", spoken), false);

  const guard = new AssistantEchoGuard();
  guard.noteSystemUtteranceStarted("turn_1", spoken, 1_000);
  guard.noteSystemUtteranceDone(3_000);
  guard.noteTurnEnded("turn_1", 3_000);
  assert.equal(guard.matchesRecentEcho("met mij gaat het goed", 10_000), true);
  assert.equal(guard.matchesRecentEcho("met mij gaat het goed", 20_000), false);
});

test("Musti TTS chunker: local system speech waits for complete sentences", () => {
  const chunker = new SpeechChunker({ firstMinChars: 1, sentenceOnly: true });
  assert.deepEqual(chunker.push("Hallo Emre, ik ben Musti"), []);
  assert.deepEqual(chunker.push(". Hoe gaat"), ["Hallo Emre, ik ben Musti."]);
  assert.deepEqual(chunker.push(" het? Ik werk"), ["Hoe gaat het?"]);
  assert.deepEqual(chunker.flush(), ["Ik werk"]);
});

test("Musti TTS queue: system sentences speak sequentially until completion", async () => {
  const vault = makeVault();
  const store = new VoiceCredentialStore(vault);
  store.setCascadedConfig({ ttsSource: "system", ttsLanguage: "nl-NL" });
  const calls: Array<{ id: string; text: string }> = [];
  const audio = {
    speakSystemTts: (id: string, text: string) => { calls.push({ id, text }); },
    stopSystemTts: () => {},
  } as unknown as VoiceAudioPort;
  const backend = new TtsBackend({ audio, vault, credentials: store, config: () => store.cascadedConfig });
  const queue = new TtsSynthesisQueue(backend, backend.resolveTarget(), {
    lang: "nl-NL",
    signal: new AbortController().signal,
    onChunkPcm: () => {},
  });
  queue.enqueue("chunk_0", "Eerste zin.");
  queue.enqueue("chunk_1", "Tweede zin.");
  queue.finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.map((call) => call.text), ["Eerste zin."]);
  backend.notifySystemTtsDone(calls[0]!.id, false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.map((call) => call.text), ["Eerste zin.", "Tweede zin."]);
  backend.notifySystemTtsDone(calls[1]!.id, false);
  await queue.waitForDrain();
});

import { phonemizeDutch, phonemizeDutchToString } from "../runtime/voice/cascaded/dutch-g2p.js";

test("Musti Piper: localTtsEngine persists and validates", () => {
  const store = new VoiceCredentialStore(makeVault());
  assert.equal(store.cascadedConfig.localTtsEngine, "none");
  store.setCascadedConfig({ localTtsEngine: "piper-nl", ttsSource: "system", ttsLanguage: "nl-NL" });
  assert.equal(store.cascadedConfig.localTtsEngine, "piper-nl");
  assert.equal(store.cascadedSnapshot().localTtsEngine, "piper-nl");
  assert.throws(() => store.setCascadedConfig({ localTtsEngine: "bogus" as never }));
});

test("Musti Piper: manifest is pinned, sized, and hashed", () => {
  const manifest = CASCADED_MODEL_MANIFESTS.piper;
  assert.equal(manifest.label, "Musti stem (Piper)");
  assert.equal(manifest.totalBytes, 63_532_839);
  assert.equal(manifest.totalBytes, manifest.files.reduce((sum, f) => sum + f.bytes, 0));
  assert.deepEqual(manifest.files.map((f) => f.filename), ["nl_NL-alex-medium.onnx", "tokens.txt", "MODEL_CARD"]);
  for (const file of manifest.files) {
    assert.match(file.url, /4708fead3772babe4f345e5c0a6c12c9ce2f9bfa/);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }
});

test("Musti Piper: Dutch G2P produces IPA codepoints per sentence", () => {
  assert.equal(phonemizeDutchToString("Hallo Emre, ik ben Musti."), "ˈhɑloː ɛmrə, ɪk ˈbɛn ˈmʏsti.");
  assert.equal(phonemizeDutchToString("Hoe gaat het?"), "ɦu ˈɣaːt ɦət?");
  const sentences = phonemizeDutch("Goedemorgen Emre. Hoe laat is het?");
  assert.equal(sentences.length, 2);
  assert.ok(sentences.every((s) => s.length > 0 && s.every((cp) => cp > 0)));
  assert.match(phonemizeDutchToString("Het is 12 uur."), /tʋaːlf/);
});

test("Musti Piper: backend speaks via Piper PCM and falls back to system TTS", async () => {
  const store = new VoiceCredentialStore(makeVault());
  store.setCascadedConfig({ localTtsEngine: "piper-nl", ttsSource: "system", ttsLanguage: "nl-NL" });
  const systemCalls: Array<{ text: string; lang: string }> = [];
  let piperFails = false;
  let backend!: TtsBackend;
  const audio = {
    speakSystemTts: (id: string, text: string, lang: string) => {
      systemCalls.push({ text, lang });
      backend.notifySystemTtsDone(id);
    },
    synthesizePiper: async (request: { modelDir: string; sentences: number[][] }) => {
      assert.equal(request.modelDir, "/home/voice-models/piper");
      assert.ok(request.sentences.length >= 1);
      if (piperFails) throw new Error("tts.piper:ERR_PIPER_INIT_FAILED:boom");
      const pcm = Buffer.alloc(2205 * 2);
      return { pcmBase64: pcm.toString("base64"), sampleRate: 22_050 };
    },
  } as unknown as VoiceAudioPort;
  backend = new TtsBackend({
    audio, vault: makeVault(), credentials: store,
    config: () => store.cascadedConfig, cascadedModelsDir: "/home/voice-models",
  });
  assert.equal(backend.resolveTarget().channel, "piper");

  const chunks: Uint8Array[] = [];
  await backend.synthesizeChunk("Hallo Emre.", backend.resolveTarget(), {
    lang: "nl-NL", signal: new AbortController().signal,
    onPcmChunk: (pcm) => { chunks.push(pcm); },
  });
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0]!.byteLength > 0);
  assert.equal(systemCalls.length, 0);

  piperFails = true;
  await backend.synthesizeChunk("Hallo Emre.", backend.resolveTarget(), {
    lang: "nl-NL", signal: new AbortController().signal,
    onPcmChunk: () => { throw new Error("no PCM expected on fallback"); },
  });
  assert.deepEqual(systemCalls, [{ text: "Hallo Emre.", lang: "nl-NL" }]);
});

import { isLikelyNoiseTranscript } from "../runtime/voice/cascaded/echo-guard.js";

test("Musti brein: BUSY from a winding-down generation waits and retries, never fatal", async () => {
  let starts = 0;
  let cancels = 0;
  const audio = {
    startLocalLlm: () => {
      starts++;
      if (starts <= 3) {
        throw new Error("llm.local:ERR_LOCAL_LLM_BUSY:Local brain is already generating");
      }
    },
    pollLocalLlm: () => ({ pieces: ["Toch gelukt."], done: true, error: null }),
    cancelLocalLlm: () => { cancels++; },
  } as unknown as VoiceAudioPort;
  const result = await runCascadedLlmTurn({
    userText: "Hallo Musti",
    language: "en-US",
    llmOverride: null,
    localBrain: { audio, modelPath: "/models/qwen3b/model.gguf" },
    vault: makeVault(),
    signal: new AbortController().signal,
    onTextDelta: () => {},
  });
  assert.equal(result.text, "Toch gelukt.");
  assert.equal(starts, 4);
  assert.ok(cancels >= 1);
});

test("Musti brein: concurrent local turns serialize instead of colliding", async () => {
  let running = false;
  let collisions = 0;
  const audio = {
    startLocalLlm: () => {
      if (running) {
        collisions++;
        throw new Error("llm.local:ERR_LOCAL_LLM_BUSY:Local brain is already generating");
      }
      running = true;
    },
    pollLocalLlm: () => {
      running = false;
      return { pieces: ["Antwoord."], done: true, error: null };
    },
    cancelLocalLlm: () => { running = false; },
  } as unknown as VoiceAudioPort;
  const turn = (userText: string) => runCascadedLlmTurn({
    userText,
    language: "en-US",
    llmOverride: null,
    localBrain: { audio, modelPath: "/models/qwen3b/model.gguf" },
    vault: makeVault(),
    signal: new AbortController().signal,
    onTextDelta: () => {},
  });
  const [first, second] = await Promise.all([turn("Eerste vraag"), turn("Tweede vraag")]);
  assert.equal(first.text, "Antwoord.");
  assert.equal(second.text, "Antwoord.");
  assert.equal(collisions, 0);
});

test("Musti noise filter: fragments like L.10 are noise, short answers are not", () => {
  assert.equal(isLikelyNoiseTranscript("L.10"), true);
  assert.equal(isLikelyNoiseTranscript("10"), true);
  assert.equal(isLikelyNoiseTranscript("..."), true);
  assert.equal(isLikelyNoiseTranscript("Ja"), false);
  assert.equal(isLikelyNoiseTranscript("Hoi"), false);
  assert.equal(isLikelyNoiseTranscript("Oké"), false);
  assert.equal(isLikelyNoiseTranscript("Hoe laat is het?"), false);
});
