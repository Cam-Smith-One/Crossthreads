//! Native project selection for clients on this computer.
use anyhow::Result;

#[cfg(target_os = "macos")]
pub(crate) fn choose_project_folder() -> Result<Option<String>> {
    use anyhow::{anyhow, Context};
    use std::{process::Command, sync::Mutex};

    // One panel for the desktop and all signed-in local browser tabs.
    static OPEN: Mutex<()> = Mutex::new(());
    let _guard = OPEN
        .try_lock()
        .map_err(|_| anyhow!("A folder chooser is already open on this computer."))?;
    let output = Command::new("/usr/bin/osascript")
        .args(["-e", include_str!("choose_folder.applescript")])
        .output()
        .context("Could not open the macOS folder chooser. Enter the project path instead.")?;
    if !output.status.success() {
        anyhow::bail!("The macOS folder chooser could not finish. Enter the project path instead.");
    }
    let stdout = String::from_utf8(output.stdout).context("The selected path is not UTF-8.")?;
    // osascript appends one newline. Spaces and other newlines can be part of a path.
    let folder = stdout.strip_suffix('\n').unwrap_or(&stdout);
    Ok((!folder.is_empty()).then(|| folder.to_owned()))
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn choose_project_folder() -> Result<Option<String>> {
    anyhow::bail!("Enter your project’s absolute path on this computer.")
}
