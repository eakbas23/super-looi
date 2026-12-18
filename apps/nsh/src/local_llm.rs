//! Musti local brain: Qwen2.5-3B-Instruct GGUF via llama.cpp (Android arm64).
//!
//! TS starts a generation with `start`, then polls for streamed pieces
//! (same shape as the native model downloader). One generation at a time;
//! the native shim caches model+context between turns and frees them on
//! `release`, wired to the existing release-model-memory action so the
//! 8 GB Poco can reclaim ~2.3 GB when the brain is not in use.

use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

/// Process-wide brain instance shared by the native dispatch arms.
pub fn global() -> &'static LocalLlm {
    static INSTANCE: OnceLock<LocalLlm> = OnceLock::new();
    INSTANCE.get_or_init(LocalLlm::new)
}

#[derive(Default)]
struct Inner {
    running: bool,
    pieces: Vec<String>,
    done: bool,
    error: Option<String>,
}

pub struct LocalLlm {
    inner: Arc<Mutex<Inner>>,
    cancel: Arc<AtomicI32>,
}

impl Default for LocalLlm {
    fn default() -> Self {
        Self::new()
    }
}

impl LocalLlm {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner::default())),
            cancel: Arc::new(AtomicI32::new(0)),
        }
    }

    /// Starts generation on a worker thread. Errors if one is already running.
    pub fn start(
        &self,
        model_path: String,
        prompt: String,
        max_tokens: i32,
        n_ctx: i32,
        n_threads: i32,
    ) -> Result<(), String> {
        {
            let mut inner = self.inner.lock().map_err(|_| "local llm lock poisoned")?;
            if inner.running {
                return Err(
                    "llm.local:ERR_LOCAL_LLM_BUSY:Local brain is already generating".to_owned(),
                );
            }
            *inner = Inner {
                running: true,
                ..Inner::default()
            };
        }
        self.cancel.store(0, Ordering::SeqCst);
        let inner = Arc::clone(&self.inner);
        let cancel = Arc::clone(&self.cancel);
        std::thread::spawn(move || {
            let result = native::generate(
                &model_path,
                &prompt,
                max_tokens,
                n_ctx,
                n_threads,
                &inner,
                &cancel,
            );
            if let Ok(mut state) = inner.lock() {
                state.running = false;
                state.done = true;
                if let Err(message) = result {
                    state.error = Some(message);
                }
            }
        });
        Ok(())
    }

    /// Drains streamed pieces since the last poll.
    pub fn poll(&self) -> (Vec<String>, bool, Option<String>) {
        match self.inner.lock() {
            Ok(mut inner) => {
                let pieces = std::mem::take(&mut inner.pieces);
                (pieces, inner.done, inner.error.clone())
            }
            Err(_) => (Vec::new(), true, Some("local llm lock poisoned".to_owned())),
        }
    }

    pub fn cancel(&self) {
        self.cancel.store(1, Ordering::SeqCst);
    }

    pub fn release(&self) {
        self.cancel();
        native::release();
    }
}

#[cfg(all(target_os = "android", target_arch = "aarch64"))]
mod native {
    use super::{Arc, AtomicI32, Inner, Mutex};
    use std::ffi::{CString, c_char, c_int, c_void};

    type PieceCallback = extern "C" fn(*const c_char, *mut c_void);

    unsafe extern "C" {
        fn musti_llama_generate(
            model_path: *const c_char,
            prompt: *const c_char,
            max_tokens: c_int,
            n_ctx: c_int,
            n_threads: c_int,
            cb: PieceCallback,
            userdata: *mut c_void,
            cancel_flag: *const c_int,
            err: *mut c_char,
            err_cap: c_int,
        ) -> c_int;
        fn musti_llama_release();
    }

    extern "C" fn on_piece(piece: *const c_char, userdata: *mut c_void) {
        if piece.is_null() || userdata.is_null() {
            return;
        }
        // userdata is the Arc<Mutex<Inner>> kept alive by generate() below.
        let inner = unsafe { &*(userdata as *const Mutex<Inner>) };
        let text = unsafe { std::ffi::CStr::from_ptr(piece) }
            .to_string_lossy()
            .into_owned();
        if !text.is_empty() {
            if let Ok(mut state) = inner.lock() {
                state.pieces.push(text);
            }
        }
    }

    pub fn generate(
        model_path: &str,
        prompt: &str,
        max_tokens: i32,
        n_ctx: i32,
        n_threads: i32,
        inner: &Arc<Mutex<Inner>>,
        cancel: &Arc<AtomicI32>,
    ) -> Result<(), String> {
        let model_c = CString::new(model_path)
            .map_err(|_| "llm.local:ERR_LOCAL_LLM_PATH:Invalid model path".to_owned())?;
        let prompt_c = CString::new(prompt)
            .map_err(|_| "llm.local:ERR_LOCAL_LLM_PROMPT:Invalid prompt".to_owned())?;
        // Large enough for the shim's diagnostic (backend count, model size,
        // llama.cpp log tail) so failures are self-explaining on device.
        let mut err = [0u8; 2048];
        let rc = unsafe {
            musti_llama_generate(
                model_c.as_ptr(),
                prompt_c.as_ptr(),
                max_tokens,
                n_ctx,
                n_threads,
                on_piece,
                Arc::as_ptr(inner) as *mut c_void,
                cancel.as_ptr(),
                err.as_mut_ptr() as *mut c_char,
                err.len() as c_int,
            )
        };
        if rc == 0 {
            Ok(())
        } else {
            let message = String::from_utf8_lossy(&err)
                .trim_end_matches('\0')
                .to_owned();
            Err(format!(
                "llm.local:ERR_LOCAL_LLM_GENERATE:{}",
                if message.is_empty() {
                    "llama.cpp generation failed"
                } else {
                    &message
                }
            ))
        }
    }

    pub fn release() {
        unsafe { musti_llama_release() }
    }
}

#[cfg(not(all(target_os = "android", target_arch = "aarch64")))]
mod native {
    use super::{Arc, AtomicI32, Inner, Mutex};

    pub fn generate(
        _model_path: &str,
        _prompt: &str,
        _max_tokens: i32,
        _n_ctx: i32,
        _n_threads: i32,
        _inner: &Arc<Mutex<Inner>>,
        _cancel: &Arc<AtomicI32>,
    ) -> Result<(), String> {
        Err("llm.local:ERR_LOCAL_LLM_UNSUPPORTED:Local brain needs Android arm64".to_owned())
    }

    pub fn release() {}
}
