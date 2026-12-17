# Musti lokaal Nederlands op Super-LOOI (voorbereiding, v0.2.12)

Doel van Emre: volledig gratis, lokaal op een Poco F5, Nederlands praten
(Whisper + klein lokaal model zoals Qwen2.5-1.5B + Piper `nl_NL`), met de
LOOI-dock via Bluetooth. Dit document is een eerlijke inventarisatie van de
codebase op branch `musti-local-nl`. **Er werkt nog geen lokaal Nederlands
model**; dit is het bouwplan met exacte integratiepunten.

## Wat hergebruikt kan worden (bestaat al)

- **Dock/Bluetooth**: `packages/looi-driver/src/` (`transport.ts`,
  `body-supervisor.ts`, `constants.ts`) plus native BLE in
  `apps/nsh/src/ble/android.rs`. Draaien/kantelen/licht hoeft niet opnieuw.
- **Gezicht/expressies, wake word, audio-pipeline**: `apps/nsh/ui/face`,
  `apps/nsh/src/audio/` (AAudio, AEC, VAD via `gate_mobile.rs`/Silero,
  keyword spotting in `kws.rs` — wel zh/en-model), en de cascaded
  turn-machine in `apps/nsh/runtime/voice/cascaded/` (`session.ts`,
  `turn-runner.ts`, `chunker.ts`, `barge-in.ts`).
- **Cascaded architectuur ASR → LLM → TTS** bestaat al, inclusief
  streaming chunker, barge-in en foutstages (`CascadedStageError` in
  `apps/nsh/runtime/voice/cascaded/asr.ts`). Dat is precies de vorm die een
  lokale stack nodig heeft; alleen de drie backends moeten lokaal worden.
- **Model-downloadinfrastructuur**: `apps/nsh/runtime/voice/cascaded/model-manager.ts`
  + `model-types.ts` (manifest met bytes + sha256, staging, disk-space-check)
  en native downloader (`native-model-downloader.ts`,
  `apps/nsh/src/audio/model_download*.rs`). Herbruikbaar voor
  Whisper/Qwen/Piper-modelbestanden.
- **Lokale ASR-route in de interface**: `VoiceAudioPort.transcribeLocal` /
  `awaitLocalAsr` in `apps/nsh/runtime/voice/types.ts`, aangestuurd vanuit
  `AsrBackend` in `cascaded/asr.ts` (`asrMode: "local" | "cloud"` in
  `apps/nsh/runtime/voice/credentials.ts`, default al `"local"`).
- **System-TTS als tussenoplossing**: `speakSystemTts(utteranceId, text, lang)`
  in `types.ts`, native in `apps/nsh/src/audio/android_tts.rs`, kanaal
  `"system"` in `cascaded/tts.ts`. Als de Poco F5 een Nederlandse
  Android-stem heeft, kan Musti daarmee al Nederlands spreken vóór Piper er is.
- **Embedded Linux (Debian/PRoot)** in de app (`apps/nsh/src/linux_shell`):
  handig voor experimenten, maar geen goede plek voor realtime audio/LLM.

## Waar cloud/API nu zit (moet eruit voor "volledig gratis/lokaal")

- **LLM**: `packages/looi-runtime/src/agent/llm-providers.ts` +
  `provider-catalog.ts` + `model-vault.ts` (credentials), provider-plugins in
  `apps/nsh/plugins/provider-{openai,kimi,minimax,xiaomi,zai}/`. De cascaded
  voice-turn (`apps/nsh/runtime/voice/cascaded/llm-turn.ts`) haalt het model
  uit die catalogus en eist credentials (`ERR_LLM_AUTH_UNCONFIGURED`).
  Er is **geen** llama.cpp/GGUF-engine in de repo.
- **Live voice**: `apps/nsh/runtime/voice/live-session.ts` e.d. praten met
  Doubao/MOSS/OpenAI Realtime (cloud, eigen accounts).
- **Cloud ASR**: `cascaded/asr.ts` kan naar een OpenAI-compatible
  `/audio/transcriptions` (default `whisper-1`, API-key vereist).
- **Cloud TTS**: `cascaded/tts.ts` kanalen mimo/minimax/openai/custom
  (allemaal API-key + baseUrl); alleen `"system"` is lokaal/gratis.
- **Lokale ASR nu**: SenseVoiceSmall INT8 (zh/en/ja/ko/yue, géén Nederlands)
  en streaming Zipformer zh-en, via sherpa-onnx FFI in
  `apps/nsh/src/audio/asr_mobile.rs`; manifesten in `model-types.ts`
  (`CascadedModelId = "sensevoice" | "zipformer"`).
- **Taal**: alleen `zh-CN | en-US` — `ConversationLanguage` in
  `packages/looi-runtime/src/agent/prompts/conversation-language.ts`,
  UI-i18n in `apps/nsh/i18n/` (zh/en catalogi), voice-persona in het Chinees
  in `apps/nsh/runtime/voice/prompts.ts`. Veel plekken doen
  `language === "en-US" ? ... : Chinees`, dus `nl-NL` toevoegen aan het type
  alleen zou Nederlands stilletjes als Chinees behandelen — dat is bewust
  nog niet gedaan.

## Exacte integratiepunten voor lokaal Whisper / Qwen / Piper

1. **Whisper (ASR, Nederlands)**
   - Nieuw manifest-id `"whisper-nl"` in
     `apps/nsh/runtime/voice/cascaded/model-types.ts` (ggml-model + sha256),
     download via bestaande `model-manager.ts`.
   - Native backend naast SenseVoice in `apps/nsh/src/audio/asr_mobile.rs`
     (whisper.cpp FFI of sherpa-onnx Whisper-model), blootgelegd via
     bestaande `transcribeLocal`/`awaitLocalAsr` in `types.ts`; selectie in
     `AsrBackend` (`cascaded/asr.ts`) op basis van config, taal vast `"nl"`.
2. **Qwen2.5-1.5B (LLM, lokaal)**
   - Nieuwe lokale provider, géén API-key: óf als provider-plugin naar het
     patroon van `apps/nsh/plugins/provider-openai/runtime/`, óf als
     ingebouwde provider in `packages/looi-runtime/src/agent/provider-catalog.ts`
     die naar een native llama.cpp-bridge praat (nieuw, bv.
     `apps/nsh/src/local_llm/` in Rust + JNI/bridge zoals `src/audio/bridge.rs`).
   - `cascaded/llm-turn.ts`: credential-eis overslaan voor de lokale provider
     en korte context/history gebruiken (klein model, zie randvoorwaarden).
   - Persona: `MUSTI_PERSONA_PROMPT` + `MUSTI_LOCAL_NL_CONFIG` in
     `packages/looi-runtime/src/agent/prompts/musti-persona.ts` (in deze
     branch toegevoegd, nog niet aangesloten) als system prompt in plaats
     van `voicePrompts.instructions` in `apps/nsh/runtime/voice/prompts.ts`.
3. **Piper `nl_NL` (TTS)**
   - Nieuw kanaal `"piper"` in `CascadedTtsSource`
     (`apps/nsh/runtime/voice/credentials.ts`) en `ResolvedTtsChannel` /
     `TtsStage` in `cascaded/tts.ts`, dat PCM24k aanlevert aan de bestaande
     `TtsSynthesisQueue` (`cascaded/tts-audio.ts`); native Piper/ONNX in
     `apps/nsh/src/audio/` naast `android_tts.rs`. Tot dan: `"system"`-TTS
     met `lang="nl-NL"` als gratis tussenstap.
4. **Taal nl-NL doorvoeren**
   - `ConversationLanguage` uitbreiden én alle `en-US ? : zh`-ternaries
     langslopen (`prompts.ts`, `cascaded/session.ts`, `live-session.ts`,
     `task-coordinator.ts`, `wake-ack/*`, `task-prompts.ts`,
     `proactive/salience-judge.ts`), plus nl-wake-ack-zinnen en eventueel
     UI-catalogus in `apps/nsh/i18n/`. Wake word blijft voorlopig "Hey LOOI"
     (kws-model is zh/en).

## Poco F5 randvoorwaarden

- Snapdragon 7+ Gen 2, 8 of 12 GB RAM (variant van Emre onbekend — ontwerp
  voor 8 GB). Qwen2.5-1.5B Q4_K_M ≈ 1 GB; Whisper small q5 ≈ 190 MB;
  Piper nl medium ≈ 60 MB. Samen past dat, mits modellen niet allemaal
  tegelijk volledig in RAM blijven en de app geheugen vrijgeeft
  (`releaseCascadedModelMemory` bestaat al in `types.ts`).
- Verwacht: eerste token na enkele seconden, korte antwoorden (1–3 zinnen),
  merkbare warmte/throttling bij lang praten → vooral aan de lader gebruiken,
  context klein houden (±4k tokens), geen zware agent-tools in de voice-turn.
- Bouwen vanaf broncode is zwaar: Node 24.9+, pnpm 9.15.9, Rust 1.97+,
  Android SDK/NDK + JDK (zie README "Build from source"). De kant-en-klare
  APK (v0.2.12) is de manier om eerst de dock te testen.

## Gefaseerd bouwplan met testbare mijlpalen

0. **Docktest (geen code)**: officiële APK v0.2.12 op de Poco F5, dock via
   Bluetooth draaien/kantelen/licht. Klaar als: beweging werkt zonder account.
1. **Nederlands spreken zonder cloud**: cascaded voice met system-TTS
   `nl-NL` + bestaande lokale ASR alleen als test; of tekst-in → NL-stem-uit.
   Klaar als: een Nederlandse zin wordt hoorbaar correct uitgesproken.
2. **Whisper NL**: manifest + native backend; test met opgenomen NL-zinnen,
   meet latency op de Poco F5. Klaar als: transcript klopt grotendeels en
   binnen ~2–3 s na einde zin beschikbaar is.
3. **Qwen lokaal**: llama.cpp-bridge + lokale provider zonder key;
   tekstchat eerst, daarna in `llm-turn.ts`. Klaar als: offline (vliegtuigstand)
   een NL-antwoord streamt met Musti-persona.
4. **Piper NL**: kanaal `"piper"`; klaar als: volledige keten
   NL-spraak → Whisper → Qwen → Piper offline werkt, inclusief barge-in.
5. **nl-NL taalronde + dock in de loop**: taaltype/ternaries, wake-ack NL,
   `control_looi_body` vanuit de lokale turn. Klaar als: "Musti, kijk omhoog"
   offline de dock beweegt en NL antwoord geeft.

## Wat nog onzeker is

- RAM-variant van Emre's Poco F5 (8 vs 12 GB) en of er een Nederlandse
  system-TTS-stem op staat.
- Of de dock van Emre met de APK netjes koppelt (fase 0 moet dat bewijzen).
- Licenties/groottes van gekozen modelbestanden (Whisper ggml, Qwen2.5
  GGUF, Piper nl_NL-stem) moeten vóór bundelen/download-manifest worden
  geverifieerd, inclusief sha256 van de exacte bestanden.
- Kwaliteit/snelheid van Qwen2.5-1.5B in het Nederlands op dit toestel;
  mogelijk is 3B (bij 12 GB) of juist 0.5B (bij warmte) beter.
- Fork/push naar GitHub van Emre is nog niet mogelijk (zie hieronder);
  dit werk staat alleen lokaal op branch `musti-local-nl`.

## Fork/push mogelijk maken (voor Emre)

De fork naar `eakbas23` faalde met `403 Resource not accessible by integration`.
Dat betekent dat de Muse GitHub App geen fork-rechten heeft op dat account.
Opties: (1) zelf op github.com `GrinZero/super-looi` forken naar `eakbas23`
en daarna in de GitHub App-installatie die repo selecteren, of (2) de
App-installatie uitbreiden met de fork zodra die bestaat. Daarna kan deze
branch alsnog gepusht worden; tot dan niets pushen.
