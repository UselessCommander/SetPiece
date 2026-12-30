//! Kode-fanen. Editoren kender kun `\n` og tæller i UTF-16, mens filen har sine egne linjeskift og tælles i bytes.

use crate::html::{self, Html};
use crate::patch::{Patch, Refused};
use crate::Span;

/// Som editoren viser filen.
pub fn shown(source: &str) -> String {
    source.replace("\r\n", "\n").replace('\r', "\n")
}

/// Fra en plads i editoren til en plads i filen.
fn to_byte(source: &str, wanted: usize) -> usize {
    let (mut seen, mut chars) = (0, source.char_indices().peekable());
    while let Some((at, c)) = chars.next() {
        if seen >= wanted {
            return at;
        }
        if c == '\r' && chars.peek().is_some_and(|(_, n)| *n == '\n') {
            chars.next();
        }
        seen += c.len_utf16();
    }
    source.len()
}

fn from_byte(source: &str, at: usize) -> usize {
    shown(&source[..at]).encode_utf16().count()
}

/// Rettelsen fra det, der blev skrevet i editoren. Linjeskift, ingen har rørt, bliver stående, som de er.
pub fn typed(source: &str, base: &str, wanted: &str) -> Result<Patch, Refused> {
    let known = shown(source);
    if known != shown(base) {
        return Err("ændret".into());
    }
    let wanted = shown(wanted);
    let part = crate::patch::diff(&known, &wanted);
    let units = |to: usize| known[..to].encode_utf16().count();
    let span = Span::new(to_byte(source, units(part.at)), to_byte(source, units(part.at + part.old.len())));
    let new = if source.contains("\r\n") { part.new.replace('\n', "\r\n") } else { part.new };
    Ok(Patch { at: span.start, old: span.of(source).into(), new })
}

/// Elementets starttag i editoren.
pub fn place_of(source: &str, tag: usize) -> Option<(usize, usize)> {
    let page = html::read(source);
    let span = page.tags.get(tag)?.span;
    Some((from_byte(source, span.start), from_byte(source, span.end)))
}

/// Nummeret på det starttag, der begynder netop her.
pub fn tag_at(source: &str, place: usize) -> Option<usize> {
    let at = to_byte(source, place);
    html::read(source).tags.iter().position(|t| t.span.start == at)
}

/// Når der skrives i koden, får elementerne nye numre. `(fra, forskel)` siger, hvordan de gamle flytter sig.
pub fn shift(before: &Html, after: &Html, patch: &Patch) -> (usize, i64) {
    let end = patch.at + patch.old.len();
    let from = before.tags.iter().position(|t| t.span.start >= end).unwrap_or(before.tags.len());
    (from, after.tags.len() as i64 - before.tags.len() as i64)
}

/// Elementer i det ændrede stykke, når de er byttet ud med nogle andre. De findes ikke længere under samme nummer.
pub fn lost(before: &Html, after: &Html, patch: &Patch) -> (usize, usize) {
    let inside = |page: &Html, length: usize| {
        let from = page.tags.partition_point(|t| t.span.start < patch.at);
        (from, page.tags.partition_point(|t| t.span.start < patch.at + length).max(from))
    };
    let (a, b) = inside(before, patch.old.len());
    let (c, d) = inside(after, patch.new.len());
    let same = b - a == d - c && before.tags[a..b].iter().zip(&after.tags[c..d]).all(|(x, y)| x.name == y.name);
    if same { (0, 0) } else { (a, b) }
}
