type Handle = *mut c_void;
type SetInt = unsafe extern "C" fn(Handle, i32);
type ResultCall = unsafe extern "C" fn(Handle) -> i32;
type GetInt = unsafe extern "C" fn(Handle) -> i32;
type GetLong = unsafe extern "C" fn(Handle) -> i64;
type Transfer = unsafe extern "C" fn(Handle, *mut c_void, i32, i64) -> i32;

#[link(name = "dl")]
unsafe extern "C" {
    fn dlopen(name: *const c_char, flags: i32) -> Handle;
    fn dlsym(handle: Handle, name: *const c_char) -> Handle;
}

struct Api {
    create: unsafe extern "C" fn(*mut Handle) -> i32,
    delete: ResultCall,
    set_direction: SetInt,
    set_rate: SetInt,
    set_channels: SetInt,
    set_format: SetInt,
    set_usage: Option<SetInt>,
    set_input_preset: Option<SetInt>,
    set_session_id: Option<SetInt>,
    get_session_id: Option<GetInt>,
    open: unsafe extern "C" fn(Handle, *mut Handle) -> i32,
    close: ResultCall,
    start: ResultCall,
    stop: ResultCall,
    pause: ResultCall,
    flush: ResultCall,
    state: GetInt,
    wait: unsafe extern "C" fn(Handle, i32, *mut i32, i64) -> i32,
    rate: GetInt,
    channels: GetInt,
    format: GetInt,
    device: GetInt,
    read: Transfer,
    write: Transfer,
    frames_written: GetLong,
    frames_read: GetLong,
}

static API: OnceLock<Result<Api, String>> = OnceLock::new();

impl Api {
    fn transition_output(
        &self,
        handle: Handle,
        running: &AtomicBool,
        operation: &str,
        request: ResultCall,
        expected: i32,
    ) -> Result<(), (String, String)> {
        let failure = |code, state| {
            (
                format!("AAUDIO_{code}"),
                format!(
                    "AAudio output {operation}: result={code}, state={state}, expected={expected}"
                ),
            )
        };
        // A route/device switch (system TTS starting, dock/Bluetooth) can
        // disconnect the stream at any point in pause/flush/start. That is
        // not a fatal turn failure: report it as AAUDIO_ERROR_DISCONNECTED
        // so the output worker reopens the stream on the current route,
        // exactly like the write/read disconnect path (fix3/fix4). Before
        // this, pause on a disconnected stream (state 13) waited out the
        // full deadline and failed the whole cascaded session with
        // AAUDIO_-885 (TIMEOUT) even though the answer was generated.
        let disconnected = |code, state| {
            (
                format!("AAUDIO_{AAUDIO_ERROR_DISCONNECTED}"),
                format!(
                    "AAudio output {operation}: stream disconnected \
                     (result={code}, state={state}, expected={expected})"
                ),
            )
        };
        let state = unsafe { (self.state)(handle) };
        if transition_reached(state, expected) {
            return Ok(());
        }
        if stream_dead(state) {
            return Err(disconnected(AAUDIO_ERROR_DISCONNECTED, state));
        }
        let result = unsafe { request(handle) };
        if result != 0 {
            let state = unsafe { (self.state)(handle) };
            if transition_reached(state, expected) {
                return Ok(());
            }
            if stream_dead(state) || recoverable_stream_error(result) {
                return Err(disconnected(result, state));
            }
            return Err(failure(result, state));
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
        loop {
            if !running.load(Ordering::Acquire) {
                return Ok(());
            }
            let state = unsafe { (self.state)(handle) };
            if transition_reached(state, expected) {
                return Ok(());
            }
            if stream_dead(state) {
                return Err(disconnected(AAUDIO_ERROR_DISCONNECTED, state));
            }
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                return Err(failure(AAUDIO_ERROR_TIMEOUT, state));
            }
            let mut next = state;
            let result =
                unsafe { (self.wait)(handle, state, &mut next, remaining.as_nanos() as i64) };
            if result != 0 && result != AAUDIO_ERROR_TIMEOUT {
                if stream_dead(next) || recoverable_stream_error(result) {
                    return Err(disconnected(result, next));
                }
                return Err(failure(result, next));
            }
        }
    }

    fn clear_output(&self, handle: Handle, running: &AtomicBool) -> Result<(), (String, String)> {
        for (operation, request, expected) in [
            ("pause", self.pause, 6), // PAUSED
            ("flush", self.flush, 8), // FLUSHED
            ("start", self.start, 4), // STARTED
        ] {
            if !running.load(Ordering::Acquire) {
                break;
            }
            self.transition_output(handle, running, operation, request, expected)?;
        }
        Ok(())
    }

    fn get() -> Result<&'static Self, String> {
        API.get_or_init(Self::load).as_ref().map_err(Clone::clone)
    }
    fn load() -> Result<Self, String> {
        // The handle deliberately lives for the process lifetime. Function
        // pointers must remain valid until the last audio worker exits.
        unsafe {
            let library = dlopen(c"libaaudio.so".as_ptr(), 2);
            if library.is_null() {
                return Err("Native voice audio requires Android API 26 or later".into());
            }
            fn symbol(library: Handle, name: &CStr) -> Result<Handle, String> {
                let pointer = unsafe { dlsym(library, name.as_ptr()) };
                if pointer.is_null() {
                    Err("Native AAudio API unavailable on this Android version".into())
                } else {
                    Ok(pointer)
                }
            }
            macro_rules! required {
                ($name:literal, $ty:ty) => {
                    std::mem::transmute::<Handle, $ty>(symbol(library, $name)?)
                };
            }
            macro_rules! optional {
                ($name:literal, $ty:ty) => {{
                    let p = dlsym(library, $name.as_ptr());
                    if p.is_null() {
                        None
                    } else {
                        Some(std::mem::transmute::<Handle, $ty>(p))
                    }
                }};
            }
            Ok(Self {
                create: required!(
                    c"AAudio_createStreamBuilder",
                    unsafe extern "C" fn(*mut Handle) -> i32
                ),
                delete: required!(c"AAudioStreamBuilder_delete", ResultCall),
                set_direction: required!(c"AAudioStreamBuilder_setDirection", SetInt),
                set_rate: required!(c"AAudioStreamBuilder_setSampleRate", SetInt),
                set_channels: required!(c"AAudioStreamBuilder_setChannelCount", SetInt),
                set_format: required!(c"AAudioStreamBuilder_setFormat", SetInt),
                set_usage: optional!(c"AAudioStreamBuilder_setUsage", SetInt),
                set_input_preset: optional!(c"AAudioStreamBuilder_setInputPreset", SetInt),
                set_session_id: optional!(c"AAudioStreamBuilder_setSessionId", SetInt),
                get_session_id: optional!(c"AAudioStream_getSessionId", GetInt),
                open: required!(
                    c"AAudioStreamBuilder_openStream",
                    unsafe extern "C" fn(Handle, *mut Handle) -> i32
                ),
                close: required!(c"AAudioStream_close", ResultCall),
                start: required!(c"AAudioStream_requestStart", ResultCall),
                stop: required!(c"AAudioStream_requestStop", ResultCall),
                pause: required!(c"AAudioStream_requestPause", ResultCall),
                flush: required!(c"AAudioStream_requestFlush", ResultCall),
                state: required!(c"AAudioStream_getState", GetInt),
                wait: required!(
                    c"AAudioStream_waitForStateChange",
                    unsafe extern "C" fn(Handle, i32, *mut i32, i64) -> i32
                ),
                rate: required!(c"AAudioStream_getSampleRate", GetInt),
                channels: required!(c"AAudioStream_getChannelCount", GetInt),
                format: required!(c"AAudioStream_getFormat", GetInt),
                device: required!(c"AAudioStream_getDeviceId", GetInt),
                read: required!(c"AAudioStream_read", Transfer),
                write: required!(c"AAudioStream_write", Transfer),
                frames_written: required!(c"AAudioStream_getFramesWritten", GetLong),
                frames_read: required!(c"AAudioStream_getFramesRead", GetLong),
            })
        }
    }

    fn stream(
        &'static self,
        input: bool,
        system: bool,
        normal_mode: bool,
    ) -> Result<Stream, String> {
        let rate = if input {
            pcm::CAPTURE_RATE
        } else {
            pcm::PLAYBACK_RATE
        };
        let preset = if system { 7 } else { 1 };
        self.open_exact(input, rate, 1, preset, system, normal_mode)
    }

    fn open_exact(
        &'static self,
        input: bool,
        rate: u32,
        channels: u32,
        preset: i32,
        allocate_session: bool,
        normal_mode: bool,
    ) -> Result<Stream, String> {
        unsafe {
            let mut builder = ptr::null_mut();
            if (self.create)(&mut builder) != 0 || builder.is_null() {
                return Err("Cannot create native voice audio stream".into());
            }
            (self.set_direction)(builder, if input { 1 } else { 0 });
            (self.set_rate)(builder, rate as i32);
            (self.set_channels)(builder, channels as i32);
            (self.set_format)(builder, 1); // AAUDIO_FORMAT_PCM_I16
            if input {
                if let Some(set) = self.set_input_preset {
                    set(builder, preset);
                }
                if allocate_session && let Some(set) = self.set_session_id {
                    set(builder, 0); // AAUDIO_SESSION_ID_ALLOCATE
                }
            } else if let Some(set) = self.set_usage {
                // USAGE_MEDIA = 1 in MODE_NORMAL, USAGE_VOICE_COMMUNICATION = 2 in comm mode.
                set(builder, if normal_mode { 1 } else { 2 });
            }
            let mut handle = ptr::null_mut();
            let result = (self.open)(builder, &mut handle);
            (self.delete)(builder);
            if result != 0 || handle.is_null() {
                return Err(format!(
                    "Native {} device unavailable ({result}); check permission and route",
                    if input { "microphone" } else { "speaker" }
                ));
            }
            let stream = Stream {
                handle: handle as usize,
                api: self,
            };
            if (self.rate)(handle) != rate as i32
                || (self.channels)(handle) != channels as i32
                || (self.format)(handle) != 1
            {
                return Err("Native device cannot provide the requested PCM format".into());
            }
            let status = (self.start)(handle);
            if status != 0 {
                return Err(format!("AAudioStream_requestStart failed ({status})"));
            }
            Ok(stream)
        }
    }

    fn open_stereo_or_mono_input(
        &'static self,
        stereo_preferred: bool,
    ) -> Result<(Stream, u32, u32, String, String), String> {
        if stereo_preferred {
            // Phase-0 verified order on Android MODE_NORMAL: CAMCORDER 48k 2ch -> UNPROCESSED 48k 2ch.
            for (preset, _label) in [(5, "camcorder"), (9, "unprocessed")] {
                if let Ok(stream) = self.open_exact(true, 48_000, 2, preset, false, true) {
                    return Ok((stream, 48_000, 2, String::new(), String::new()));
                }
            }
            let mono = self.open_exact(true, pcm::CAPTURE_RATE, 1, 1, false, true)?;
            return Ok((
                mono,
                pcm::CAPTURE_RATE,
                1,
                "ERR_DOA_MONO_FALLBACK".into(),
                "Device rejected 48 kHz stereo input; fell back to 16 kHz mono".into(),
            ));
        }
        let mono = self.open_exact(true, pcm::CAPTURE_RATE, 1, 1, false, false)?;
        Ok((mono, pcm::CAPTURE_RATE, 1, String::new(), String::new()))
    }
}

struct Stream {
    handle: usize,
    api: &'static Api,
}

/// AAUDIO_ERROR_DISCONNECTED: the route/device changed under a live stream
/// (dock/Bluetooth, communication-device switch when system TTS starts).
/// The stream is dead, but the session is not: reopening on the new route
/// recovers capture/playback without failing the whole cascaded turn.
const AAUDIO_ERROR_DISCONNECTED: i32 = -899;
/// AAUDIO_ERROR_INVALID_STATE: operation not valid for the stream's current
/// state. On a live started stream this means the stream died underneath us
/// (e.g. pause/write after a route switch), so it recovers the same way.
const AAUDIO_ERROR_INVALID_STATE: i32 = -895;
/// AAUDIO_ERROR_TIMEOUT (waitForStateChange / transfer deadline). Note this
/// is -885, not INVALID_STATE; fix4's on-device failure was a pause wait
/// timing out on a disconnected stream (state 13, expected 6 = PAUSED).
const AAUDIO_ERROR_TIMEOUT: i32 = -885;
/// Stream states (AAudio.h): CLOSING/CLOSED/DISCONNECTED can never reach a
/// pause/flush/start target again; waiting only burns the deadline.
const AAUDIO_STREAM_STATE_CLOSING: i32 = 11;
const AAUDIO_STREAM_STATE_CLOSED: i32 = 12;
const AAUDIO_STREAM_STATE_DISCONNECTED: i32 = 13;
/// Bound consecutive recoveries so a flapping route still fails transparently
/// instead of looping forever. Reset after any successful transfer.
const MAX_DISCONNECT_RECOVERIES: u32 = 5;

fn stream_dead(state: i32) -> bool {
    matches!(
        state,
        AAUDIO_STREAM_STATE_CLOSING
            | AAUDIO_STREAM_STATE_CLOSED
            | AAUDIO_STREAM_STATE_DISCONNECTED
    )
}

/// Whether `state` already satisfies a clear_output transition target,
/// including states further along the pause -> flush -> start sequence
/// (PAUSED=6, FLUSHING=7, FLUSHED=8, STARTING=3, STARTED=4), so a redundant
/// request on an already-transitioned stream is a no-op, not an error.
fn transition_reached(state: i32, expected: i32) -> bool {
    match expected {
        6 => matches!(state, 6 | 7 | 8),
        4 => matches!(state, 3 | 4),
        _ => state == expected,
    }
}

fn recoverable_stream_error(code: i32) -> bool {
    matches!(code, AAUDIO_ERROR_DISCONNECTED | AAUDIO_ERROR_INVALID_STATE)
}

fn recoverable_disconnect(code: i32, consecutive_recoveries: u32) -> bool {
    recoverable_stream_error(code) && consecutive_recoveries < MAX_DISCONNECT_RECOVERIES
}

#[cfg(test)]
mod aaudio_state_tests {
    use super::*;

    #[test]
    fn error_and_state_constants_match_aaudio_header() {
        // AAudio.h: BASE=-900, DISCONNECTED=-899, INVALID_STATE=-895,
        // TIMEOUT=-885; states PAUSED=6, FLUSHED=8, DISCONNECTED=13.
        assert_eq!(AAUDIO_ERROR_DISCONNECTED, -899);
        assert_eq!(AAUDIO_ERROR_INVALID_STATE, -895);
        assert_eq!(AAUDIO_ERROR_TIMEOUT, -885);
        assert!(stream_dead(AAUDIO_STREAM_STATE_DISCONNECTED));
        assert!(!stream_dead(4)); // STARTED
        assert!(transition_reached(8, 6)); // FLUSHED satisfies pause
        assert!(!transition_reached(13, 6)); // DISCONNECTED never pauses
        assert!(recoverable_disconnect(AAUDIO_ERROR_INVALID_STATE, 0));
        assert!(!recoverable_disconnect(
            AAUDIO_ERROR_DISCONNECTED,
            MAX_DISCONNECT_RECOVERIES
        ));
    }
}

/// Reopen a disconnected stream with a few spaced attempts. Returns None
/// when stopping, when Android reported a real interruption (focus loss /
/// activity paused, already recorded via `fail`), or when every attempt
/// failed; the caller then keeps the original fatal error path.
fn reopen_stream(
    running: &AtomicBool,
    shared: &SharedAudio,
    mut open: impl FnMut() -> Result<Stream, String>,
) -> Option<Stream> {
    for attempt in 0..3 {
        if !running.load(Ordering::Acquire) || report_interruption(shared) {
            return None;
        }
        match open() {
            Ok(stream) => return Some(stream),
            Err(_) => {
                thread::sleep(std::time::Duration::from_millis(200 * (attempt + 1)));
            }
        }
    }
    None
}

struct PlayedChunk {
    end_frame: i64,
    samples: usize,
    cue_samples: usize,
}

fn retire_played(
    shared: &SharedAudio,
    chunks: &mut VecDeque<PlayedChunk>,
    frame: i64,
    generation: u64,
) {
    if let Ok(mut state) = shared.lock() {
        if state.generation != generation {
            chunks.clear();
            return;
        }
        let mut retired = false;
        while chunks.front().is_some_and(|chunk| chunk.end_frame <= frame) {
            let chunk = chunks.pop_front().unwrap();
            state.pending_samples = state.pending_samples.saturating_sub(chunk.samples);
            state.cue_pending_samples = state.cue_pending_samples.saturating_sub(chunk.cue_samples);
            retired = true;
        }
        if retired {
            if state.cue_pending_samples == 0 {
                state.cue_has_speech = false;
            }
            state.sync_wake_ring_flags();
        }
    }
}
impl Drop for Stream {
    fn drop(&mut self) {
        unsafe {
            (self.api.stop)(self.handle as Handle);
            (self.api.close)(self.handle as Handle);
        }
    }
}
