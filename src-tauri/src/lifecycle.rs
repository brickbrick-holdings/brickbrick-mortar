use crate::media::{msg, R};
use std::{
    io,
    process::{Output, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::process::{Child, Command};
#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::JobObjects::*,
};
#[cfg(windows)]
static JOB: OnceLock<Result<usize, String>> = OnceLock::new();
static APP: OnceLock<AppHandle> = OnceLock::new();
static DIRTY: AtomicBool = AtomicBool::new(false);
static CONFIRM: AtomicBool = AtomicBool::new(false);
pub fn register(app: AppHandle) {
    let _ = APP.set(app);
}
pub fn progress(s: impl Into<String>) {
    if let Some(app) = APP.get() {
        let _ = app.emit("media-setup-progress", s.into());
    }
}
#[cfg(windows)]
fn job() -> R<HANDLE> {
    JOB.get_or_init(|| unsafe {
        let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if h.is_null() {
            return Err(msg(io::Error::last_os_error()));
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            h,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const _,
            std::mem::size_of_val(&limits) as u32,
        ) == 0
        {
            let e = io::Error::last_os_error();
            CloseHandle(h);
            return Err(msg(e));
        }
        Ok(h as usize)
    })
    .clone()
    .map(|h| h as HANDLE)
}
pub trait MediaChild {
    fn tracked_spawn(&mut self) -> io::Result<Child>;
    async fn tracked_output(&mut self) -> io::Result<Output>;
}
impl MediaChild for Command {
    fn tracked_spawn(&mut self) -> io::Result<Child> {
        #[cfg(windows)]
        let handle = job().map_err(io::Error::other)?;
        let mut child = self.kill_on_drop(true).spawn()?;
        #[cfg(windows)]
        if let Some(process) = child.raw_handle() {
            if unsafe { AssignProcessToJobObject(handle, process) } == 0
                && child.try_wait()?.is_none()
            {
                let err = io::Error::last_os_error();
                let _ = child.start_kill();
                return Err(err);
            }
        }
        Ok(child)
    }
    async fn tracked_output(&mut self) -> io::Result<Output> {
        let probe = self
            .as_std()
            .get_program()
            .to_string_lossy()
            .to_lowercase()
            .contains("ffprobe");
        let child = self
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .tracked_spawn()?;
        tokio::time::timeout(
            Duration::from_secs(if probe { 30 } else { 1800 }),
            child.wait_with_output(),
        )
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Media tool timed out"))?
    }
}
#[tauri::command]
pub fn set_dirty(dirty: bool) {
    DIRTY.store(dirty, Ordering::SeqCst);
}
pub fn window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if matches!(event, tauri::WindowEvent::Destroyed) {
        crate::discord::disable()
    }
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        let app = window.app_handle().clone();
        let exporting = app
            .state::<crate::media::Studio>()
            .render
            .try_lock()
            .is_err();
        if !exporting && !DIRTY.load(Ordering::SeqCst) {
            return;
        }
        api.prevent_close();
        if CONFIRM.swap(true, Ordering::SeqCst) {
            return;
        }
        let owner = window.clone();
        tauri::async_runtime::spawn(async move {
            use rfd::{MessageButtons, MessageDialogResult};
            let quit = if exporting {
                // Windows task dialogs use a single ampersand for keyboard mnemonics.
                "Cancel && Quit"
            } else {
                "Quit anyway"
            };
            let result = rfd::AsyncMessageDialog::new()
                .set_parent(&owner)
                .set_title("Quit Mortar?")
                .set_description(if exporting {
                    "The export is still running. Quitting cancels it."
                } else {
                    "The current project has unsaved changes."
                })
                .set_buttons(MessageButtons::OkCancelCustom(
                    quit.into(),
                    "Keep editing".into(),
                ))
                .show()
                .await;
            CONFIRM.store(false, Ordering::SeqCst);
            if result == MessageDialogResult::Ok
                || result == MessageDialogResult::Custom(quit.into())
            {
                app.exit(0);
            }
        });
    }
}
