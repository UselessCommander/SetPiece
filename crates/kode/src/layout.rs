//! `projekt.json`: hvor skærmene ligger på lærredet. Alt, der ses på en skærm, står i dens egen fil.

use crate::patch::diff;
use crate::project::{Change, Project};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

pub const FILE: &str = "projekt.json";

fn whole<'de, D: Deserializer<'de>>(d: D) -> Result<i64, D::Error> {
    Ok(f64::deserialize(d)?.round().clamp(-1e7, 1e7) as i64)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Placed {
    pub fil: String,
    #[serde(deserialize_with = "whole")]
    pub x: i64,
    #[serde(deserialize_with = "whole")]
    pub y: i64,
    #[serde(deserialize_with = "whole")]
    pub bredde: i64,
    #[serde(deserialize_with = "whole")]
    pub hoejde: i64,
    /// Hvilken AI skærmen kommer fra. Vises, når skærme sammenlignes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kilde: Option<String>,
    /// `false`, når skærmens JS er slået fra.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub js: Option<bool>,
    /// Det, en nyere udgave af appen har skrevet, må ikke gå tabt.
    #[serde(flatten)]
    pub andet: Map<String, Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Layout {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub skaerme: Vec<Placed>,
    #[serde(flatten)]
    pub andet: Map<String, Value>,
}

impl Default for Layout {
    fn default() -> Self {
        Layout { version: 1, skaerme: Vec::new(), andet: Map::new() }
    }
}

const SIZES: [(i64, i64); 3] = [(390, 844), (834, 1194), (1440, 900)];

fn stored(project: &mut Project) -> Result<Layout, String> {
    if !project.exists(FILE) {
        return Ok(Layout::default());
    }
    let text = project.text(FILE)?;
    // Den første testudgave gemte kun en liste.
    if text.trim_start().starts_with('[') {
        return serde_json::from_str(text).map(|skaerme| Layout { skaerme, ..Layout::default() }).map_err(|e| broken(&e));
    }
    serde_json::from_str(text).map_err(|e| broken(&e))
}

fn broken(e: &serde_json::Error) -> String {
    format!("projekt.json kan ikke læses (linje {}). Ret den, eller slet den, så placerer appen skærmene igen.", e.line())
}

/// Placeringerne, som de skal vises. Skærme uden plads får en, men intet bliver gemt, før noget flyttes.
pub fn read(project: &mut Project) -> (Layout, Option<String>) {
    let (mut layout, problem) = match stored(project) {
        Ok(layout) => (layout, None),
        Err(e) => (Layout::default(), Some(e)),
    };
    let files = project.screens();
    layout.skaerme.retain(|p| files.contains(&p.fil));
    let fresh = layout.skaerme.is_empty();
    // Skærme viser hele siden og kan være meget høje, så nye kommer til højre for de andre og ikke under.
    let right = layout.skaerme.iter().map(|p| p.x + p.bredde).max().map_or(0, |x| x + 120);
    let top = layout.skaerme.iter().map(|p| p.y).min().unwrap_or(0);
    let mut n = 0;
    for fil in files {
        if layout.skaerme.iter().any(|p| p.fil == fil) {
            continue;
        }
        let (bredde, hoejde) = if fresh { SIZES[((n / 3 + n) % 3) as usize] } else { SIZES[2] };
        layout.skaerme.push(Placed { fil, x: right + (n % 10) * 1560, y: top + n / 10 * 6000, bredde, hoejde, kilde: None, js: None, andet: Map::new() });
        n += 1;
    }
    (layout, problem)
}

/// Ændringen, der gemmer nye placeringer. Kan `projekt.json` ikke læses, bliver den ikke overskrevet.
pub fn save(project: &mut Project, skaerme: Vec<Placed>) -> Result<Change, String> {
    let mut layout = stored(project)?;
    layout.version = layout.version.max(1);
    layout.skaerme = skaerme;
    let text = serde_json::to_string_pretty(&layout).map_err(|e| e.to_string())? + "\n";
    if !project.exists(FILE) {
        return Ok(Change::Create { file: FILE.into(), text });
    }
    Ok(Change::Edit { file: FILE.into(), patch: diff(project.text(FILE)?, &text) })
}
