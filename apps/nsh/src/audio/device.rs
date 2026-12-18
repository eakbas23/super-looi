impl VoiceAudio {
    fn resolve_model_dir(&self, raw: &str) -> Result<Option<PathBuf>, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        if trimmed != "/home" && !trimmed.starts_with("/home/") {
            return Ok(Some(PathBuf::from(trimmed)));
        }
        if trimmed.contains('\0') || trimmed.contains('\\') {
            return Err("gate.config:ERR_INVALID_PATH:Invalid sandbox model directory".into());
        }
        let mut rel = PathBuf::new();
        for component in Path::new(trimmed).components() {
            match component {
                Component::RootDir | Component::CurDir => {}
                Component::Normal(part) => rel.push(part),
                Component::ParentDir | Component::Prefix(_) => {
                    return Err("gate.config:ERR_INVALID_PATH:Path traversal '..' is not allowed in model directory".into());
                }
            }
        }
        Ok(Some(self.node_compat_files_dir.join(rel)))
    }

    /// Resolve a sandbox model *file* path (e.g. the local LLM GGUF) to the
    /// real on-device path, exactly like `resolve_model_dir` does for the
    /// Whisper/SenseVoice directories. The TS runtime only knows the virtual
    /// `/home/...` path; native code must never receive it untranslated.
    /// Falls back to a case-insensitive / `.staging` / any-`.gguf` search so
    /// an already-downloaded model is found without re-downloading.
    pub(crate) fn resolve_local_llm_model_path(&self, raw: &str) -> Result<String, String> {
        let resolved = self
            .resolve_model_dir(raw)?
            .ok_or("llm.local:ERR_LOCAL_LLM_PATH:Empty model path")?;
        if resolved.is_file() {
            return Ok(resolved.to_string_lossy().into_owned());
        }
        let parent = resolved.parent().map(Path::to_path_buf);
        let file_name = resolved
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let mut search_dirs: Vec<PathBuf> = Vec::new();
        if let Some(parent) = &parent {
            search_dirs.push(parent.clone());
            if let (Some(grand), Some(name)) = (parent.parent(), parent.file_name()) {
                search_dirs.push(grand.join(".staging").join(name));
            }
        }
        let mut found_names: Vec<String> = Vec::new();
        for dir in &search_dirs {
            let Ok(entries) = std::fs::read_dir(dir) else {
                continue;
            };
            let mut gguf_fallback: Option<PathBuf> = None;
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                found_names.push(format!("{}/{name}", dir.display()));
                if name.eq_ignore_ascii_case(&file_name) {
                    return Ok(path.to_string_lossy().into_owned());
                }
                if name.to_ascii_lowercase().ends_with(".gguf") {
                    gguf_fallback = Some(path);
                }
            }
            if let Some(path) = gguf_fallback {
                return Ok(path.to_string_lossy().into_owned());
            }
        }
        Err(format!(
            "llm.local:ERR_LOCAL_LLM_MODEL_NOT_FOUND:model file not accessible: {} (virtual path: {raw}); searched: {}; found: {}",
            resolved.display(),
            search_dirs
                .iter()
                .map(|d| d.display().to_string())
                .collect::<Vec<_>>()
                .join(", "),
            if found_names.is_empty() {
                "none".to_owned()
            } else {
                found_names.join(", ")
            }
        ))
    }

    fn clear_streams(&mut self) {
        self.system_tts.stop();
        if let Some(mut worker) = self.kws_worker.take() {
            worker.stop(&self.shared);
        }
        if let Some(mut worker) = self.gate_worker.take() {
            worker.stop(&self.shared);
        }
        self.sense_voice.cancel_all_pending();
        self.native.take();
        self.capture = false;
        if let Ok(mut buffers) = self.shared.lock() {
            let mut next = AudioBuffers::default();
            next.wake_doa_enabled = self.wake_doa_enabled;
            *buffers = next;
        }
    }

    fn wake_focus(&self) -> String {
        #[cfg(target_os = "android")]
        if self.owns_session {
            return platform::wake_focus();
        }
        String::new()
    }

    fn start_device(&mut self, capture: bool, resume_focus: bool) -> Result<(), String> {
        if !resume_focus
            && AUDIO_OWNER
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
        {
            return Err("Another voice audio session is active".into());
        }
        self.owns_session = true;
        // Completion handlers from a stopped session retain its old buffers;
        // they can never decrement a subsequent session's playback counters.
        let mut init_buffers = AudioBuffers::default();
        init_buffers.wake_doa_enabled = self.wake_doa_enabled;
        self.shared = Arc::new(Mutex::new(init_buffers));
        if let Ok(mut active) = self.active_shared.lock() {
            *active = self.shared.clone();
        }
        #[cfg(target_os = "android")]
        let started =
            platform::Audio::start(self.shared.clone(), self.aec_mode, capture, resume_focus);
        #[cfg(not(target_os = "android"))]
        let started = platform::Audio::start(self.shared.clone(), self.aec_mode, capture);
        match started {
            Ok(native) => {
                self.native = Some(native);
                self.capture = capture;
                self.device_wake_doa_enabled = self.wake_doa_enabled;
                Ok(())
            }
            Err(error) => {
                if let Ok(mut buffers) = self.shared.lock() {
                    if buffers.error.is_empty() {
                        buffers.error = error.clone();
                    }
                }
                if !(resume_focus
                    && error.starts_with("AUDIO_FOCUS_NOT_READY:")
                    && !self.wake_focus().is_empty())
                {
                    self.release_owner();
                }
                Err(error)
            }
        }
    }

    pub(super) fn apply_wake_doa_enabled(&mut self, enabled: bool) {
        let changed = self.wake_doa_enabled != enabled;
        self.wake_doa_enabled = enabled;
        let (is_kws_standby, wake_ring) = if let Ok(mut buffers) = self.shared.lock() {
            buffers.wake_doa_enabled = enabled;
            if !enabled {
                buffers.detected_wake_doa = None;
                buffers.detected_wake_doa_seq = None;
            }
            buffers.sync_wake_ring_flags();
            (
                buffers.mode == CaptureMode::KwsStandby,
                Some(buffers.wake_ring.clone()),
            )
        } else {
            (false, None)
        };
        if !enabled && let Some(ring) = wake_ring {
            ring.clear();
        }
        if changed
            && is_kws_standby
            && self.native.is_some()
            && self.capture
            && self.aec_mode != aec::AecMode::System
            && self.device_wake_doa_enabled != enabled
        {
            let _ = self.restart_standby_device();
        }
    }

    pub(super) fn take_wake_doa_inner(&mut self, wake_seq: u32) -> Option<WakeDoaSnapshot> {
        let mut buffers = self.shared.lock().ok()?;
        if wake_seq == 0 || buffers.detected_wake_doa_seq == Some(wake_seq) {
            buffers.detected_wake_doa_seq.take();
            buffers.detected_wake_doa.take()
        } else {
            None
        }
    }

    pub(super) fn restart_standby_device(&mut self) -> Result<(), String> {
        let old_shared = self.shared.clone();
        self.native.take();
        let mut init_buffers = AudioBuffers::default();
        init_buffers.wake_doa_enabled = self.wake_doa_enabled;
        init_buffers.switch_mode(CaptureMode::KwsStandby);
        self.shared = Arc::new(Mutex::new(init_buffers));
        if let Ok(mut active) = self.active_shared.lock() {
            *active = self.shared.clone();
        }
        if let Ok(mut prev) = old_shared.lock() {
            prev.retired = true;
            prev.kws_notify.notify_all();
            prev.gate_notify.notify_all();
        }
        #[cfg(target_os = "android")]
        let started = platform::Audio::start(self.shared.clone(), self.aec_mode, true, false);
        #[cfg(not(target_os = "android"))]
        let started = platform::Audio::start(self.shared.clone(), self.aec_mode, true);
        match started {
            Ok(native) => {
                self.native = Some(native);
                self.capture = true;
                self.device_wake_doa_enabled = self.wake_doa_enabled;
                Ok(())
            }
            Err(error) => {
                self.capture = false;
                if let Ok(mut buffers) = self.shared.lock() {
                    if buffers.error.is_empty() {
                        buffers.error = error.clone();
                    }
                    buffers.sync_wake_ring_flags();
                }
                if let Some(mut worker) = self.kws_worker.take() {
                    worker.stop(&self.shared);
                }
                self.release_owner();
                Err(error)
            }
        }
    }

    fn refresh_native(&mut self) {
        if let Some(native) = self.native.as_mut() {
            native.refresh();
        }
        if self.native.is_some()
            && self
                .shared
                .lock()
                .is_ok_and(|state| !state.error.is_empty())
        {
            self.native.take();
            self.capture = false;
            if let Some(mut worker) = self.kws_worker.take() {
                worker.stop(&self.shared);
            }
            if let Some(mut worker) = self.gate_worker.take() {
                worker.stop(&self.shared);
            }
            self.sense_voice.cancel_all_pending();
        }
        if self.native.is_none() && self.owns_session && self.wake_focus().is_empty() {
            #[cfg(target_os = "android")]
            platform::report_focus_end(&self.shared);
            self.release_owner();
        }
    }
    fn release_owner(&mut self) {
        if self.owns_session {
            #[cfg(target_os = "android")]
            platform::release_focus();
            AUDIO_OWNER.store(false, Ordering::Release);
            self.owns_session = false;
        }
    }
}
impl Drop for VoiceAudio {
    fn drop(&mut self) {
        self.stop();
    }
}
