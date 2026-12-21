//! One bounded desktop transcription stream, with no audio written to disk.
use super::*;

#[cfg(not(target_os = "macos"))]
pub(super) fn exchange(_: &str, _: &str, _: Option<&str>) -> Result<Response> {
    bail!("Live on-device transcription requires a supported Mac.");
}

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use std::{
        fs,
        io::{BufRead, BufReader, Write},
        os::unix::fs::PermissionsExt,
        process::{ChildStdin, Command, Stdio},
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
        thread,
    };

    const CHUNK_BYTES: usize = 9600;
    const LIFETIME: Duration = Duration::from_secs(55);
    static STREAM: Mutex<Option<Stream>> = Mutex::new(None);

    #[derive(Default)]
    struct Transcript {
        text: String,
        done: bool,
        failed: bool,
    }

    struct Stream {
        id: String,
        input: Option<ChildStdin>,
        transcript: Arc<Mutex<Transcript>>,
        cancelled: Arc<AtomicBool>,
        bytes: usize,
    }

    impl Drop for Stream {
        fn drop(&mut self) {
            self.cancelled.store(true, Ordering::Relaxed);
        }
    }

    fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn start(id: &str) -> Result<Stream> {
        const BINARY: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/ct-local-speech"));
        ensure!(
            !BINARY.is_empty(),
            "This build does not include on-device dictation."
        );
        let temp = tempfile::Builder::new()
            .prefix("ct-live-speech-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir()?;
        let helper = temp.path().join("ct-local-speech");
        fs::write(&helper, BINARY)?;
        fs::set_permissions(&helper, fs::Permissions::from_mode(0o700))?;
        let mut child = Command::new(helper)
            .arg("--stream")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let input = child.stdin.take().context("Missing speech input.")?;
        let output = child.stdout.take().context("Missing speech output.")?;
        let transcript = Arc::new(Mutex::new(Transcript::default()));
        let cancelled = Arc::new(AtomicBool::new(false));
        let reader = {
            let transcript = transcript.clone();
            thread::spawn(move || {
                for line in BufReader::new(output).lines().map_while(Result::ok) {
                    if line.len() <= 32 * 1024 {
                        if let Ok(text) = serde_json::from_str::<String>(&line) {
                            lock(&transcript).text = text;
                        }
                    }
                }
            })
        };
        {
            let transcript = transcript.clone();
            let cancelled = cancelled.clone();
            thread::spawn(move || {
                let deadline = Instant::now() + LIFETIME;
                let success = loop {
                    if let Ok(Some(status)) = child.try_wait() {
                        break status.success();
                    }
                    if cancelled.load(Ordering::Relaxed) || Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        break false;
                    }
                    thread::sleep(Duration::from_millis(20));
                };
                let _ = reader.join();
                let mut result = lock(&transcript);
                result.failed = !success;
                result.done = true;
                drop(temp);
            });
        }
        Ok(Stream {
            id: id.into(),
            input: Some(input),
            transcript,
            cancelled,
            bytes: 0,
        })
    }

    pub fn exchange(id: &str, action: &str, pcm: Option<&str>) -> Result<Response> {
        ensure!(
            id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'),
            "Invalid transcription stream ID."
        );
        let mut slot = lock(&STREAM);
        if action == "start" {
            ensure!(
                !slot
                    .as_ref()
                    .is_some_and(|stream| stream.id != id && !lock(&stream.transcript).done),
                "A live transcription is already open."
            );
            if !slot.as_ref().is_some_and(|stream| stream.id == id) {
                *slot = Some(start(id)?);
            }
        }
        if action == "cancel" {
            if slot.as_ref().is_some_and(|stream| stream.id == id) {
                *slot = None;
            }
            return Ok(Response::LiveSpeechTranscript {
                text: String::new(),
                done: true,
            });
        }
        let stream = slot
            .as_mut()
            .filter(|stream| stream.id == id)
            .context("Live transcription is closed.")?;
        match action {
            "append" => {
                let pcm = pcm.context("Missing audio chunk.")?;
                ensure!(
                    pcm.len() <= CHUNK_BYTES.div_ceil(3) * 4,
                    "Audio chunk is too large."
                );
                let bytes = STANDARD.decode(pcm).context("Invalid audio chunk.")?;
                ensure!(
                    bytes.len() <= CHUNK_BYTES
                        && bytes.len() % 2 == 0
                        && stream.bytes + bytes.len() <= MAX_PCM,
                    "Invalid audio length."
                );
                stream
                    .input
                    .as_mut()
                    .context("Live transcription has finished accepting audio.")?
                    .write_all(&bytes)?;
                stream.bytes += bytes.len();
            }
            "finish" => {
                stream.input.take();
            }
            "start" | "poll" => {}
            _ => bail!("Unknown live transcription action."),
        }
        let result = lock(&stream.transcript);
        ensure!(
            !result.failed,
            "Live on-device transcription is unavailable."
        );
        Ok(Response::LiveSpeechTranscript {
            text: result.text.clone(),
            done: result.done,
        })
    }
}

#[cfg(target_os = "macos")]
pub(super) use native::exchange;
