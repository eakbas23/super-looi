//! Piper Dutch TTS via the sherpa-onnx OfflineTts C API (VITS model).
//!
//! Sherpa-onnx v2 removed its built-in espeak-ng frontend, so the caller
//! passes pre-phonemized input as Unicode codepoints (see the Dutch G2P in
//! `runtime/voice/cascaded/dutch-g2p.ts`). The model itself is downloaded
//! in-app through the cascaded model manager; nothing is bundled in the APK.
//! The loaded engine is cached between sentences and released with the other
//! cascaded models.

use std::path::{Path, PathBuf};

pub struct PiperAudio {
    pub pcm16le: Vec<u8>,
    pub sample_rate: u32,
}

#[cfg(any(target_os = "ios", target_os = "android"))]
mod imp {
    use super::PiperAudio;
    use std::{
        ffi::{CString, c_char, c_void},
        path::{Path, PathBuf},
        sync::{Mutex, OnceLock},
    };

    // Struct layouts copied from sherpa-onnx v2.0.3 c-api.h (the version this
    // app already ships for ASR/KWS). Field order is ABI-significant.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct VitsConfig {
        model: *const c_char,
        lexicon: *const c_char,
        tokens: *const c_char,
        data_dir: *const c_char,
        noise_scale: f32,
        noise_scale_w: f32,
        length_scale: f32,
        dict_dir: *const c_char,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MatchaConfig {
        acoustic_model: *const c_char,
        vocoder: *const c_char,
        lexicon: *const c_char,
        tokens: *const c_char,
        data_dir: *const c_char,
        noise_scale: f32,
        length_scale: f32,
        dict_dir: *const c_char,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct KokoroConfig {
        model: *const c_char,
        voices: *const c_char,
        tokens: *const c_char,
        data_dir: *const c_char,
        length_scale: f32,
        dict_dir: *const c_char,
        lexicon: *const c_char,
        lang: *const c_char,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct KittenConfig {
        model: *const c_char,
        voices: *const c_char,
        tokens: *const c_char,
        data_dir: *const c_char,
        length_scale: f32,
        lexicon: *const c_char,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct ZipvoiceConfig {
        tokens: *const c_char,
        encoder: *const c_char,
        decoder: *const c_char,
        vocoder: *const c_char,
        data_dir: *const c_char,
        lexicon: *const c_char,
        feat_scale: f32,
        t_shift: f32,
        target_rms: f32,
        guidance_scale: f32,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct PocketConfig {
        lm_flow: *const c_char,
        lm_main: *const c_char,
        encoder: *const c_char,
        decoder: *const c_char,
        text_conditioner: *const c_char,
        vocab_json: *const c_char,
        token_scores_json: *const c_char,
        voice_embedding_cache_capacity: i32,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct SupertonicConfig {
        duration_predictor: *const c_char,
        text_encoder: *const c_char,
        vector_estimator: *const c_char,
        vocoder: *const c_char,
        tts_json: *const c_char,
        unicode_indexer: *const c_char,
        voice_style: *const c_char,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct ModelConfig {
        vits: VitsConfig,
        num_threads: i32,
        debug: i32,
        provider: *const c_char,
        matcha: MatchaConfig,
        kokoro: KokoroConfig,
        kitten: KittenConfig,
        zipvoice: ZipvoiceConfig,
        pocket: PocketConfig,
        supertonic: SupertonicConfig,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct TtsConfig {
        model: ModelConfig,
        rule_fsts: *const c_char,
        max_num_sentences: i32,
        rule_fars: *const c_char,
        silence_scale: f32,
    }
    #[repr(C)]
    struct GeneratedAudio {
        samples: *const f32,
        n: i32,
        sample_rate: i32,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct GenerationConfig {
        silence_scale: f32,
        speed: f32,
        sid: i32,
        reference_audio: *const f32,
        reference_audio_len: i32,
        reference_sample_rate: i32,
        reference_text: *const c_char,
        num_steps: i32,
        extra: *const c_char,
        phoneme_codepoints: *const i32,
        phoneme_codepoints_lens: *const i32,
        phoneme_codepoints_num_sentences: i32,
        tokens: *const *const c_char,
        tokens_lens: *const i32,
        tokens_num_sentences: i32,
    }

    unsafe extern "C" {
        fn SherpaOnnxCreateOfflineTts(config: *const TtsConfig) -> *const c_void;
        fn SherpaOnnxDestroyOfflineTts(tts: *const c_void);
        fn SherpaOnnxOfflineTtsGenerateWithConfig(
            tts: *const c_void,
            text: *const c_char,
            config: *const GenerationConfig,
            callback: Option<extern "C" fn(*const f32, i32, f32, *mut c_void) -> i32>,
            arg: *mut c_void,
        ) -> *const GeneratedAudio;
        fn SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio: *const GeneratedAudio);
    }

    struct Engine {
        tts: *const c_void,
        dir: PathBuf,
    }
    // The engine is only ever touched under the global mutex below.
    unsafe impl Send for Engine {}
    impl Drop for Engine {
        fn drop(&mut self) {
            unsafe { SherpaOnnxDestroyOfflineTts(self.tts) };
        }
    }

    fn global() -> &'static Mutex<Option<Engine>> {
        static ENGINE: OnceLock<Mutex<Option<Engine>>> = OnceLock::new();
        ENGINE.get_or_init(|| Mutex::new(None))
    }

    fn c_path(path: &Path) -> Result<CString, String> {
        if !path.is_file() {
            return Err(format!(
                "tts.piper:ERR_PIPER_MODEL_MISSING:Missing file {}",
                path.display()
            ));
        }
        CString::new(path.to_string_lossy().as_bytes())
            .map_err(|_| "tts.piper:ERR_PIPER_MODEL_PATH:Invalid model path".to_owned())
    }

    fn load_engine(dir: &Path) -> Result<Engine, String> {
        let model = c_path(&dir.join("nl_NL-alex-medium.onnx"))?;
        let tokens = c_path(&dir.join("tokens.txt"))?;
        let mut config: TtsConfig = unsafe { std::mem::zeroed() };
        config.model.vits.model = model.as_ptr();
        config.model.vits.tokens = tokens.as_ptr();
        // Default inference settings from the alex model card.
        config.model.vits.noise_scale = 0.5;
        config.model.vits.noise_scale_w = 0.333;
        config.model.vits.length_scale = 1.0;
        config.model.num_threads = 2;
        config.model.provider = c"cpu".as_ptr();
        config.max_num_sentences = 1;
        let tts = unsafe { SherpaOnnxCreateOfflineTts(&config) };
        if tts.is_null() {
            return Err(
                "tts.piper:ERR_PIPER_INIT_FAILED:Failed to load Piper nl_NL-alex-medium"
                    .to_owned(),
            );
        }
        Ok(Engine {
            tts,
            dir: dir.to_path_buf(),
        })
    }

    pub fn synthesize(dir: &Path, sentences: &[Vec<i32>]) -> Result<PiperAudio, String> {
        if sentences.is_empty() || sentences.iter().all(|s| s.is_empty()) {
            return Err("tts.piper:ERR_PIPER_EMPTY:No phonemes to speak".to_owned());
        }
        let mut guard = global()
            .lock()
            .map_err(|_| "tts.piper:ERR_PIPER_LOCK:Piper engine lock poisoned".to_owned())?;
        let needs_load = guard.as_ref().map(|e| e.dir != dir).unwrap_or(true);
        if needs_load {
            *guard = None;
            *guard = Some(load_engine(dir)?);
        }
        let engine = guard.as_ref().expect("engine loaded above");

        let flat: Vec<i32> = sentences.iter().flat_map(|s| s.iter().copied()).collect();
        let lens: Vec<i32> = sentences.iter().map(|s| s.len() as i32).collect();
        let mut gen_cfg: GenerationConfig = unsafe { std::mem::zeroed() };
        gen_cfg.silence_scale = 0.2;
        gen_cfg.speed = 1.0;
        gen_cfg.sid = 0;
        gen_cfg.phoneme_codepoints = flat.as_ptr();
        gen_cfg.phoneme_codepoints_lens = lens.as_ptr();
        gen_cfg.phoneme_codepoints_num_sentences = lens.len() as i32;

        let audio = unsafe {
            SherpaOnnxOfflineTtsGenerateWithConfig(
                engine.tts,
                c"".as_ptr(),
                &gen_cfg,
                None,
                std::ptr::null_mut(),
            )
        };
        if audio.is_null() {
            return Err(
                "tts.piper:ERR_PIPER_GENERATE_FAILED:Piper synthesis returned no audio"
                    .to_owned(),
            );
        }
        let (pcm16le, sample_rate) = unsafe {
            let n = (*audio).n.max(0) as usize;
            let rate = (*audio).sample_rate;
            let mut pcm = Vec::with_capacity(n * 2);
            if !(*audio).samples.is_null() {
                let samples = std::slice::from_raw_parts((*audio).samples, n);
                for sample in samples {
                    let clamped = sample.clamp(-1.0, 1.0);
                    pcm.extend_from_slice(&((clamped * 32767.0) as i16).to_le_bytes());
                }
            }
            (pcm, rate)
        };
        unsafe { SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio) };
        if pcm16le.is_empty() || sample_rate <= 0 {
            return Err(
                "tts.piper:ERR_PIPER_GENERATE_FAILED:Piper synthesis returned empty audio"
                    .to_owned(),
            );
        }
        Ok(PiperAudio {
            pcm16le,
            sample_rate: sample_rate as u32,
        })
    }

    pub fn release() {
        if let Ok(mut guard) = global().lock() {
            *guard = None;
        }
    }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod imp {
    use super::PiperAudio;
    use std::path::Path;

    pub fn synthesize(_dir: &Path, _sentences: &[Vec<i32>]) -> Result<PiperAudio, String> {
        Err("tts.piper:ERR_PIPER_UNSUPPORTED_PLATFORM:Piper TTS requires iOS or Android".to_owned())
    }

    pub fn release() {}
}

pub use imp::{release, synthesize};

/// Resolve a virtual sandbox model directory (`/home/voice-models/piper`)
/// to the real app-data path, mirroring the Whisper/LLM resolution.
pub fn resolve_model_dir(node_compat_files_dir: &Path, raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("tts.piper:ERR_PIPER_PATH:Empty model directory".to_owned());
    }
    if trimmed != "/home" && !trimmed.starts_with("/home/") {
        return Ok(PathBuf::from(trimmed));
    }
    if trimmed.contains('\0') || trimmed.contains('\\') || trimmed.split('/').any(|p| p == "..") {
        return Err("tts.piper:ERR_PIPER_PATH:Invalid sandbox model directory".to_owned());
    }
    let rel = trimmed.trim_start_matches('/');
    Ok(node_compat_files_dir.join(rel))
}
