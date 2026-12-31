//! Appens kerne: fra klik til kode. Kender hverken Tauri eller brugerfladen, så alt kan testes for sig.

pub mod css;
pub mod editor;
pub mod elements;
pub mod html;
pub mod layout;
pub mod paste;
pub mod patch;
pub mod project;
pub mod prototype;
pub mod serve;

use serde::{Deserialize, Serialize};

/// Et stykke af filen i bytes. `end` er ikke med.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

impl Span {
    pub fn new(start: usize, end: usize) -> Self {
        Span { start, end }
    }
    pub fn of<'a>(&self, source: &'a str) -> &'a str {
        &source[self.start..self.end]
    }
}

/// Linjenummeret, som en editor ville vise det.
pub fn line_of(source: &str, at: usize) -> usize {
    source.as_bytes()[..at.min(source.len())].iter().filter(|b| **b == b'\n').count() + 1
}
