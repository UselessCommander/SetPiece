//! Projektmappen: filer, gem og fortryd. Der er kun én historik, uanset hvem der retter.

use crate::patch::{Patch, Refused};
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub file: String,
    pub patch: Patch,
}

pub struct Project {
    root: PathBuf,
    /// Filerne, som de var, da de sidst blev læst eller gemt.
    files: HashMap<String, String>,
    undo: Vec<Step>,
    redo: Vec<Step>,
}

/// Må stien bruges? Aldrig ud af mappen, og aldrig noget, som Windows forstår på sin egen måde.
pub fn safe_path(path: &str) -> bool {
    !path.contains(['\\', ':', '\0']) && path.split('/').all(|p| !p.is_empty() && p != "." && p != ".." && !p.ends_with(['.', ' ']))
}

impl Project {
    pub fn open(root: &Path) -> Result<Self, String> {
        let root = root.canonicalize().map_err(|e| format!("Mappen kunne ikke åbnes: {e}"))?;
        Ok(Project { root, files: HashMap::new(), undo: Vec::new(), redo: Vec::new() })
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

    pub fn bytes(&self, file: &str) -> Result<Vec<u8>, String> {
        std::fs::read(self.on_disk(file)?).map_err(|e| format!("{file} kunne ikke læses: {e}"))
    }

    pub fn text(&mut self, file: &str) -> Result<&str, String> {
        if !self.files.contains_key(file) {
            let text = String::from_utf8(self.bytes(file)?).map_err(|_| format!("{file} er ikke gemt som UTF-8 og kan ikke rettes her."))?;
            self.files.insert(file.to_string(), text);
        }
        Ok(&self.files[file])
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
        self.files.insert(file.to_string(), text.to_string());
        Ok(())
    }

    fn change(&mut self, step: &Step) -> Result<(), Refused> {
        let known = self.text(&step.file)?.to_string();
        if self.bytes(&step.file)? != known.as_bytes() {
            // Resten af historikken passer ikke længere til filen.
            self.files.remove(&step.file);
            return Err(format!("{} er ændret i et andet program. Rettelsen er ikke gemt. Prøv igen.", step.file));
        }
        let next = step.patch.apply(&known).ok_or("Filen har ændret sig, så rettelsen passer ikke længere.")?;
        self.write(&step.file, &next)
    }

    pub fn edit(&mut self, file: &str, make: impl FnOnce(&str) -> Result<Patch, Refused>) -> Result<Step, Refused> {
        let step = Step { file: file.to_string(), patch: make(self.text(file)?)? };
        if step.patch.old != step.patch.new {
            self.change(&step)?;
            self.undo.push(step.clone());
            self.redo.clear();
        }
        Ok(step)
    }

    pub fn undo(&mut self) -> Result<Option<Step>, Refused> {
        let Some(step) = self.undo.last().cloned() else { return Ok(None) };
        let back = Step { file: step.file.clone(), patch: step.patch.reversed() };
        self.change(&back)?;
        self.undo.pop();
        self.redo.push(step);
        Ok(Some(back))
    }

    pub fn redo(&mut self) -> Result<Option<Step>, Refused> {
        let Some(step) = self.redo.last().cloned() else { return Ok(None) };
        self.change(&step)?;
        self.redo.pop();
        self.undo.push(step.clone());
        Ok(Some(step))
    }

    pub fn can(&self) -> (bool, bool) {
        (!self.undo.is_empty(), !self.redo.is_empty())
    }

    /// Alle HTML-filer i `skaerme/`, i rækkefølge.
    pub fn screens(&self) -> Vec<String> {
        let found = std::fs::read_dir(self.root.join("skaerme")).into_iter().flatten().flatten();
        let names: BTreeMap<String, ()> = found
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| n.ends_with(".html") && !n.starts_with('.'))
            .map(|n| (format!("skaerme/{n}"), ()))
            .collect();
        names.into_keys().collect()
    }
}
