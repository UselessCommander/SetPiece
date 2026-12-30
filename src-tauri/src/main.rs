#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Fase 0: en testapp, der skal vise, om det svære kan lade sig gøre.

mod guard;
mod protocol;

use kode::project::{Project, Step};
use kode::{css, line_of, paste, patch};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

pub struct AppState {
    project: Mutex<Option<Project>>,
    views: Mutex<HashMap<String, protocol::View>>,
    pulse: AtomicU64,
    /// Vinduet er lige skiftet ud, fordi det frøs.
    recovered: AtomicBool,
    /// Hvilken automatisk prøve der kører. Kun fra miljøvariablen SETPIECE_PROEVE.
    test: Option<String>,
}

type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Serialize, Deserialize)]
struct Placed {
    fil: String,
    x: f64,
    y: f64,
    bredde: f64,
    hoejde: f64,
}

#[derive(Serialize)]
struct Start {
    screens: Vec<Placed>,
    folder: String,
    recovered: bool,
    test: Option<String>,
}

const TOKENS: &str = include_str!("../../testprojekt/tokens.css");
const MOCKUPS: &[(&str, &str)] = &[
    ("booking", include_str!("../../testprojekt/skaerme/booking.html")),
    ("budget", include_str!("../../testprojekt/skaerme/budget.html")),
    ("kontakt", include_str!("../../testprojekt/skaerme/kontakt.html")),
];
const HOSTILE: &[(&str, &str)] = &[
    ("ond", include_str!("../../testprojekt/proever/ond.html")),
    ("loekke", include_str!("../../testprojekt/proever/loekke.html")),
];
const SIZES: [(f64, f64); 3] = [(390.0, 844.0), (834.0, 1194.0), (1440.0, 900.0)];

/// Et projekt med 20 skærme: de tre mockups i forskellige størrelser.
fn create_example(root: &Path, test: bool) -> Result<()> {
    let failed = |e: std::io::Error| format!("Testprojektet kunne ikke laves: {e}");
    std::fs::create_dir_all(root.join("skaerme")).map_err(failed)?;
    std::fs::create_dir_all(root.join("filer")).map_err(failed)?;
    std::fs::write(root.join("tokens.css"), TOKENS).map_err(failed)?;
    for i in 0..20 {
        let (name, html) = MOCKUPS[i % 3];
        std::fs::write(root.join(format!("skaerme/{name}-{:02}.html", i / 3 + 1)), html).map_err(failed)?;
    }
    for (name, html) in HOSTILE.iter().filter(|_| test) {
        std::fs::write(root.join(format!("skaerme/{name}.html")), html).map_err(failed)?;
    }
    Ok(())
}

fn place(project: &mut Project) -> Vec<Placed> {
    let mut known: Vec<Placed> = project.bytes("projekt.json").ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let files = project.screens();
    known.retain(|p| files.contains(&p.fil));
    for fil in files {
        if known.iter().any(|p| p.fil == fil) || fil.ends_with("/ond.html") || fil.ends_with("/loekke.html") {
            continue;
        }
        let i = known.len();
        let (bredde, hoejde) = SIZES[(i / 3 + i) % 3];
        known.push(Placed { fil, x: (i % 5) as f64 * 1560.0, y: (i / 5) as f64 * 1340.0, bredde, hoejde });
    }
    known
}

fn data_folder(app: &AppHandle, test: bool) -> Result<PathBuf> {
    if test {
        return Ok(std::env::temp_dir().join(format!("setpiece-proeve-{}", std::process::id())));
    }
    app.path().app_data_dir().map(|d| d.join("testprojekt")).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn start(app: AppHandle, state: State<AppState>) -> Result<Start> {
    let mut open = state.project.lock().unwrap();
    if open.is_none() {
        let root = data_folder(&app, state.test.is_some())?;
        if !root.join("skaerme").exists() {
            create_example(&root, state.test.is_some())?;
        }
        *open = Some(Project::open(&root)?);
    }
    let project = open.as_mut().unwrap();
    let screens = place(project);
    Ok(Start { screens, folder: project.root().to_string_lossy().into_owned(), recovered: state.recovered.swap(false, Ordering::Relaxed), test: state.test.clone() })
}

/// Adressen på en skærm. En ny hver gang, så browseren altid henter den nyeste udgave.
#[tauri::command]
fn screen_url(state: State<AppState>, file: String, js: bool) -> String {
    let key = protocol::secret();
    let mut views = state.views.lock().unwrap();
    let base = if cfg!(windows) { "http://skaerm.localhost" } else { "skaerm://localhost" };
    let path = percent_encoding::utf8_percent_encode(&file, percent_encoding::CONTROLS).to_string().replace(' ', "%20").replace('#', "%23").replace('?', "%3F");
    let url = format!("{base}/{key}/{path}");
    views.insert(key, protocol::View { file, js });
    url
}

#[tauri::command]
fn screen_closed(state: State<AppState>, url: String) {
    if let Some(key) = url.split('/').nth(3) {
        state.views.lock().unwrap().remove(key);
    }
}

/// Det, der blev ændret, vist som linjer før og efter.
#[derive(Serialize)]
struct Changed {
    file: String,
    line: usize,
    before: String,
    after: String,
    /// Kun de tegn, der blev skiftet ud.
    old: String,
    new: String,
}

fn changed(project: &mut Project, step: &Step) -> Result<Changed> {
    let after = project.text(&step.file)?.to_string();
    let before = step.patch.reversed().apply(&after).ok_or("Filen har ændret sig.")?;
    let lines = |text: &str, length: usize| {
        let from = text[..step.patch.at].rfind('\n').map_or(0, |i| i + 1);
        let end = step.patch.at + length;
        text[from..text[end..].find('\n').map_or(text.len(), |i| end + i)].trim_end_matches('\r').to_string()
    };
    Ok(Changed {
        line: line_of(&after, step.patch.at),
        before: lines(&before, step.patch.old.len()),
        after: lines(&after, step.patch.new.len()),
        file: step.file.clone(),
        old: step.patch.old.clone(),
        new: step.patch.new.clone(),
    })
}

fn edit(state: &AppState, file: &str, make: impl FnOnce(&str) -> Result<patch::Patch>) -> Result<Changed> {
    let mut open = state.project.lock().unwrap();
    let project = open.as_mut().ok_or("Intet projekt er åbent.")?;
    let step = project.edit(file, make)?;
    changed(project, &step)
}

#[tauri::command(async)]
fn edit_text(state: State<AppState>, file: String, after: Option<usize>, ordinal: usize, shown: String, wanted: String) -> Result<Changed> {
    edit(&state, &file, |source| patch::text(source, after, ordinal, &shown, &wanted))
}

/// Mærket kommer fra skærmen og kan være forfalsket. Det må kun pege på skærmens egen fil eller en CSS-fil.
fn parse_mark<'a>(mark: &'a str, screen: &str) -> Result<(&'a str, usize, bool)> {
    let (file, index) = mark.rsplit_once('|').ok_or("Reglen kendes ikke.")?;
    let is_css = file.ends_with(".css");
    if file != screen && !is_css {
        return Err("Reglen hører ikke til skærmen.".into());
    }
    Ok((file, index.parse().map_err(|_| "Reglen kendes ikke.")?, is_css))
}

#[derive(Serialize)]
struct RuleInfo {
    file: String,
    line: usize,
    selector: String,
    value: String,
}

#[tauri::command(async)]
fn rule_info(state: State<AppState>, screen: String, mark: String, property: String) -> Result<RuleInfo> {
    let (file, index, is_css) = parse_mark(&mark, &screen)?;
    let mut open = state.project.lock().unwrap();
    let source = open.as_mut().ok_or("Intet projekt er åbent.")?.text(file)?;
    let rules = patch::rules_in(source, is_css);
    let rule: &css::Rule = rules.get(index).ok_or("Reglen findes ikke længere.")?;
    let decl = patch::deciding(&rule.decls, &property).ok_or("Egenskaben står ikke i reglen.")?;
    Ok(RuleInfo { file: file.into(), line: line_of(source, decl.value.start), selector: rule.selector.of(source).into(), value: decl.value.of(source).into() })
}

#[tauri::command(async)]
fn edit_rule(state: State<AppState>, screen: String, mark: String, property: String, value: String) -> Result<Changed> {
    let (file, index, is_css) = parse_mark(&mark, &screen)?;
    edit(&state, file, |source| patch::rule(source, is_css, index, &property, &value))
}

#[tauri::command(async)]
fn edit_element(state: State<AppState>, file: String, id: usize, property: String, value: String, important: bool) -> Result<Changed> {
    if !["color", "background-color"].contains(&property.as_str()) {
        return Err("Egenskaben kan ikke rettes endnu.".into());
    }
    edit(&state, &file, |source| patch::inline(source, id, &property, &value, important))
}

#[tauri::command(async)]
fn step(state: State<AppState>, back: bool) -> Result<Option<Changed>> {
    let mut open = state.project.lock().unwrap();
    let project = open.as_mut().ok_or("Intet projekt er åbent.")?;
    let done = if back { project.undo()? } else { project.redo()? };
    done.map(|s| changed(project, &s)).transpose()
}

#[tauri::command(async)]
fn line_of_element(state: State<AppState>, file: String, id: usize) -> Result<(usize, String)> {
    let mut open = state.project.lock().unwrap();
    let source = open.as_mut().ok_or("Intet projekt er åbent.")?.text(&file)?;
    let page = kode::html::read(source);
    let tag = page.tags.get(id).ok_or("Elementet findes ikke.")?;
    Ok((line_of(source, tag.span.start), tag.span.of(source).into()))
}

#[tauri::command(async)]
fn paste_screen(state: State<AppState>, text: String) -> Result<String> {
    let html = paste::unfence(&text);
    if paste::is_component(html) {
        return Err("Det ligner React eller Vue. Bed AI'en om at lave det om til én HTML-fil.".into());
    }
    if !paste::is_html(html) {
        return Err("Der er ingen HTML i det, du har kopieret.".into());
    }
    let mut open = state.project.lock().unwrap();
    let project = open.as_mut().ok_or("Intet projekt er åbent.")?;
    let known = project.screens();
    let file = (1..).map(|n| format!("skaerme/indsat-{n}.html")).find(|f| !known.contains(f)).unwrap();
    project.write(&file, html)?;
    Ok(file)
}

#[tauri::command(async)]
fn save_layout(state: State<AppState>, screens: Vec<Placed>) -> Result<()> {
    let text = serde_json::to_string_pretty(&screens).map_err(|e| e.to_string())?;
    state.project.lock().unwrap().as_mut().ok_or("Intet projekt er åbent.")?.write("projekt.json", &text)
}

#[tauri::command]
fn pulse(state: State<AppState>) {
    state.pulse.fetch_add(1, Ordering::Relaxed);
}

/// Resultatet af en automatisk prøve. Appen lukker bagefter.
#[tauri::command]
fn test_done(app: AppHandle, state: State<AppState>, report: String, close: bool) -> Result<()> {
    if state.test.is_some() {
        if let Ok(path) = std::env::var("SETPIECE_RAPPORT") {
            std::fs::write(path, report).map_err(|e| e.to_string())?;
        }
        if close {
            app.exit(0);
        }
    }
    Ok(())
}

/// Brugerfladen lever, men skærmene er frosset og kommer ikke igen.
#[tauri::command]
fn replace_window(app: AppHandle) {
    // Et nyt vindue må ikke laves på den tråd, der svarer det gamle.
    std::thread::spawn(move || guard::replace_window(&app));
}

/// Kun Mac: tegner alt i højere opløsning. Se `sharpFactor` i view.ts.
#[tauri::command]
fn sharpen(window: tauri::WebviewWindow, factor: f64) -> Result<()> {
    if !(1.0..=8.0).contains(&factor) {
        return Err("Ugyldig forstørrelse.".into());
    }
    #[cfg(target_os = "macos")]
    return window
        .with_webview(move |view| {
            // `inner` er vinduets WKWebView, og `with_webview` kører på hovedtråden.
            let view = unsafe { &*view.inner().cast::<objc2_web_kit::WKWebView>() };
            unsafe { view.setMagnification_centeredAtPoint(factor, objc2_foundation::NSPoint::new(0.0, 0.0)) };
        })
        .map_err(|e| e.to_string());
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Ok(())
    }
}

/// Er skærmens kode nået herind, er isoleringen brudt. Bruges af den ondsindede testside.
#[tauri::command]
fn canary() -> String {
    "nået".into()
}

fn main() {
    tauri::Builder::default()
        .manage(AppState {
            project: Mutex::new(None),
            views: Mutex::default(),
            pulse: AtomicU64::new(0),
            recovered: AtomicBool::new(false),
            test: std::env::var("SETPIECE_PROEVE").ok().filter(|t| !t.is_empty()),
        })
        .register_asynchronous_uri_scheme_protocol("skaerm", |context, request, responder| {
            let app = context.app_handle().clone();
            std::thread::spawn(move || responder.respond(protocol::respond(&app.state::<AppState>(), &request)));
        })
        .invoke_handler(tauri::generate_handler![
            start, screen_url, screen_closed, edit_text, rule_info, edit_rule, edit_element, step, line_of_element, paste_screen, save_layout, pulse, replace_window, sharpen, test_done, canary
        ])
        .setup(|app| {
            guard::open_window(app.handle())?;
            guard::watch(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("appen kunne ikke starte");
}
