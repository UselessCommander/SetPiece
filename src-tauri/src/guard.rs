//! Holder øje med, om brugerfladen er frosset. På nogle systemer kan en uendelig løkke i en skærm stoppe hele vinduet.
//! Alt er allerede gemt af Rust, så vinduet kan bare skiftes ud med et nyt, hvor JS er slået fra.

use crate::AppState;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const PATIENCE: u32 = 5;

pub fn open_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    static NUMBER: AtomicU32 = AtomicU32::new(1);
    let label = format!("main-{}", NUMBER.fetch_add(1, Ordering::Relaxed));
    let name = app.config().product_name.clone().unwrap_or_default();
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()));
    // Hver skærm får sin egen proces, så en løkke kun fryser den ene. De første tre er de sædvanlige fra wry.
    #[cfg(windows)]
    let window = window.additional_browser_args(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-features=IsolateSandboxedIframes:grouping/per-document",
    );
    window
        .title(name)
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 600.0)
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
            let looking = state.test.is_some() || app.webview_windows().values().any(|w| w.is_focused().unwrap_or(false));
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
