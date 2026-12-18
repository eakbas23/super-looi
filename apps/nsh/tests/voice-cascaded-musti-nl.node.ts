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
