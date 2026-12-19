//! Continue voice setup in the system browser using an authenticated loopback link.
use std::net::SocketAddr;
use std::process::Command;

use anyhow::{ensure, Context, Result};

use crate::{Daemon, Response};

impl Daemon {
    pub(crate) fn open_project_browser(
        &self,
        room: &str,
        task: Option<&str>,
        voice: Option<&str>,
        factory_mic: bool,
    ) -> Result<Response> {
        let http: SocketAddr = self
            .http_addr
            .as_deref()
            .context("Start the Project Desk web app first.")?
            .parse()?;
        ensure!(
            http.ip().is_loopback(),
            "Open Project Desk on this computer."
        );
        ensure!(
            !room.trim().is_empty() && room.len() <= 2048,
            "Choose a project first."
        );
        let mut context = url::form_urlencoded::Serializer::new(String::new());
        context.append_pair("room", room);
        if factory_mic && task.is_none() && voice.is_none() {
            context.append_pair("compose", "factory-mic");
        }
        for (key, value) in [("task", task), ("voice", voice)] {
            if let Some(value) = value.filter(|v| !v.is_empty()) {
                ensure!(value.len() <= 256, "Invalid project destination.");
                context.append_pair(key, value);
            }
        }
        let link = format!(
            "http://{http}/login#{}?{}",
            self.login_tickets.issue(),
            context.finish()
        );
        #[cfg(target_os = "macos")]
        let mut browser = Command::new("open");
        #[cfg(windows)]
        let mut browser = {
            let mut cmd = Command::new("rundll32");
            cmd.arg("url.dll,FileProtocolHandler");
            cmd
        };
        #[cfg(not(any(target_os = "macos", windows)))]
        let mut browser = Command::new("xdg-open");
        ensure!(
            browser.arg(link).status()?.success(),
            "The default browser could not open Project Desk."
        );
        Ok(Response::Ok { ok: true })
    }
}
