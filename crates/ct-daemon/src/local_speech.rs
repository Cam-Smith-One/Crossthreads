//! Local desktop dictation. Accept bounded PCM and send only its canonical WAV to the native helper.
mod live;
use crate::Response;
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const SAMPLES_PER_SEC: usize = 16_000;
const MAX_PCM: usize = 40 * SAMPLES_PER_SEC * 2;
const MAX_WAV: usize = MAX_PCM + 16 * 1024;
const PCM_FORMAT: &[u8] = &[1, 0, 1, 0, 128, 62, 0, 0, 0, 125, 0, 0, 2, 0, 16, 0];
static IN_USE: Mutex<()> = Mutex::new(());
static STATUS: Mutex<Option<(Instant, bool)>> = Mutex::new(None);

fn canonical_wav(encoded: &str) -> Result<Vec<u8>> {
    ensure!(
        encoded.len() <= MAX_WAV.div_ceil(3) * 4,
        "Recording exceeds the 40-second limit."
    );
    let bytes = STANDARD
        .decode(encoded)
        .context("Invalid base64 recording.")?;
    ensure!(
        bytes.len() >= 44
            && bytes.len() <= MAX_WAV
            && &bytes[..4] == b"RIFF"
            && &bytes[8..12] == b"WAVE",
        "Invalid WAV recording."
    );
    let u32_at = |p: usize| u32::from_le_bytes(bytes[p..p + 4].try_into().unwrap()) as usize;
    ensure!(u32_at(4) == bytes.len() - 8, "Invalid WAV length.");
    let mut format = false;
    let mut pcm = None;
    let mut i = 12;
    while i < bytes.len() {
        ensure!(bytes.len() - i >= 8, "Incomplete WAV chunk.");
        let size = u32_at(i + 4);
        let start = i + 8;
        ensure!(size <= bytes.len() - start, "Incomplete WAV data.");
        let chunk = &bytes[start..start + size];
        match &bytes[i..i + 4] {
            b"fmt " => {
                ensure!(
                    !format && chunk == PCM_FORMAT,
                    "Use 16 kHz mono 16-bit PCM."
                );
                format = true;
            }
            b"data" => {
                ensure!(
                    pcm.is_none() && !chunk.is_empty() && size % 2 == 0 && size <= MAX_PCM,
                    "Invalid PCM length (40 seconds maximum)."
                );
                pcm = Some(chunk);
            }
            _ => {}
        }
        i = start + size + size % 2;
        ensure!(i <= bytes.len(), "Missing WAV chunk padding.");
    }
    let pcm = pcm.context("Missing WAV samples.")?;
    ensure!(format, "Missing PCM format.");
    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + pcm.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt \x10\0\0\0");
    out.extend_from_slice(PCM_FORMAT);
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    out.extend_from_slice(pcm);
    Ok(out)
}

pub(crate) fn live_exchange(id: &str, action: &str, pcm: Option<&str>) -> Result<Response> {
    live::exchange(id, action, pcm)
}

pub(crate) fn status() -> Response {
    let mut cached = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, available)) = *cached {
        if at.elapsed() < Duration::from_secs(60) {
            return Response::LocalSpeechStatus { available };
        }
    }
    let available = native(None).is_ok_and(|s| s == "available");
    *cached = Some((Instant::now(), available));
    Response::LocalSpeechStatus { available }
}

pub(crate) fn transcribe(encoded: &str) -> Result<Response> {
    let _busy = IN_USE
        .try_lock()
        .map_err(|_| anyhow::anyhow!("Local dictation is busy. Try again shortly."))?;
    let wav = canonical_wav(encoded)?;
    let text = native(Some(&wav))?;
    ensure!(
        !text.is_empty(),
        "No speech was recognized. Try recording again."
    );
    Ok(Response::LocalSpeechTranscript { text })
}

#[cfg(not(target_os = "macos"))]
fn native(_: Option<&[u8]>) -> Result<String> {
    bail!("On-device dictation requires a supported Mac with an installed speech model.")
}

#[cfg(target_os = "macos")]
fn native(audio: Option<&[u8]>) -> Result<String> {
    use std::{
        fs,
        io::{Read, Seek, SeekFrom},
        os::unix::fs::PermissionsExt,
        process::{Command, Stdio},
    };
    const BINARY: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/ct-local-speech"));
    ensure!(
        !BINARY.is_empty(),
        "This build does not include on-device dictation."
    );
    let temp = tempfile::Builder::new()
        .prefix("ct-speech-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir()?;
    let helper = temp.path().join("ct-local-speech");
    fs::write(&helper, BINARY)?;
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o700))?;
    let mut command = Command::new(helper);
    if let Some(wav) = audio {
        let file = temp.path().join("input.wav");
        fs::write(&file, wav)?;
        command.arg(file);
    } else {
        command.arg("--status");
    }
    let mut output = tempfile::tempfile()?;
    let mut child = command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(output.try_clone()?)
        .spawn()
        .context("On-device dictation requires macOS 26 or newer.")?;
    let deadline = Instant::now() + Duration::from_secs(if audio.is_some() { 60 } else { 8 });
    loop {
        if let Some(status) = child.try_wait()? {
            ensure!(status.success(), "Local speech recognition is unavailable. Check the installed speech model and macOS version.");
            break;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            bail!("On-device dictation timed out.");
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    ensure!(
        output.metadata()?.len() <= 16 * 1024,
        "Unexpected transcript length."
    );
    output.seek(SeekFrom::Start(0))?;
    let mut text = String::new();
    output.read_to_string(&mut text)?;
    Ok(text.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(samples: &[u8]) -> Vec<u8> {
        let mut wave = b"RIFF".to_vec();
        wave.extend_from_slice(&(36 + samples.len() as u32).to_le_bytes());
        wave.extend_from_slice(b"WAVEfmt \x10\0\0\0");
        wave.extend_from_slice(PCM_FORMAT);
        wave.extend_from_slice(b"data");
        wave.extend_from_slice(&(samples.len() as u32).to_le_bytes());
        wave.extend_from_slice(samples);
        wave
    }

    #[test]
    fn dictation_is_unavailable_to_paired_phones_and_federated_peers() {
        let phone = crate::phone::PhoneInfo {
            id: "test".into(),
            name: "Test phone".into(),
            created: 0,
            last_seen: 0,
            can_post: true,
        };
        for request in [
            crate::Request::LocalSpeechStatus,
            crate::Request::TranscribeLocalSpeech { wav: String::new() },
        ] {
            assert!(crate::phone::allowed(&request, &phone).is_err());
            assert!(!request.is_peer_request());
        }
    }

    #[test]
    fn accepts_pcm_and_strips_ancillary_chunks() {
        let expected = wav(&[1, 0, 2, 0]);
        let mut padded = expected.clone();
        padded.splice(36..36, *b"JUNK\x01\0\0\0z\0");
        let len = padded.len() as u32 - 8;
        padded[4..8].copy_from_slice(&len.to_le_bytes());
        assert_eq!(canonical_wav(&STANDARD.encode(padded)).unwrap(), expected);
    }

    #[test]
    fn rejects_bad_format_or_truncated_and_oversize_recordings() {
        let mut stereo = wav(&[1, 0]);
        stereo[22] = 2;
        let mut truncated = wav(&[1, 0]);
        truncated.pop();
        for bad in [
            stereo,
            truncated,
            wav(&[]),
            wav(&[0]),
            wav(&vec![0; MAX_PCM + 2]),
        ] {
            assert!(canonical_wav(&STANDARD.encode(bad)).is_err());
        }
        assert!(canonical_wav("!").is_err());
        assert!(canonical_wav(&"A".repeat(MAX_WAV.div_ceil(3) * 4 + 1)).is_err());
    }
}
