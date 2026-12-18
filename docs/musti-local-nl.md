# Musti lokaal Nederlands op Super-LOOI (v0.2.12, fase 0/1/2/3 geslaagd, fase 4 gebouwd)

Doel van Emre: volledig gratis, lokaal op een Poco F5, Nederlands praten
(Whisper + klein lokaal model zoals Qwen2.5-1.5B + Piper `nl_NL`), met de
LOOI-dock via Bluetooth. Dit document is een eerlijke inventarisatie van de
codebase op branch `musti-local-nl`. **Er werkt nog geen lokaal Nederlands
model**; dit is het bouwplan met exacte integratiepunten.

## Status (2026-12-17)

- **Fase 0/1 geslaagd**: Emre heeft de dock via Super-LOOI op de Poco F5
  laten bewegen (Bluetooth, geen API-key). Let op: eerst de dock in Android
  Bluetooth-instellingen ontkoppelen, daarna verbinden via Super-LOOI's
  eigen "Nearby docks"-scan. Android system-TTS Nederlands is op zijn Poco
  bevestigd werkend.
- **Fase 2 (deze stap)**: `ttsLanguage` in `CascadedVoiceConfig`
  (leeg = gesprekstaal). In de UI staat bij System TTS een knop
  "Musti Nederlands (nl-NL)" die `ttsSource: "system"` +
  `ttsLanguage: "nl-NL"` zet. De cascaded turn geeft die taal expliciet door
  aan `speakSystemTts` (`resolveTtsLanguage` in `cascaded/tts.ts`), dus
  nl-NL wordt nooit stilzwijgend als zh-CN/en-US behandeld. Voice-preview
  spreekt dan een Nederlandse Musti-zin. **Niet** in deze stap: Whisper,
  Qwen, Piper, Nederlandse ASR/UI, wake-ack NL. Chat/LLM vereist nog steeds
  een model; alleen de stem-uitvoer is nu lokaal Nederlands.
- **Fase 2 geslaagd** (2026-12-18): Emre hoorde de Nederlandse previewzin
  op de Poco op de dock, via system-TTS, zonder API-key.
- **Fase 3 (deze stap)**: Whisper small int8 (multilingual, taal vast `nl`)
  via bestaande sherpa-onnx FFI. Config `localAsrEngine: "whisper-nl"`,
  manifest-id `whisper` (375.485.327 bytes, bestanden gepind op
  csukuangfj/sherpa-onnx-whisper-small commit 8f3c18b + sha256; OpenAI
  Whisper upstream-licentie MIT). Eerst base int8 getest op de Poco
  (2026-12-18): kern herkend, namen/samengestelde woorden gemist, daarom
  op Emre's verzoek naar small (opslag geen probleem). Bestandsnamen
  verschillen van base, dus een oude base-installatie telt niet als Ready
  en small downloadt opnieuw. UI-knop "Musti Nederlands herkenning
  (Whisper)" + downloadkaart; transcript verschijnt als userTranscript-
  ondertitel vóór de LLM-turn, dus los testbaar zonder brein. Nog geen
  Qwen/Piper; chat vereist nog een model.
- **Fase 3 geslaagd** (2026-12-18): Whisper small op de Poco herkent
  "tankstation" goed en is snel genoeg; "Musti" wordt nog "moestie"
  geschreven. Poco F5 van Emre: 8 GB RAM (+8 GB virtueel).
- **Fase 4 (deze stap)**: lokaal brein Qwen2.5-3B-Instruct Q4_K_M
  (2.104.932.768 bytes, officiële Qwen HF-repo gepind op commit 7dabda4
  + sha256; licentie Qwen Research License = alleen niet-commercieel,
  geen Apache-2.0) via llama.cpp v1.2.0 (commit 7b923e6, MIT), van bron
  gebouwd voor Android arm64 in `scripts/prepare-llama.mjs` met een
  kleine C++-shim (`native/llama/musti_llama.cpp`) zodat Rust geen
  llama.cpp-structs hoeft te spiegelen. Config `localLlmEngine:
  "qwen3b-nl"`, manifest-id `qwen3b`, download via bestaande
  model-manager. Turn-route in `cascaded/llm-turn.ts`
  (`runLocalBrainTurn`): Musti-persona als system prompt (incl.
  "moestie/moest die" = Musti), ChatML, geschiedenis max 8 berichten,
  context 2048, max 96 tokens, 4 threads; stukjes streamen via
  start/poll/cancel naar de bestaande TTS-route. Speculatieve turns staan
  uit bij het lokale brein (één generatie tegelijk). Model+context
  blijven gecached tussen turns en worden vrijgegeven via de bestaande
  "release model memory"-actie. Nog geen Piper, geen tools/dock vanuit
  de lokale turn, wake word blijft "Hey LOOI".
  - **Fix1 (2026-12-18)**: eerste toesteltest faalde met
    `llama_model_load_from_file failed`. Oorzaak: ggml CPU-backends zijn
    losse `.so`-varianten (`GGML_BACKEND_DL=ON`) en
    `ggml_backend_load_all()` zoekt alleen in exe-dir (`/system/bin`) +
    cwd, niet in Android's nativeLibraryDir — registry leeg, load faalt
    vóór het GGUF wordt geopend. Shim laadt nu expliciet via
    `ggml_backend_load_all_from_path(own_lib_dir)` (dladdr op eigen `.so`),
    valideert het modelbestand (stat), valt defensief terug van mmap naar
    `LLAMA_LOAD_MODE_NONE`, en geeft bij falen backend-/device-aantal,
    modelbytes, lib-dir en de llama.cpp-logtail terug in de foutmelding.
  - **Fix2 (2026-12-18)**: backend laadt nu, maar het modelpad was het
    virtuele sandboxpad `/home/voice-models/qwen3b/…` dat TS doorgeeft;
    Whisper-mappen worden in de audio-bridge vertaald naar
    `<app-data>/node-compat/files/home/…` (`resolve_model_dir`), het
    LLM-pad werd onvertaald aan llama.cpp gegeven → errno 2.
    `startLocalLlm` vertaalt nu via
    `VoiceAudio::resolve_local_llm_model_path` (zelfde resolutie), met
    stat-validatie en fallback-zoektocht (case-insensitief, `.staging`,
    elke `.gguf`) zodat de bestaande 2,1 GB-download gevonden wordt
    zonder herdownload.
  - **Fix3 (2026-12-18)**: brein werkt op de Poco (transcript + Nederlands
    antwoord verschenen), maar daarna faalde de audio-pipeline fataal met
    `AAUDIO_-899: AAudioStream_write failed`
    (AAUDIO_ERROR_DISCONNECTED). System-TTS spreekt via Android TTS, maar
    de AAudio-PCM-outputstream schrijft continu (stilte als keepalive);
    een route-/devicewissel (TTS-start, dock) doodt die stream en
    `fail()` beëindigde de hele cascaded sessie, ook al was het antwoord
    al gegenereerd. Output- én input-worker heropenen nu bij -899 de
    stream op de huidige route (max 5 opeenvolgende recoveries, reset na
    een geslaagde transfer), zetten ongeschreven samples terug in de
    wachtrij en rekenen verloren pending-samples af; alleen als heropenen
    echt mislukt blijft de oorspronkelijke fatale fout staan.
  - **Fix4 (2026-12-18)**: brein antwoordde opnieuw, maar `clear_output`
    (pause/flush/start bij generation-wissel) faalde fataal met
    `AAUDIO_-885: AAudio output pause: result=-885, state=13, expected=6`.
    -885 is `AAUDIO_ERROR_TIMEOUT` (niet INVALID_STATE, dat is -895) en
    state 13 is `AAUDIO_STREAM_STATE_DISCONNECTED`: de pause-wachtlus liep
    de volle seconde vol op een dode stream en de recovery herkende alleen
    -899. Alle AAudio-transities zijn nu tolerant: een dode stream
    (closing/closed/disconnected) of INVALID_STATE wordt direct als
    -899 gerapporteerd zodat de worker heropent, een al bereikte
    transitie (bijv. FLUSHED bij pause) is een no-op, en ook een
    vastgelopen transitie (-885/-895) heropent bounded in plaats van de
    turn fataal te laten falen. System-TTS spreekt via Android TTS en
    blijft dus werken terwijl de PCM-worker herstelt.
  - **Fix5 (2026-12-18)**: brein en stem werken op de Poco, maar Musti
    hoorde zijn eigen system-TTS via de microfoon. Software-AEC krijgt
    alleen PCM-render als referentie en Android-TTS spreekt daarbuiten om;
    de gate verhoogt tijdens AI-spraak alleen de VAD-drempel/settle-tijd.
    Daardoor stopte echo-barge-in zinnen middenin en werd de echo daarna
    als nieuwe user-turn aangeboden (loop). Lokale Musti-system-TTS is nu
    half-duplex via `cascaded/echo-guard.ts`: speech-start/partials en
    utterances tijdens het spreken, tussen zinchunks en 900 ms cooldown
    daarna worden genegeerd, vertraagde ASR wordt nog op sterke gelijkenis
    met het laatst uitgesproken antwoord gefilterd, en de chunker stuurt
    alleen complete zinnen sequentieel naar system-TTS. Echte barge-in
    tijdens Musti's stem is daarmee bewust uitgeschakeld; na de cooldown
    luistert hij weer normaal.
- Fork bestaat inmiddels: `eakbas23/super-looi`, branch `musti-local-nl`
  is gepusht (commit dd40cc8); nieuwe commits pusht de hoofdagent.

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

0. **Docktest (geen code)** — ✅ geslaagd 2026-12-17: beweging werkt zonder account.
1. **Nederlands spreken zonder cloud** — code klaar (`ttsLanguage: "nl-NL"` +
   system-TTS + NL-previewzin); klaar als Emre in een nieuwe APK-build de
   previewzin Nederlands hoort. Daarvoor is een APK-bouw nodig; de officiële
   v0.2.12-APK bevat deze wijziging nog niet.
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

- RAM-variant van Emre's Poco F5 (8 vs 12 GB). Nederlandse system-TTS-stem
  staat erop en werkt (bevestigd 2026-12-17), wel robotachtig.
- Licenties/groottes van gekozen modelbestanden (Whisper ggml, Qwen2.5
  GGUF, Piper nl_NL-stem) moeten vóór bundelen/download-manifest worden
  geverifieerd, inclusief sha256 van de exacte bestanden.
- Kwaliteit/snelheid van Qwen2.5-1.5B in het Nederlands op dit toestel;
  mogelijk is 3B (bij 12 GB) of juist 0.5B (bij warmte) beter.

## Fase 5: Piper Nederlandse stem (2026-12-18)

- Stem: **Piper `nl_NL-alex-medium`** (één Nederlandse mannenstem, 22050 Hz),
  sherpa-onnx VITS-export `csukuangfj2/vits-piper-nl_NL-alex-medium`, gepind op
  commit `4708fead3772babe4f345e5c0a6c12c9ce2f9bfa`. Dataset en rdh-finetune-basis
  zijn beide **CC0** (zie MODEL_CARD in de download). In-app download via de
  model-manager: 63.532.839 bytes (onnx + tokens.txt + MODEL_CARD), sha256 in
  het manifest. Niets in de APK gebundeld.
- sherpa-onnx v2 heeft geen espeak-frontend meer; de app fonemiseert Nederlands
  zelf (`runtime/voice/cascaded/dutch-g2p.ts`, regelgebaseerde G2P naar IPA-
  codepoints) en geeft die aan `SherpaOnnxOfflineTtsGenerateWithConfig`
  (`src/audio/piper_tts.rs`). De espeak-ng-data uit het upstream-pakket wordt
  daarom niet gedownload. Leenwoorden/namen kunnen afwijken; uitzonderingen
  staan in de G2P-tabel.
- Config `localTtsEngine: "piper-nl"`, UI-toggle "Musti stem (Piper)" +
  downloadkaart. Piper-audio gaat via de PCM-route (22050 → 24000 Hz resample),
  sentence-chunking blijft actief en de **half-duplex echo-guard blijft aan**:
  de PCM-route zou een AEC-referentie kunnen geven, maar dat is op het toestel
  nog niet bewezen, dus Musti onderdrukt zijn eigen echo zoals bij system-TTS.
  Barge-in tijdens Musti's spraak blijft in deze modus uit.
- Fallback: als Piper niet klaar is of faalt, spreekt dezelfde zin via
  system-TTS (nl-NL), zodat de stem nooit wegvalt.

## Fase 5 fix1: ERR_LOCAL_LLM_BUSY nooit fataal (2026-12-18)

- Op het toestel brak een rommeltranscript ("L.10", achtergrond/echo) de
  sessie: nieuwe turn terwijl de vorige native generatie nog afbouwde
  (cancel is coöperatief, niet instant) → `ERR_LOCAL_LLM_BUSY` →
  "Voice unavailable".
- Fix: lokale breinturns serialiseren in `llm-turn.ts` (wachtrij), BUSY
  annuleert de afbouwende generatie en herprobeert tot vrij (max 120 s)
  in plaats van fataal te falen, en rommeltranscripten zonder echt woord
  ("L.10") starten geen turn en geen barge-in meer
  (`isLikelyNoiseTranscript` in `echo-guard.ts`, alleen in Musti-modus).
