//! Holder øje med, om brugerfladen er frosset. På nogle systemer kan en uendelig løkke i en skærm stoppe hele vinduet.
//! Alt er allerede gemt af Rust, så vinduet kan bare skiftes ud med et nyt, hvor JS er slået fra.

use crate::AppState;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const PATIENCE: u32 = 5;
pub const MAIN: &str = "main-";
const PLAYER: &str = "afspil-";

pub fn open_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    static NUMBER: AtomicU32 = AtomicU32::new(1);
    let label = format!("{MAIN}{}", NUMBER.fetch_add(1, Ordering::Relaxed));
    let name = app.config().product_name.clone().unwrap_or_default();
    build(app, label, name, (1440.0, 900.0), (900.0, 600.0))
}

fn player(app: &AppHandle) -> Option<WebviewWindow> {
    app.webview_windows().into_iter().find(|(label, _)| label.starts_with(PLAYER)).map(|(_, w)| w)
}

pub fn open_player(app: &AppHandle, file: &str) -> tauri::Result<()> {
    static NUMBER: AtomicU32 = AtomicU32::new(1);
    if let Some(window) = player(app) {
        let _ = window.unminimize();
        window.set_focus()?;
        return app.emit_to(window.label(), "afspil", file);
    }
    let name = app.config().product_name.clone().unwrap_or_default();
    build(app, format!("{PLAYER}{}", NUMBER.fetch_add(1, Ordering::Relaxed)), format!("Afspil · {name}"), (1200.0, 860.0), (420.0, 400.0)).map(drop)
}

pub fn close_player(app: &AppHandle) {
    if let Some(window) = player(app) {
        let _ = window.destroy();
    }
}

fn build(app: &AppHandle, label: String, title: String, size: (f64, f64), least: (f64, f64)) -> tauri::Result<WebviewWindow> {
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()));
    // Hver skærm får sin egen proces, så en løkke kun fryser den ene. De første tre er de sædvanlige fra wry.
    #[cfg(windows)]
    let window = window.additional_browser_args(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-features=IsolateSandboxedIframes:grouping/per-document",
    );
    window
        .title(title)
        .inner_size(size.0, size.1)
        .min_inner_size(least.0, least.1)
        .disable_drag_drop_handler()
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .build()
}

/// Skifter vinduet ud. Den frosne kode forsvinder med det gamle.
pub fn replace_window(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.pulse.store(0, Ordering::Relaxed);
    state.recovered.store(true, Ordering::Relaxed);
    state.views.lock().unwrap().clear();
    let old: Vec<_> = app.webview_windows().into_values().collect();
    match open_window(app) {
        Ok(_) => old.into_iter().for_each(|w| drop(w.destroy())),
        Err(e) => eprintln!("vinduet kunne ikke åbnes igen: {e}"),
    }
}

pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let (mut last, mut missed) = (0, 0);
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let state = app.state::<AppState>();
            let pulse = state.pulse.load(Ordering::Relaxed);
            // I baggrunden må systemet gerne sætte vinduet på pause. Det er ikke en fejl.
            let looking = state.test.is_some() || app.webview_windows().iter().any(|(label, w)| label.starts_with(MAIN) && w.is_focused().unwrap_or(false));
            // Et nyt vindue har ikke sendt noget endnu, og 0 betyder, at vi venter på det.
            if pulse != last || pulse == 0 || !looking {
                (last, missed) = (pulse, 0);
                continue;
            }
            missed += 1;
            if missed < PATIENCE {
                continue;
            }
            missed = 0;
            replace_window(&app);
        }
    });
}
