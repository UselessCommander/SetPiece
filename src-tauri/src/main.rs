#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Forbinder brugerfladen med projektet. Alle ændringer går gennem `kode::project`, så de deler én historik.

mod guard;
mod protocol;
mod settings;

use kode::layout::{self, Placed};
use kode::project::{Change, Project, Step};
use kode::elements::{self, Pick};
use kode::prototype::{self, Connection, Links};
use kode::{css, editor, html, line_of, paste, patch};
use serde::{Deserialize, Serialize};
use settings::Settings;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

pub struct AppState {
    project: Mutex<Option<Project>>,
    settings: Mutex<Settings>,
    /// Kode, der er skrevet, men ikke kan bruges endnu: fil → (udgangspunkt, tekst).
    drafts: Mutex<HashMap<String, (String, String)>>,
    views: Mutex<HashMap<String, protocol::View>>,
    pulse: AtomicU64,
    /// Skærmen, afspilleren begynder på.
    playing: Mutex<Option<String>>,
    /// Vinduet er lige skiftet ud, fordi det frøs.
    recovered: AtomicBool,
    /// Hvilken automatisk prøve der kører. Kun fra miljøvariablen SETPIECE_PROEVE.
    test: Option<String>,
}

type Result<T> = std::result::Result<T, String>;

const NONE: &str = "Intet projekt er åbent.";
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

// ---------- Projektet, som brugerfladen ser det ----------

#[derive(Clone, Serialize)]
struct Info {
    name: String,
    folder: String,
    /// Først når brugeren har sagt ja, må koden i et projekt udefra køre.
    trusted: bool,
    screens: Vec<Placed>,
    /// CSS og JS, der kan rettes i kode-fanen.
    files: Vec<String>,
    problem: Option<String>,
    undo: Option<String>,
    redo: Option<String>,
}

/// Det, der blev ændret, vist som linjer før og efter.
#[derive(Clone, Serialize)]
struct Changed {
    file: String,
    line: usize,
    before: String,
    after: String,
    /// Kun de tegn, der blev skiftet ud.
    old: String,
    new: String,
    /// Elementer fra dette nummer flytter sig så meget.
    shift: (usize, i64),
    /// Elementer fra det første nummer op til det andet er væk eller flyttet.
    lost: (usize, usize),
}

#[derive(Clone, Serialize)]
struct After {
    changes: Vec<Changed>,
    info: Info,
}

fn info(state: &AppState, project: &mut Project) -> Info {
    let (mut layout, problem) = layout::read(project);
    if state.test.is_some() {
        layout.skaerme.retain(|p| !HOSTILE.iter().any(|(name, _)| p.fil == format!("skaerme/{name}.html")));
    }
    let (undo, redo) = project.next();
    let (undo, redo) = (undo.map(Into::into), redo.map(Into::into));
    let folder = project.root().to_path_buf();
    Info {
        name: folder.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        trusted: state.settings.lock().unwrap().is_trusted(&folder),
        folder: settings::readable(&folder),
        screens: layout.skaerme,
        files: project.code_files(),
        problem,
        undo,
        redo,
    }
}

fn short(text: &str) -> String {
    text.chars().take(600).collect()
}

fn changed(project: &mut Project, change: &Change) -> Changed {
    let empty = Changed { file: change.file().into(), line: 1, before: String::new(), after: String::new(), old: String::new(), new: String::new(), shift: (0, 0), lost: (0, 0) };
    let Change::Edit { file, patch } = change else { return empty };
    let Ok(after) = project.text(file).map(str::to_string) else { return empty };
    // Er filen rettet igen i samme trin, passer den ikke længere. Så vises kun filen.
    let Some(before) = patch.reversed().apply(&after) else { return empty };
    let lines = |text: &str, length: usize| {
        let from = text[..patch.at].rfind('\n').map_or(0, |i| i + 1);
        let end = patch.at + length;
        short(text[from..text[end..].find('\n').map_or(text.len(), |i| end + i)].trim_end_matches('\r'))
    };
    let (shift, lost) = if file.ends_with(".html") {
        let (was, is) = (html::read(&before), html::read(&after));
        (editor::shift(&was, &is, patch), editor::lost(&was, &is, patch))
    } else {
        ((0, 0), (0, 0))
    };
    Changed { line: line_of(&after, patch.at), before: lines(&before, patch.old.len()), after: lines(&after, patch.new.len()), old: short(&patch.old), new: short(&patch.new), shift, lost, ..empty }
}

fn after(state: &AppState, project: &mut Project, changes: &[Change]) -> After {
    let changes = changes.iter().map(|c| changed(project, c)).collect();
    After { changes, info: info(state, project) }
}

fn with<T>(state: &AppState, work: impl FnOnce(&mut Project) -> Result<T>) -> Result<T> {
    work(state.project.lock().unwrap().as_mut().ok_or(NONE)?)
}

fn run(state: &AppState, label: &str, make: impl FnOnce(&mut Project) -> Result<Vec<Change>>) -> Result<After> {
    with(state, |project| {
        let changes = make(project)?;
        project.run(Step::new(label, changes.clone()))?;
        Ok(after(state, project, &changes))
    })
}

fn edit(state: &AppState, label: &str, file: &str, make: impl FnOnce(&str) -> Result<patch::Patch>) -> Result<After> {
    run(state, label, |project| Ok(vec![Change::Edit { file: file.into(), patch: make(project.text(file)?)? }]))
}

// ---------- Åbn og lav projekter ----------

#[derive(Serialize)]
struct Start {
    project: Option<Info>,
    recent: Vec<settings::Recent>,
    recovered: bool,
    test: Option<String>,
}

/// Et projekt med 20 skærme: de tre mockups i forskellige størrelser.
fn create_example(root: &Path, test: bool) -> Result<()> {
    let failed = |e: std::io::Error| format!("Eksemplet kunne ikke laves: {e}");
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

fn open(app: &AppHandle, root: &Path, trust: bool) -> Result<Info> {
    let state = app.state::<AppState>();
    let mut next = Project::open(root)?;
    // En tilfældig mappe, fx Dokumenter, skal ikke laves om til et projekt ved en fejl.
    if !next.root().join("skaerme").is_dir() && !next.exists(layout::FILE) {
        return Err("Mappen er ikke et projekt. Den skal have en mappe, der hedder \"skaerme\", med HTML-filer.".into());
    }
    let mut current = state.project.lock().unwrap();
    if let Some(old) = current.as_mut() {
        save_drafts(&state, old);
    }
    state.views.lock().unwrap().clear();
    {
        let mut settings = state.settings.lock().unwrap();
        settings.opened(next.root(), trust);
        settings.save();
    }
    let found = info(&state, &mut next);
    *current = Some(next);
    Ok(found)
}

#[tauri::command(async)]
fn start(app: AppHandle, state: State<AppState>) -> Result<Start> {
    if state.test.is_some() && state.project.lock().unwrap().is_none() {
        let root = std::env::temp_dir().join(format!("setpiece-proeve-{}", std::process::id()));
        create_example(&root, true)?;
        open(&app, &root, true)?;
    }
    let last = state.settings.lock().unwrap().last();
    if state.project.lock().unwrap().is_none() {
        if let Some(last) = last {
            // Er mappen flyttet eller slettet, vises listen i stedet.
            let _ = open(&app, &last, false);
        }
    }
    let project = state.project.lock().unwrap().as_mut().map(|p| info(&state, p));
    let recent = state.settings.lock().unwrap().recent();
    Ok(Start { project, recent, recovered: state.recovered.swap(false, Ordering::Relaxed), test: state.test.clone() })
}

/// `None`, når brugeren fortryder.
#[tauri::command(async)]
fn project_new(app: AppHandle, name: String) -> Result<Option<Info>> {
    let name = name.trim().trim_end_matches('.').to_string();
    if name.is_empty() || !kode::project::safe_path(&name) || name.contains(['/', '<', '>', '"', '|', '?', '*']) {
        return Err("Navnet kan ikke bruges til en mappe.".into());
    }
    let Some(parent) = app.dialog().file().set_title(format!("Hvor skal \"{name}\" ligge?")).blocking_pick_folder() else { return Ok(None) };
    let root = parent.into_path().map_err(|e| e.to_string())?.join(&name);
    if root.exists() {
        return Err(format!("Der findes allerede en mappe, der hedder {name}."));
    }
    create(&root)?;
    open(&app, &root, true).map(Some)
}

fn create(root: &Path) -> Result<()> {
    let failed = |e: std::io::Error| format!("Projektet kunne ikke laves: {e}");
    for folder in ["skaerme", "komponenter", "filer"] {
        std::fs::create_dir_all(root.join(folder)).map_err(failed)?;
    }
    std::fs::write(root.join("tokens.css"), "/* Fælles farver, fonte og afstande */\n:root {\n}\n").map_err(failed)?;
    std::fs::write(root.join(layout::FILE), "{\n  \"version\": 1,\n  \"skaerme\": []\n}\n").map_err(failed)
}

/// Uden sti vælger brugeren selv en mappe.
#[tauri::command(async)]
fn project_open(app: AppHandle, path: Option<String>) -> Result<Option<Info>> {
    let root = match path {
        Some(path) => PathBuf::from(path),
        None => {
            let Some(found) = app.dialog().file().set_title("Åbn en projektmappe").blocking_pick_folder() else { return Ok(None) };
            found.into_path().map_err(|e| e.to_string())?
        }
    };
    open(&app, &root, false).map(Some)
}

#[tauri::command(async)]
fn project_example(app: AppHandle) -> Result<Info> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?.join("testprojekt");
    if !root.join("skaerme").exists() {
        create_example(&root, false)?;
    }
    open(&app, &root, true)
}

#[tauri::command(async)]
fn project_close(app: AppHandle, state: State<AppState>) -> Vec<settings::Recent> {
    guard::close_player(&app);
    if let Some(mut old) = state.project.lock().unwrap().take() {
        save_drafts(&state, &mut old);
    }
    state.views.lock().unwrap().clear();
    let mut settings = state.settings.lock().unwrap();
    settings.closed();
    settings.save();
    settings.recent()
}

/// Brugeren har sagt ja til, at projektets kode må køre.
#[tauri::command(async)]
fn project_trust(state: State<AppState>) -> Result<Info> {
    with(&state, |project| {
        {
            let mut settings = state.settings.lock().unwrap();
            settings.opened(project.root(), true);
            settings.save();
        }
        Ok(info(&state, project))
    })
}

// ---------- Skærme ----------

/// Adressen på en skærm. En ny hver gang, så browseren altid henter den nyeste udgave.
#[tauri::command(async)]
fn screen_url(state: State<AppState>, file: String, js: bool) -> Result<String> {
    let trusted = with(&state, |p| Ok(state.settings.lock().unwrap().is_trusted(p.root())))?;
    let key = protocol::secret();
    let base = if cfg!(windows) { "http://skaerm.localhost" } else { "skaerm://localhost" };
    let path = percent_encoding::utf8_percent_encode(&file, percent_encoding::CONTROLS).to_string().replace(' ', "%20").replace('#', "%23").replace('?', "%3F");
    let url = format!("{base}/{key}/{path}");
    state.views.lock().unwrap().insert(key, protocol::View { file, js: js && trusted });
    Ok(url)
}

#[tauri::command]
fn screen_closed(state: State<AppState>, url: String) {
    if let Some(key) = url.split('/').nth(3) {
        state.views.lock().unwrap().remove(key);
    }
}

const BLANK: &str = "<!doctype html>\n<html lang=\"da\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <title>Ny skærm</title>\n  <link rel=\"stylesheet\" href=\"../tokens.css\">\n  <style>\n    body { margin: 0; padding: 24px; font-family: system-ui, sans-serif; }\n  </style>\n</head>\n<body>\n  <h1>Ny skærm</h1>\n</body>\n</html>\n";

#[derive(Deserialize)]
struct Spot {
    x: i64,
    y: i64,
    bredde: i64,
    hoejde: i64,
}

#[derive(Serialize)]
struct Added {
    file: String,
    after: After,
}

/// En ny skærm: tom, eller med kode fra udklipsholderen eller en fil.
#[tauri::command(async)]
fn screen_add(state: State<AppState>, text: Option<String>, name: Option<String>, kilde: Option<String>, spot: Spot) -> Result<Added> {
    let html = match &text {
        None => BLANK,
        Some(text) => {
            let html = paste::unfence(text);
            if paste::is_component(html) {
                return Err("react".into());
            }
            if !paste::is_html(html) {
                return Err("Der er ingen HTML i det, du har indsat.".into());
            }
            html
        }
    };
    let mut file = String::new();
    let after = run(&state, "Ny skærm", |project| {
        file = project.free_name(&name.or_else(|| paste::title(html)).unwrap_or_else(|| "skærm".into()));
        let mut screens = layout::read(project).0.skaerme;
        screens.push(Placed { fil: file.clone(), x: spot.x, y: spot.y, bredde: spot.bredde, hoejde: spot.hoejde, kilde, js: None, andet: Default::default() });
        Ok(vec![Change::Create { file: file.clone(), text: html.into() }, layout::save(project, screens)?])
    })?;
    Ok(Added { file, after })
}

#[tauri::command(async)]
fn screens_remove(state: State<AppState>, files: Vec<String>) -> Result<After> {
    run(&state, "Slet skærm", |project| {
        let mut screens = layout::read(project).0.skaerme;
        screens.retain(|p| !files.contains(&p.fil));
        let mut changes = Vec::new();
        for file in only_screens(project, &files)? {
            changes.push(Change::Remove { text: project.text(&file)?.into(), file });
        }
        changes.push(layout::save(project, screens)?);
        Ok(changes)
    })
}

fn only_screens(project: &Project, files: &[String]) -> Result<Vec<String>> {
    let known = project.screens();
    if files.iter().all(|f| known.contains(f)) { Ok(files.to_vec()) } else { Err("Skærmen findes ikke længere.".into()) }
}

#[derive(Serialize)]
struct Copied {
    files: Vec<String>,
    after: After,
}

#[tauri::command(async)]
fn screens_copy(state: State<AppState>, files: Vec<String>) -> Result<Copied> {
    let mut made = Vec::new();
    let after = run(&state, "Duplikér skærm", |project| {
        let mut screens = layout::read(project).0.skaerme;
        let mut changes = Vec::new();
        for file in only_screens(project, &files)? {
            let Some(from) = screens.iter().find(|p| p.fil == file).cloned() else { continue };
            let base = file.trim_start_matches("skaerme/").trim_end_matches(".html");
            // En kopi af en kopi hedder "-kopi-2" og ikke "-kopi-kopi".
            let base = base.trim_end_matches(|c: char| c.is_ascii_digit() || c == '-').strip_suffix("-kopi").unwrap_or(base).to_string();
            let text = project.text(&file)?.to_string();
            let name = (1..)
                .map(|n| if n == 1 { format!("skaerme/{base}-kopi.html") } else { format!("skaerme/{base}-kopi-{n}.html") })
                .find(|f| !project.exists(f) && !made.contains(f))
                .unwrap();
            screens.push(Placed { fil: name.clone(), x: from.x + from.bredde + 120, ..from });
            changes.push(Change::Create { file: name.clone(), text });
            made.push(name);
        }
        changes.push(layout::save(project, screens)?);
        Ok(changes)
    })?;
    Ok(Copied { files: made, after })
}

#[tauri::command(async)]
fn screen_rename(state: State<AppState>, file: String, name: String) -> Result<Added> {
    let next = format!("skaerme/{}.html", kode::project::slug(name.trim().trim_end_matches(".html")));
    let after = run(&state, "Omdøb skærm", |project| {
        only_screens(project, std::slice::from_ref(&file))?;
        if next == file {
            return Ok(vec![]);
        }
        let mut screens = layout::read(project).0.skaerme;
        screens.iter_mut().filter(|p| p.fil == file).for_each(|p| p.fil = next.clone());
        let text = project.text(&file)?.to_string();
        let known = project.screens();
        let mut fresh = text.clone();
        if let Some(patch) = prototype::renamed(&text, &file, &next, &known)? {
            fresh = patch.apply(&text).ok_or("Rettelsen passede ikke til filen.")?;
        }
        // Den nye laves først, så den gamle kun forsvinder, hvis navnet er ledigt.
        let mut changes = vec![Change::Create { file: next.clone(), text: fresh }, Change::Remove { file: file.clone(), text }, layout::save(project, screens)?];
        // Forbindelser til skærmen følger med over på det nye navn.
        for other in known.iter().filter(|f| **f != file) {
            let Ok(text) = project.text(other) else { continue };
            if let Some(patch) = prototype::renamed(text, &file, &next, &known)? {
                changes.push(Change::Edit { file: other.clone(), patch });
            }
        }
        Ok(changes)
    })?;
    Ok(Added { file: next, after })
}

/// Flyt, ny størrelse, navn på AI'en, og JS til og fra.
#[tauri::command(async)]
fn screens_place(state: State<AppState>, screens: Vec<Placed>, label: String) -> Result<After> {
    run(&state, &label, |project| Ok(vec![layout::save(project, screens)?]))
}

// ---------- Rettelser ----------

/// De egenskaber, design-fanen kan rette. Resten rettes i koden.
const PROPERTIES: &[&str] = &[
    "color", "background-color", "width", "height", "min-width", "max-width", "min-height", "max-height", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "margin-top", "margin-right", "margin-bottom", "margin-left", "gap", "font-size", "font-weight", "line-height", "text-align", "border-radius",
    "left", "top", "right", "bottom",
];

fn known(property: &str) -> Result<()> {
    let variable = property.strip_prefix("--").is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_'));
    if variable || PROPERTIES.contains(&property) { Ok(()) } else { Err("Egenskaben kan ikke rettes her.".into()) }
}

#[tauri::command(async)]
fn edit_text(state: State<AppState>, file: String, after: Option<usize>, ordinal: usize, shown: String, wanted: String) -> Result<After> {
    edit(&state, "Ret tekst", &file, |source| patch::text(source, after, ordinal, &shown, &wanted))
}

#[tauri::command(async)]
fn edit_texts(state: State<AppState>, file: String, list: Vec<patch::Wanted>, cut: Vec<usize>) -> Result<After> {
    edit(&state, "Ret tekst", &file, |source| patch::texts(source, &list, &cut))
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
    /// `None`, når egenskaben ikke er sat i reglen endnu.
    value: Option<String>,
}

#[tauri::command(async)]
fn rule_info(state: State<AppState>, screen: String, mark: String, property: String) -> Result<RuleInfo> {
    let (file, index, is_css) = parse_mark(&mark, &screen)?;
    with(&state, |project| {
        let source = project.text(file)?;
        let rules = patch::rules_in(source, is_css);
        let rule: &css::Rule = rules.get(index).ok_or("Reglen findes ikke længere.")?;
        let decl = patch::deciding(&rule.decls, &property);
        Ok(RuleInfo {
            file: file.into(),
            line: line_of(source, decl.map_or(rule.selector.start, |d| d.value.start)),
            selector: short(rule.selector.of(source)),
            value: decl.map(|d| short(d.value.of(source))),
        })
    })
}

#[tauri::command(async)]
fn edit_rule(state: State<AppState>, screen: String, mark: String, property: String, value: String) -> Result<After> {
    known(&property)?;
    let (file, index, is_css) = parse_mark(&mark, &screen)?;
    edit(&state, "Ret stil", file, |source| patch::rule(source, is_css, index, &property, &value))
}

#[tauri::command(async)]
fn edit_element(state: State<AppState>, file: String, id: usize, property: String, value: String, important: bool) -> Result<After> {
    known(&property)?;
    edit(&state, "Ret stil", &file, |source| patch::inline(source, id, &property, &value, important))
}

/// Flere værdier i ét trin. Mærkerne må kun pege på skærmens egen fil.
#[tauri::command(async)]
fn edit_styles(state: State<AppState>, file: String, list: Vec<Wish>, label: String) -> Result<After> {
    let mut styles = Vec::new();
    for w in list {
        known(&w.property)?;
        let rule = match &w.mark {
            None => None,
            Some(mark) => match parse_mark(mark, &file)? {
                (_, index, false) => Some(index),
                _ => return Err("Reglen hører ikke til skærmen.".into()),
            },
        };
        styles.push(patch::Style { rule, id: w.id, property: w.property, value: w.value, important: w.important });
    }
    edit(&state, &label, &file, |source| patch::styles(source, &styles))
}

#[derive(Deserialize)]
struct Wish {
    mark: Option<String>,
    id: usize,
    property: String,
    value: String,
    important: bool,
}

// ---------- Hele elementer ----------

/// Koden for hvert element, klar til udklipsholderen.
#[tauri::command(async)]
fn elements_code(state: State<AppState>, file: String, picks: Vec<Pick>) -> Result<Vec<String>> {
    with(&state, |project| elements::code(project.text(&file)?, &picks))
}

#[tauri::command(async)]
fn elements_remove(state: State<AppState>, file: String, picks: Vec<Pick>, label: String) -> Result<After> {
    edit(&state, &label, &file, |source| elements::remove(source, &picks))
}

#[derive(Serialize)]
struct Put {
    /// Hvor elementerne nu står i filen.
    ids: Vec<usize>,
    after: After,
}

#[tauri::command(async)]
fn elements_insert(state: State<AppState>, file: String, spot: elements::Spot, codes: Vec<String>, label: String) -> Result<Put> {
    let mut ids = Vec::new();
    let after = edit(&state, &label, &file, |source| {
        let (patch, found) = elements::insert(source, &spot, &codes)?;
        ids = found;
        Ok(patch)
    })?;
    Ok(Put { ids, after })
}

#[tauri::command(async)]
fn elements_move(state: State<AppState>, file: String, picks: Vec<Pick>, spot: elements::Spot) -> Result<Put> {
    let mut ids = Vec::new();
    let after = edit(&state, "Flyt", &file, |source| {
        let (patch, found) = elements::relocate(source, &picks, &spot)?;
        ids = found;
        Ok(patch)
    })?;
    Ok(Put { ids, after })
}

#[tauri::command(async)]
fn step(state: State<AppState>, back: bool) -> Result<Option<After>> {
    with(&state, |project| {
        let done = if back { project.undo()? } else { project.redo()? };
        Ok(done.map(|s| after(&state, project, &s.changes)))
    })
}

// ---------- Prototype og Afspil ----------

/// Forbindelserne på alle skærme.
#[tauri::command(async)]
fn prototype(state: State<AppState>) -> Result<HashMap<String, Links>> {
    with(&state, |project| {
        let screens = project.screens();
        Ok(screens.iter().filter_map(|f| Some((f.clone(), prototype::read(project.text(f).ok()?, &screens)))).collect())
    })
}

#[tauri::command(async)]
fn link_set(state: State<AppState>, file: String, id: usize, link: Option<Connection>) -> Result<After> {
    let label = if link.is_some() { "Forbindelse" } else { "Fjern forbindelse" };
    edit(&state, label, &file, |source| prototype::set(source, id, link.as_ref()))
}

/// Åbner afspilleren i sit eget vindue. Er den åben, begynder den forfra på skærmen.
#[tauri::command(async)]
fn play(app: AppHandle, state: State<AppState>, file: String) -> Result<()> {
    with(&state, |project| only_screens(project, std::slice::from_ref(&file)))?;
    *state.playing.lock().unwrap() = Some(file.clone());
    guard::open_player(&app, &file).map_err(|e| format!("Afspil kunne ikke åbnes: {e}"))
}

#[derive(Serialize)]
struct Playing {
    project: Info,
    file: Option<String>,
}

#[tauri::command(async)]
fn playing(state: State<AppState>) -> Result<Playing> {
    let file = state.playing.lock().unwrap().clone();
    with(&state, |project| Ok(Playing { project: info(&state, project), file }))
}

#[tauri::command(async)]
fn play_full(window: tauri::WebviewWindow, on: bool) -> Result<()> {
    window.set_fullscreen(on).map_err(|e| e.to_string())
}

/// Et link fra en prototype åbner i computerens egen browser.
#[tauri::command(async)]
fn open_link(app: AppHandle, url: String) -> Result<()> {
    let low = url.to_ascii_lowercase();
    if !["https://", "http://", "mailto:", "tel:"].iter().any(|p| low.starts_with(p)) {
        return Err("Adressen kan ikke åbnes.".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

// ---------- Kode-fanen ----------

#[derive(Serialize)]
struct Element {
    line: usize,
    code: String,
    /// Starttagget i editoren.
    from: usize,
    to: usize,
}

#[tauri::command(async)]
fn element(state: State<AppState>, file: String, id: usize) -> Result<Element> {
    with(&state, |project| {
        let source = project.text(&file)?;
        let page = html::read(source);
        let tag = page.tags.get(id).ok_or("Elementet findes ikke.")?;
        let (from, to) = editor::place_of(source, id).ok_or("Elementet findes ikke.")?;
        Ok(Element { line: line_of(source, tag.span.start), code: short(tag.span.of(source)), from, to })
    })
}

#[tauri::command(async)]
fn tag_at(state: State<AppState>, file: String, place: usize) -> Result<Option<usize>> {
    with(&state, |project| Ok(editor::tag_at(project.text(&file)?, place)))
}

#[derive(Serialize)]
struct Code {
    text: String,
    /// Skrevet, men ikke gemt endnu: (udgangspunkt, tekst).
    draft: Option<(String, String)>,
}

fn is_code(file: &str) -> Result<()> {
    if [".html", ".css", ".js"].iter().any(|e| file.ends_with(e)) { Ok(()) } else { Err("Filen kan ikke rettes her.".into()) }
}

#[tauri::command(async)]
fn code(state: State<AppState>, file: String) -> Result<Code> {
    is_code(&file)?;
    let text = with(&state, |project| Ok(editor::shown(project.text(&file)?)))?;
    let draft = state.drafts.lock().unwrap().get(&file).cloned();
    Ok(Code { text, draft })
}

/// Husker det, der bliver skrevet, så intet går tabt, hvis appen lukker eller fryser.
#[tauri::command(async)]
fn draft(state: State<AppState>, file: String, base: String, text: Option<String>) -> Result<()> {
    is_code(&file)?;
    let mut drafts = state.drafts.lock().unwrap();
    match text {
        Some(text) => drafts.insert(file, (base, text)),
        None => drafts.remove(&file),
    };
    Ok(())
}

/// Svarer "ændret", hvis filen er blevet en anden, siden der blev skrevet.
#[tauri::command(async)]
fn type_code(state: State<AppState>, file: String, base: String, text: String) -> Result<After> {
    is_code(&file)?;
    let save = || edit(&state, "Ret kode", &file, |source| editor::typed(source, &base, &text));
    // Er filen ændret udefra i mellemtiden, kendes den nye udgave nu, og editoren får besked om de to udgaver.
    let done = save().or_else(|_| save())?;
    let mut drafts = state.drafts.lock().unwrap();
    if drafts.get(&file).is_some_and(|(_, t)| *t == text) {
        drafts.remove(&file);
    }
    Ok(done)
}

/// Når appen lukker, gemmes også kode, der ikke er færdig. Passer den ikke til filen længere, lægges den ved siden af.
fn save_drafts(state: &AppState, project: &mut Project) {
    for (file, (base, text)) in state.drafts.lock().unwrap().drain() {
        if project.edit("Ret kode", &file, |source| editor::typed(source, &base, &text)).is_ok() {
            continue;
        }
        let (name, ending) = file.rsplit_once('.').unwrap_or((&file, "html"));
        let beside = (1..).map(|n| format!("{name}-kladde-{n}.{ending}")).find(|f| !project.exists(f)).unwrap();
        if let Err(e) = project.write(&beside, &text) {
            eprintln!("{e}");
        }
    }
}

/// Holder øje med, om fx Cursor ændrer filerne.
fn follow(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(300));
        let state = app.state::<AppState>();
        let news = {
            let mut open = state.project.lock().unwrap();
            let Some(project) = open.as_mut() else { continue };
            let found = project.poll();
            if found.files.is_empty() && !found.screens {
                continue;
            }
            let changes = found.files.into_iter().map(|file| Changed { file, line: 1, before: String::new(), after: String::new(), old: String::new(), new: String::new(), shift: (0, 0), lost: (0, 0) }).collect();
            After { changes, info: info(&state, project) }
        };
        let _ = app.emit("udefra", news);
    });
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
            settings: Mutex::default(),
            drafts: Mutex::default(),
            views: Mutex::default(),
            pulse: AtomicU64::new(0),
            playing: Mutex::default(),
            recovered: AtomicBool::new(false),
            test: std::env::var("SETPIECE_PROEVE").ok().filter(|t| !t.is_empty()),
        })
        .register_asynchronous_uri_scheme_protocol("skaerm", |context, request, responder| {
            let app = context.app_handle().clone();
            std::thread::spawn(move || responder.respond(protocol::respond(&app.state::<AppState>(), &request)));
        })
        .invoke_handler(tauri::generate_handler![
            start, project_new, project_open, project_example, project_close, project_trust, screen_url, screen_closed, screen_add, screens_remove, screens_copy,
            screen_rename, screens_place, edit_text, edit_texts, rule_info, edit_rule, edit_element, edit_styles, elements_code, elements_remove, elements_insert, elements_move, step, prototype, link_set, play, playing, play_full, open_link, element, tag_at, code, draft, type_code, pulse, replace_window, sharpen, test_done, canary
        ])
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .on_window_event(|window, event| {
            // Skiftes et frosset vindue ud, bliver kladderne og vises i det nye.
            if let (WindowEvent::CloseRequested { .. }, true) = (event, window.label().starts_with(guard::MAIN)) {
                guard::close_player(window.app_handle());
                let state = window.state::<AppState>();
                let mut open = state.project.lock().unwrap();
                if let Some(project) = open.as_mut() {
                    save_drafts(&state, project);
                }
            }
        })
        .setup(|app| {
            if app.state::<AppState>().test.is_none() {
                let folder = app.path().app_config_dir()?;
                *app.state::<AppState>().settings.lock().unwrap() = Settings::load(&folder);
            }
            follow(app.handle().clone());
            guard::open_window(app.handle())?;
            guard::watch(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("appen kunne ikke starte");
}
