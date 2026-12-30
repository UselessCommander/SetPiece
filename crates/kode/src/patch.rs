//! Laver en rettelse om til den mindst mulige ændring af filen.

use crate::html::{self, Html, Kind};
use crate::{css, Span};
use serde::{Deserialize, Serialize};

/// Skift `old` ud med `new`, begyndende ved byte `at`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Patch {
    pub at: usize,
    pub old: String,
    pub new: String,
}

impl Patch {
    fn replace(source: &str, span: Span, new: &str) -> Self {
        Patch { at: span.start, old: span.of(source).to_string(), new: new.to_string() }
    }
    pub fn insert(at: usize, new: String) -> Self {
        Patch { at, old: String::new(), new }
    }
    pub fn reversed(&self) -> Self {
        Patch { at: self.at, old: self.new.clone(), new: self.old.clone() }
    }
    /// `None`, hvis der står noget andet i filen, end rettelsen regnede med.
    pub fn apply(&self, source: &str) -> Option<String> {
        let end = self.at.checked_add(self.old.len())?;
        (source.get(self.at..end)? == self.old).then(|| format!("{}{}{}", &source[..self.at], self.new, &source[end..]))
    }
}

/// Hvorfor en rettelse blev afvist. Teksten vises til brugeren.
pub type Refused = String;

/// Finder teksten i filen ud fra det, browseren viser.
pub fn find_text<'a>(source: &str, page: &'a Html, after: Option<usize>, ordinal: usize, shown: &str) -> Result<&'a html::Text, Refused> {
    let same = |t: &&html::Text| t.kind != Kind::Raw && matches_shown(&html::shown(source, t), shown);
    if let Some(found) = page.texts.iter().find(|t| t.after == after && t.ordinal == ordinal).filter(same) {
        return Ok(found);
    }
    // Rodede sluttags kan forskyde tællingen. Er teksten der kun én gang efter tagget, er der ingen tvivl.
    let mut others = page.texts.iter().filter(|t| t.after == after).filter(same);
    match (others.next(), others.next()) {
        (Some(only), None) => Ok(only),
        _ => Err("Teksten på skærmen er ikke den samme som i filen. Den er nok ændret af JavaScript.".into()),
    }
}

/// `<pre>` og `<textarea>` skjuler det første linjeskift.
fn matches_shown(file: &str, shown: &str) -> bool {
    file == shown || file.strip_prefix('\n') == Some(shown)
}

pub fn text(source: &str, after: Option<usize>, ordinal: usize, shown: &str, wanted: &str) -> Result<Patch, Refused> {
    let page = html::read(source);
    let found = find_text(source, &page, after, ordinal, shown)?;
    if html::blank(wanted) {
        return Err("Teksten kan ikke være tom. Slet elementet i stedet.".into());
    }
    let mut pieces = html::decode(source, found.span, true);
    if pieces.first().is_some_and(|p| p.text == "\n") && !shown.starts_with('\n') {
        pieces.remove(0);
    }
    let wanted = wanted.replace("\r\n", "\n").replace('\r', "\n");
    // Kun stykket mellem den fælles begyndelse og den fælles slutning bliver rørt.
    let mut head = 0;
    let mut left = wanted.as_str();
    while let Some(rest) = pieces.get(head).and_then(|p| left.strip_prefix(p.text.as_str())) {
        left = rest;
        head += 1;
    }
    let mut tail = pieces.len();
    while tail > head {
        let Some(rest) = left.strip_suffix(pieces[tail - 1].text.as_str()) else { break };
        left = rest;
        tail -= 1;
    }
    let end_of = |i: usize| if i == 0 { pieces.first().map_or(found.span.end, |p| p.span.start) } else { pieces[i - 1].span.end };
    let span = Span::new(end_of(head), end_of(tail));
    let newline = if source.contains("\r\n") { "\r\n" } else { "\n" };
    let new = left.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('\n', newline);
    let patch = Patch::replace(source, span, &new);

    // Læs resultatet igen. Kun den ene tekst må være ændret.
    let after_edit = patch.apply(source).ok_or("Rettelsen passede ikke til filen.")?;
    let next = html::read(&after_edit);
    let index = page.texts.iter().position(|t| t == found).unwrap_or_default();
    let intact = next.texts.len() == page.texts.len()
        && same_tags(source, &page, &after_edit, &next)
        && page.texts.iter().zip(&next.texts).enumerate().all(|(i, (a, b))| {
            if i == index { matches_shown(&html::shown(&after_edit, b), &wanted) } else { a.span.of(source) == b.span.of(&after_edit) }
        });
    if intact { Ok(patch) } else { Err("Teksten kan ikke skrives her uden at ændre mere end den selv.".into()) }
}

fn same_tags(a_source: &str, a: &Html, b_source: &str, b: &Html) -> bool {
    a.tags.len() == b.tags.len() && a.tags.iter().zip(&b.tags).all(|(x, y)| x.span.of(a_source) == y.span.of(b_source))
}

/// Al CSS i filen, i den rækkefølge reglerne bliver nummereret.
pub fn rules_in(source: &str, is_css: bool) -> Vec<css::Rule> {
    if is_css {
        return css::read(source, 0);
    }
    let page = html::read(source);
    style_blocks(&page).flat_map(|span| css::read(span.of(source), span.start)).collect()
}

/// Indholdet af hvert `<style>`.
pub fn style_blocks(page: &Html) -> impl Iterator<Item = Span> + '_ {
    page.texts.iter().filter_map(|t| {
        let tag = &page.tags[t.after?];
        (t.kind == Kind::Raw && t.ordinal == 0 && tag.name == "style").then_some(t.span)
    })
}

/// Den samlede egenskab, som også sætter den enkelte.
pub fn shorthand(property: &str) -> Option<&'static str> {
    (property == "background-color").then_some("background")
}

/// Den egenskab i reglen, der bestemmer værdien. Den sidste vinder, medmindre en tidligere er `!important`.
pub fn deciding<'a>(decls: &'a [css::Decl], property: &str) -> Option<&'a css::Decl> {
    let fits = |d: &&css::Decl| d.name == property || Some(d.name.as_str()) == shorthand(property);
    decls.iter().rev().filter(fits).find(|d| d.important).or_else(|| decls.iter().rev().find(fits))
}

/// Hvor i værdien der skal skrives. I `background: #fff url(a.png)` er det kun farven.
fn target(value: &str, decl: &css::Decl, property: &str) -> Result<Span, Refused> {
    if decl.name == property {
        return Ok(Span::new(0, value.len()));
    }
    match css::colors(value).as_slice() {
        [one] => Ok(*one),
        _ if !value.contains(char::is_whitespace) && value.starts_with("var(") => Ok(Span::new(0, value.len())),
        _ => Err("Baggrunden er mere end en enkelt farve. Ret den i koden.".into()),
    }
}

/// Retter en værdi i en regel. Nummeret kommer fra `rules_in`.
pub fn rule(source: &str, is_css: bool, index: usize, property: &str, value: &str) -> Result<Patch, Refused> {
    let value = value.trim();
    if !css::safe_value(value) {
        return Err("Værdien kan ikke bruges i CSS.".into());
    }
    let rules = rules_in(source, is_css);
    let found = rules.get(index).ok_or("Reglen findes ikke længere i filen.")?;
    let decl = deciding(&found.decls, property).ok_or("Egenskaben står ikke i reglen.")?;
    let inner = target(decl.value.of(source), decl, property)?;
    let patch = Patch::replace(source, Span::new(decl.value.start + inner.start, decl.value.start + inner.end), value);
    let next = rules_in(&patch.apply(source).ok_or("Rettelsen passede ikke til filen.")?, is_css);
    let same = next.len() == rules.len() && next.iter().zip(&rules).all(|(a, b)| a.decls.len() == b.decls.len());
    if same { Ok(patch) } else { Err("Værdien ville ændre mere end den ene egenskab.".into()) }
}

/// "Kun denne": skriver værdien i elementets egen `style`.
pub fn inline(source: &str, tag: usize, property: &str, value: &str, important: bool) -> Result<Patch, Refused> {
    let value = value.trim();
    if !css::safe_value(value) {
        return Err("Værdien kan ikke bruges i CSS.".into());
    }
    let page = html::read(source);
    let found = page.tags.get(tag).ok_or("Elementet findes ikke længere i filen.")?;
    let written = format!("{property}: {value}{}", if important { " !important" } else { "" });
    let escape = |text: &str, quote: char| {
        let text = text.replace('&', "&amp;");
        if quote == '\'' { text.replace('\'', "&#39;") } else { text.replace('"', "&quot;") }
    };
    let patch = match found.attr("style") {
        None => {
            let end = found.attrs.last().map_or(found.after_name(), |a| a.span.end);
            // En værdi uden anførselstegn må ikke vokse sammen med det nye.
            Patch::insert(end, format!(" style=\"{}\"", escape(&written, '"')))
        }
        Some(attr) => {
            let Some(span) = attr.value else {
                return finish(source, &page, Patch::replace(source, attr.span, &format!("style=\"{}\"", escape(&written, '"'))));
            };
            let pieces = html::decode(source, span, true);
            let text: String = pieces.iter().map(|p| p.text.as_str()).collect();
            let decls = css::inline(&text);
            let Some(quote) = attr.quote else {
                // Uden anførselstegn er der ikke plads til mellemrum, så hele værdien sættes i dem.
                let next = match deciding(&decls, property) {
                    Some(d) => {
                        let inner = target(d.value.of(&text), d, property)?;
                        format!("{}{value}{}", &text[..d.value.start + inner.start], &text[d.value.start + inner.end..])
                    }
                    None => format!("{}; {written}", text.trim_end().trim_end_matches(';')),
                };
                return finish(source, &page, Patch::replace(source, span, &format!("\"{}\"", escape(&next, '"'))));
            };
            match deciding(&decls, property) {
                Some(d) => {
                    let inner = target(d.value.of(&text), d, property)?;
                    let place = |at: usize| raw_at(&pieces, at, span.end);
                    let raw = Span::new(place(d.value.start + inner.start), place(d.value.start + inner.end));
                    Patch::replace(source, raw, &escape(value, quote))
                }
                None => {
                    let raw = span.of(source);
                    let end = span.start + raw.trim_end().len();
                    let before = if text.trim().is_empty() { "" } else if text.trim_end().ends_with(';') { " " } else { "; " };
                    Patch::insert(end, format!("{before}{}", escape(&written, quote)))
                }
            }
        }
    };
    finish(source, &page, patch)
}

/// Fra en plads i den læste tekst til pladsen i filen.
fn raw_at(pieces: &[html::Piece], at: usize, end: usize) -> usize {
    let mut seen = 0;
    for piece in pieces {
        if seen >= at {
            return piece.span.start;
        }
        seen += piece.text.len();
    }
    end
}

fn finish(source: &str, page: &Html, patch: Patch) -> Result<Patch, Refused> {
    let next = html::read(&patch.apply(source).ok_or("Rettelsen passede ikke til filen.")?);
    let same = next.tags.len() == page.tags.len() && next.texts.len() == page.texts.len() && next.tags.iter().zip(&page.tags).all(|(a, b)| a.name == b.name);
    if same { Ok(patch) } else { Err("Rettelsen ville ændre mere end det ene element.".into()) }
}
