//! Appens egne indstillinger på denne computer: seneste projekter, og hvilke der må køre kode.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    recent: Vec<PathBuf>,
    trusted: Vec<PathBuf>,
    last: Option<PathBuf>,
    #[serde(skip)]
    place: Option<PathBuf>,
}

#[derive(Serialize)]
pub struct Recent {
    name: String,
    path: String,
}

/// Windows skriver `\\?\` foran stier, som ingen har brug for at se.
pub fn readable(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").filter(|t| !t.starts_with("UNC")).unwrap_or(&text).to_string()
}

impl Settings {
    pub fn load(folder: &Path) -> Self {
        let place = folder.join("indstillinger.json");
        let read: Settings = std::fs::read(&place).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Settings { place: Some(place), ..read }
    }

    /// Kan de ikke gemmes, virker appen stadig.
    pub fn save(&self) {
        let Some(place) = &self.place else { return };
        let write = || -> std::io::Result<()> {
            std::fs::create_dir_all(place.parent().unwrap())?;
            std::fs::write(place, serde_json::to_vec_pretty(self)?)
        };
        if let Err(e) = write() {
            eprintln!("indstillingerne kunne ikke gemmes: {e}");
        }
    }

    pub fn is_trusted(&self, root: &Path) -> bool {
        self.trusted.iter().any(|p| p == root)
    }

    pub fn opened(&mut self, root: &Path, trust: bool) {
        self.recent.retain(|p| p != root);
        self.recent.insert(0, root.into());
        self.recent.truncate(12);
        self.last = Some(root.into());
        if trust && !self.is_trusted(root) {
            self.trusted.push(root.into());
        }
    }

    pub fn closed(&mut self) {
        self.last = None;
    }

    pub fn last(&self) -> Option<PathBuf> {
        self.last.clone().filter(|p| p.is_dir())
    }

    pub fn recent(&self) -> Vec<Recent> {
        let named = |p: &PathBuf| Recent { name: p.file_name().unwrap_or_default().to_string_lossy().into_owned(), path: readable(p) };
        self.recent.iter().filter(|p| p.is_dir()).map(named).collect()
    }
}
