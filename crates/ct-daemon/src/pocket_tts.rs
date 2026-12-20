//! Desktop speech output through the local Kyutai Pocket TTS server.
use crate::Response;
use anyhow::{anyhow, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{io::Read, sync::Mutex, time::Duration};

const BASE: &str = "http://127.0.0.1:18744";
const MAX_AUDIO: usize = 5 * 1024 * 1024;
const ENGLISH_VOICES: &[&str] = &[
    "alba", "marius", "javert", "jean", "fantine", "cosette", "eponine", "azelma",
];
static IN_USE: Mutex<()> = Mutex::new(());

fn agent(seconds: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(Duration::from_secs(seconds))
        .build()
}

fn body(response: ureq::Response, limit: usize) -> Result<Vec<u8>> {
    ensure!(
        response.status() == 200,
        "Unexpected Pocket TTS HTTP status."
    );
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() <= limit,
        "Pocket TTS response exceeds its size limit."
    );
    Ok(bytes)
}

fn ready(agent: &ureq::Agent) -> Result<()> {
    // Both Kyutai servers ship this page. The native server has no OpenAPI endpoint.
    let page = body(agent.get(&format!("{BASE}/")).call()?, 256 * 1024)?;
    let page = std::str::from_utf8(&page)?;
    ensure!(
        page.contains("<title>Pocket TTS") && page.contains("kyutai/tts-voices"),
        "Unexpected service on the Pocket TTS port."
    );
    let health = body(agent.get(&format!("{BASE}/health")).call()?, 1024)?;
    ensure!(
        serde_json::from_slice::<serde_json::Value>(&health)?["status"] == "healthy",
        "Pocket TTS is starting."
    );
    Ok(())
}

pub(crate) fn status() -> Response {
    Response::PocketTtsStatus {
        available: ready(&agent(2)).is_ok(),
    }
}

fn validate(text: &str, voice: Option<&str>) -> Result<()> {
    ensure!(
        !text.trim().is_empty() && text.len() <= 1200,
        "Enter 1–1,200 UTF-8 bytes of speech."
    );
    ensure!(
        voice.map_or(true, |name| ENGLISH_VOICES.contains(&name)),
        "Choose a built-in Pocket TTS voice."
    );
    Ok(())
}

pub(crate) fn synthesize(text: &str, voice: Option<&str>) -> Result<Response> {
    validate(text, voice)?;
    let _lock = IN_USE
        .try_lock()
        .map_err(|_| anyhow!("Pocket TTS is speaking. Try again when it finishes."))?;
    ready(&agent(2)).context("Start the local Pocket TTS service on 127.0.0.1:18744.")?;
    let mut fields = vec![("text", text.trim())];
    if let Some(voice) = voice {
        fields.push(("voice_url", voice));
    }
    let response = agent(90)
        .post(&format!("{BASE}/tts"))
        .send_form(&fields)
        .map_err(|_| {
            anyhow!("Local speech generation failed. Check the Pocket TTS service, then try again.")
        })?;
    ensure!(
        response.content_type() == "audio/wav",
        "Pocket TTS returned an unexpected audio format."
    );
    let mut wav = body(response, MAX_AUDIO)?;
    finalize_wav(&mut wav)?;
    Ok(Response::PocketTtsAudio {
        wav: STANDARD.encode(wav),
    })
}

/// The upstream streaming writer reserves one billion frames in an unseekable
/// WAV header. Replace those placeholders once the streamed PCM is complete.
fn finalize_wav(wav: &mut [u8]) -> Result<()> {
    ensure!(
        wav.len() > 44
            && wav.len() <= MAX_AUDIO
            && wav.len() % 2 == 0
            && &wav[..4] == b"RIFF"
            && &wav[8..16] == b"WAVEfmt "
            && &wav[36..40] == b"data",
        "Invalid Pocket TTS WAV."
    );
    let field = |i| u32::from_le_bytes(wav[i..i + 4].try_into().unwrap());
    let rate = field(24);
    ensure!(
        field(16) == 16
            && wav[20..24] == [1, 0, 1, 0]
            && (8000..=48000).contains(&rate)
            && field(28) == 2 * rate
            && wav[32..36] == [2, 0, 16, 0],
        "Pocket TTS must return mono PCM16 audio."
    );
    let samples = (wav.len() - 44) as u32;
    let declared = field(40);
    ensure!(
        (declared == samples || declared == 2_000_000_000) && field(4) == declared + 36,
        "Incomplete Pocket TTS WAV."
    );
    wav[4..8].copy_from_slice(&(samples + 36).to_le_bytes());
    wav[40..44].copy_from_slice(&samples.to_le_bytes());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_local_speech_only() {
        assert!(validate("Hello", None).is_ok());
        assert!(validate("", None).is_err());
        assert!(validate(&"x".repeat(1201), None).is_err());
        for value in [
            "https://example.com/voice.wav",
            "file:///a",
            "../../model",
            "alba?x",
        ] {
            assert!(validate("Hello", Some(value)).is_err());
        }
        let phone = crate::phone::PhoneInfo {
            id: "test".into(),
            name: "phone".into(),
            created: 0,
            last_seen: 0,
            can_post: true,
        };
        for req in [
            crate::Request::PocketTtsStatus,
            crate::Request::PocketTtsSynthesize {
                text: "hello".into(),
                voice: None,
            },
        ] {
            assert!(crate::phone::allowed(&req, &phone).is_err());
            assert!(!req.is_peer_request());
        }
    }

    #[test]
    fn validates_stream_and_fills_final_frame_count() {
        let mut wav=b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\xc0\x5d\0\0\x80\xbb\0\0\x02\0\x10\0data\0\0\0\0\x23\x01".to_vec();
        wav[4..8].copy_from_slice(&2_000_000_036u32.to_le_bytes());
        wav[40..44].copy_from_slice(&2_000_000_000u32.to_le_bytes());
        finalize_wav(&mut wav).unwrap();
        assert_eq!(wav[40..44], [2, 0, 0, 0]);
        assert_eq!(wav[4..8], [38, 0, 0, 0]);
        wav.push(1);
        assert!(finalize_wav(&mut wav).is_err());
        wav.push(0);
        assert!(finalize_wav(&mut wav).is_err());
    }
}
