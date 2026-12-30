//! Projektmappen: filer, gem og fortryd. Der er kun én historik, uanset hvem der retter, og hvad der bliver rettet.

use crate::patch::{diff, Patch, Refused};
use std::collections::{BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Clone, Debug, PartialEq)]
pub enum Change {
    Edit { file: String, patch: Patch },
    Create { file: String, text: String },
    Remove { file: String, text: String },
}

impl Change {
    pub fn file(&self) -> &str {
        match self {
            Change::Edit { file, .. } | Change::Create { file, .. } | Change::Remove { file, .. } => file,
        }
    }
    fn reversed(&self) -> Self {
        match self.clone() {
            Change::Edit { file, patch } => Change::Edit { file, patch: patch.reversed() },
            Change::Create { file, text } => Change::Remove { file, text },
            Change::Remove { file, text } => Change::Create { file, text },
        }
    }
}

/// Ét trin i fortryd. Det kan røre flere filer, fx når en skærm bliver slettet og forsvinder fra `projekt.json`.
#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub label: String,
    pub changes: Vec<Change>,
}

impl Step {
    pub fn new(label: &str, changes: Vec<Change>) -> Self {
        Step { label: label.into(), changes }
    }
    fn reversed(&self) -> Self {
        Step { label: self.label.clone(), changes: self.changes.iter().rev().map(Change::reversed).collect() }
    }
}

type Stamp = (Option<SystemTime>, u64);

pub struct Project {
    root: PathBuf,
    /// Filerne, som de var, da de sidst blev læst eller gemt.
    files: HashMap<String, String>,
    stamps: HashMap<String, Stamp>,
    /// Set ændret én gang. Filen læses først, når den er i ro, så vi ikke får en halv fil.
    waiting: HashMap<String, Option<Stamp>>,
    listed: Vec<String>,
    /// Ændret udefra og opdaget midt i en rettelse. Meldes ved næste `poll`.
    found: Vec<String>,
    undo: Vec<Step>,
    redo: Vec<Step>,
}

/// Hvad et andet program har ændret siden sidst.
#[derive(Debug, Default, PartialEq)]
pub struct Outside {
    pub files: Vec<String>,
    /// Der er kommet skærme til, eller nogle er væk.
    pub screens: bool,
}

/// Må stien bruges? Aldrig ud af mappen, og aldrig noget, som Windows forstår på sin egen måde.
pub fn safe_path(path: &str) -> bool {
    !path.contains(['\\', ':', '\0']) && path.split('/').all(|p| !p.is_empty() && p != "." && p != ".." && !p.ends_with(['.', ' ']))
}

/// Et filnavn, der er let at læse og virker overalt: "Blåbær & Brød" bliver til "blaabaer-broed".
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        match c {
            'æ' | 'ä' => out.push_str("ae"),
            'ø' | 'ö' => out.push_str("oe"),
            'å' => out.push_str("aa"),
            'é' | 'è' | 'ê' => out.push('e'),
            'ü' => out.push('u'),
            _ if c.is_ascii_alphanumeric() => out.push(c),
            _ if out.is_empty() || out.ends_with('-') => {}
            _ => out.push('-'),
        }
        if out.len() >= 40 {
            break;
        }
    }
    let out = out.trim_end_matches('-').to_string();
    // Navne, som Windows har reserveret.
    let taken = matches!(out.as_str(), "con" | "prn" | "aux" | "nul") || (out.len() == 4 && (out.starts_with("com") || out.starts_with("lpt")));
    if out.is_empty() { "skaerm".into() } else if taken { out + "-1" } else { out }
}

impl Project {
    pub fn open(root: &Path) -> Result<Self, String> {
        let root = root.canonicalize().map_err(|e| format!("Mappen kunne ikke åbnes: {e}"))?;
        let mut project = Project {
            root,
            files: HashMap::new(),
            stamps: HashMap::new(),
            waiting: HashMap::new(),
            listed: Vec::new(),
            found: Vec::new(),
            undo: Vec::new(),
            redo: Vec::new(),
        };
        project.listed = project.screens();
        Ok(project)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn on_disk(&self, file: &str) -> Result<PathBuf, String> {
        if !safe_path(file) {
            return Err("Stien peger uden for projektet.".into());
        }
        let path = self.root.join(file);
        // Et link i mappen må heller ikke føre ud af den.
        let mut known = path.as_path();
        while !known.exists() {
            known = known.parent().ok_or("Stien findes ikke.")?;
        }
        let real = known.canonicalize().map_err(|e| e.to_string())?;
        if real.starts_with(&self.root) { Ok(path) } else { Err("Stien peger uden for projektet.".into()) }
    }

    fn stamp(&self, file: &str) -> Option<Stamp> {
        let data = std::fs::metadata(self.on_disk(file).ok()?).ok()?;
        Some((data.modified().ok(), data.len()))
    }

    pub fn exists(&self, file: &str) -> bool {
        self.on_disk(file).is_ok_and(|p| p.exists())
    }

    pub fn bytes(&self, file: &str) -> Result<Vec<u8>, String> {
        std::fs::read(self.on_disk(file)?).map_err(|e| format!("{file} kunne ikke læses: {e}"))
    }

    fn read(&self, file: &str) -> Result<String, String> {
        String::from_utf8(self.bytes(file)?).map_err(|_| format!("{file} er ikke gemt som UTF-8 og kan ikke rettes her."))
    }

    pub fn text(&mut self, file: &str) -> Result<&str, String> {
        if !self.files.contains_key(file) {
            let stamp = self.stamp(file);
            let text = self.read(file)?;
            self.remember(file, text, stamp);
        }
        Ok(&self.files[file])
    }

    fn remember(&mut self, file: &str, text: String, stamp: Option<Stamp>) {
        self.files.insert(file.to_string(), text);
        self.waiting.remove(file);
        if let Some(stamp) = stamp {
            self.stamps.insert(file.to_string(), stamp);
        }
    }

    fn forget(&mut self, file: &str) {
        self.files.remove(file);
        self.stamps.remove(file);
        self.waiting.remove(file);
    }

    /// Skriver først en ny fil ved siden af, så et nedbrud aldrig efterlader en halv fil.
    pub fn write(&mut self, file: &str, text: &str) -> Result<(), String> {
        let path = self.on_disk(file)?;
        let failed = |e: std::io::Error| format!("{file} kunne ikke gemmes: {e}");
        std::fs::create_dir_all(path.parent().unwrap_or(&self.root)).map_err(failed)?;
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let temporary = path.with_file_name(format!(".{name}.gemmer"));
        let mut out = std::fs::File::create(&temporary).map_err(failed)?;
        out.write_all(text.as_bytes()).and_then(|_| out.sync_all()).map_err(failed)?;
        drop(out);
        std::fs::rename(&temporary, &path).map_err(failed)?;
        let stamp = self.stamp(file);
        self.remember(file, text.to_string(), stamp);
        self.listed = self.screens();
        Ok(())
    }

    /// Står der det i filen, som vi tror? Ellers bliver den nye udgave taget med i historikken i stedet for at blive overskrevet.
    fn check(&mut self, file: &str) -> Result<String, Refused> {
        let known = self.text(file)?.to_string();
        if self.bytes(file).ok().as_deref() != Some(known.as_bytes()) {
            self.adopt(file);
            self.found.push(file.to_string());
            return Err(format!("{file} er lige ændret i et andet program. Den nye udgave vises nu, og din rettelse er ikke gemt. Prøv igen."));
        }
        Ok(known)
    }

    fn change(&mut self, change: &Change) -> Result<(), Refused> {
        match change {
            Change::Edit { file, patch } => {
                let known = self.check(file)?;
                let next = patch.apply(&known).ok_or("Filen har ændret sig, så rettelsen passer ikke længere.")?;
                self.write(file, &next)
            }
            Change::Create { file, text } => {
                if self.exists(file) {
                    return Err(format!("{file} findes allerede."));
                }
                self.write(file, text)
            }
            Change::Remove { file, text } => {
                if self.check(file)? != *text {
                    return Err(format!("{file} har ændret sig og er ikke slettet."));
                }
                std::fs::remove_file(self.on_disk(file)?).map_err(|e| format!("{file} kunne ikke slettes: {e}"))?;
                self.forget(file);
                self.listed = self.screens();
                Ok(())
            }
        }
    }

    /// Enten sker hele trinnet, eller også sker intet af det.
    fn perform(&mut self, step: &Step) -> Result<(), Refused> {
        for (i, change) in step.changes.iter().enumerate() {
            if let Err(e) = self.change(change) {
                for done in step.changes[..i].iter().rev() {
                    let _ = self.change(&done.reversed());
                }
                return Err(e);
            }
        }
        Ok(())
    }

    pub fn run(&mut self, step: Step) -> Result<(), Refused> {
        let real = |c: &Change| !matches!(c, Change::Edit { patch, .. } if patch.old == patch.new);
        let step = Step { changes: step.changes.into_iter().filter(real).collect(), ..step };
        if !step.changes.is_empty() {
            self.perform(&step)?;
            self.undo.push(step);
            self.redo.clear();
        }
        Ok(())
    }

    pub fn edit(&mut self, label: &str, file: &str, make: impl FnOnce(&str) -> Result<Patch, Refused>) -> Result<Patch, Refused> {
        let patch = make(self.text(file)?)?;
        self.run(Step::new(label, vec![Change::Edit { file: file.into(), patch: patch.clone() }]))?;
        Ok(patch)
    }

    pub fn undo(&mut self) -> Result<Option<Step>, Refused> {
        let Some(step) = self.undo.last().cloned() else { return Ok(None) };
        let back = step.reversed();
        self.perform(&back)?;
        self.undo.pop();
        self.redo.push(step);
        Ok(Some(back))
    }

    pub fn redo(&mut self) -> Result<Option<Step>, Refused> {
        let Some(step) = self.redo.last().cloned() else { return Ok(None) };
        self.perform(&step)?;
        self.redo.pop();
        self.undo.push(step.clone());
        Ok(Some(step))
    }

    /// Hvad der kan fortrydes og gentages.
    pub fn next(&self) -> (Option<&str>, Option<&str>) {
        (self.undo.last().map(|s| s.label.as_str()), self.redo.last().map(|s| s.label.as_str()))
    }

    /// Tager den udgave, et andet program har gemt, med i historikken.
    fn adopt(&mut self, file: &str) -> bool {
        let Some(known) = self.files.get(file).cloned() else { return false };
        let stamp = self.stamp(file);
        let change = if stamp.is_none() {
            self.forget(file);
            Change::Remove { file: file.into(), text: known }
        } else {
            let Ok(text) = self.read(file) else {
                self.forget(file);
                return true;
            };
            let patch = diff(&known, &text);
            let same = known == text;
            self.remember(file, text, stamp);
            if same {
                return false;
            }
            Change::Edit { file: file.into(), patch }
        };
        self.undo.push(Step::new("Ændret i et andet program", vec![change]));
        self.redo.clear();
        true
    }

    /// Kaldes jævnligt.
    pub fn poll(&mut self) -> Outside {
        let mut out = Outside { files: std::mem::take(&mut self.found), screens: false };
        let known: Vec<String> = self.files.keys().cloned().collect();
        for file in known {
            let now = self.stamp(&file);
            if now.is_some() && now == self.stamps.get(&file).copied() {
                self.waiting.remove(&file);
            } else if self.waiting.get(&file) == Some(&now) {
                if self.adopt(&file) {
                    out.files.push(file);
                }
            } else {
                self.waiting.insert(file, now);
            }
        }
        let listed = self.screens();
        out.screens = listed != self.listed;
        self.listed = listed;
        out
    }

    fn list(&self, folder: &str, ending: &str) -> Vec<String> {
        let found = std::fs::read_dir(self.root.join(folder)).into_iter().flatten().flatten();
        let names: BTreeSet<String> = found
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| n.to_lowercase().ends_with(ending) && !n.starts_with('.'))
            .map(|n| if folder.is_empty() { n } else { format!("{folder}/{n}") })
            .collect();
        names.into_iter().collect()
    }

    /// Alle HTML-filer i `skaerme/`, i rækkefølge.
    pub fn screens(&self) -> Vec<String> {
        self.list("skaerme", ".html")
    }

    /// CSS og JS, der kan rettes i kode-fanen.
    pub fn code_files(&self) -> Vec<String> {
        ["", "skaerme", "komponenter", "filer"].iter().flat_map(|f| [self.list(f, ".css"), self.list(f, ".js")]).flatten().collect()
    }

    /// Et navn i `skaerme/`, som ingen bruger endnu.
    pub fn free_name(&self, wanted: &str) -> String {
        let base = slug(wanted);
        (1..)
            .map(|n| if n == 1 { format!("skaerme/{base}.html") } else { format!("skaerme/{base}-{n}.html") })
            .find(|f| !self.exists(f))
            .unwrap()
    }
}
