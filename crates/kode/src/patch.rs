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

/// Et linjeskift, der er skrevet på skærmen. Det bliver til `<br>`.
pub const BREAK: char = '\u{2028}';

/// Én tekst fra skærmen: hvor den står, hvad der stod, og hvad der skal stå.
#[derive(Clone, Debug, serde::Deserialize)]
pub struct Wanted {
    pub after: Option<usize>,
    pub ordinal: usize,
    pub shown: String,
    pub wanted: String,
}

/// Alle tekster i et element på én gang. `cut` er de `<br>`, der er slettet.
pub fn texts(source: &str, list: &[Wanted], cut: &[usize]) -> Result<Patch, Refused> {
    enum Step<'a> {
        Text(&'a Wanted),
        Cut(usize),
    }
    let mut steps: Vec<_> = list.iter().map(|w| ((w.after.map_or(0, |a| a + 1), w.ordinal + 1), Step::Text(w))).collect();
    steps.extend(cut.iter().map(|&id| ((id + 1, 0), Step::Cut(id))));
    // Bagfra, så numrene foran bliver ved med at passe.
    steps.sort_by(|a, b| b.0.cmp(&a.0));
    let mut now = source.to_string();
    for (_, step) in &steps {
        let patch = match step {
            Step::Cut(id) => {
                let page = html::read(&now);
                let tag = page.tags.get(*id).filter(|t| t.name == "br").ok_or("Linjeskiftet findes ikke længere i filen.")?;
                Patch::replace(&now, tag.span, "")
            }
            Step::Text(w) if html::blank(&w.wanted.replace(BREAK, "")) => {
                let page = html::read(&now);
                let found = find_text(&now, &page, w.after, w.ordinal, &w.shown)?;
                Patch::replace(&now, found.span, &w.wanted.replace(BREAK, "<br>"))
            }
            Step::Text(w) => {
                let mut patch = text(&now, w.after, w.ordinal, &w.shown, &w.wanted)?;
                patch.new = patch.new.replace(BREAK, "<br>");
                patch
            }
        };
        now = patch.apply(&now).ok_or("Rettelsen passede ikke til filen.")?;
    }
    Ok(diff(source, &now))
}

/// Én værdi: i en regel i filen eller i elementets egen `style`.
#[derive(Clone, Debug, serde::Deserialize)]
pub struct Style {
    pub rule: Option<usize>,
    pub id: usize,
    pub property: String,
    pub value: String,
    pub important: bool,
}

/// Flere værdier på én gang, fx på alle markerede elementer.
pub fn styles(source: &str, list: &[Style]) -> Result<Patch, Refused> {
    let mut now = source.to_string();
    for s in list {
        let patch = match s.rule {
            Some(index) => rule(&now, false, index, &s.property, &s.value)?,
            None => inline(&now, s.id, &s.property, &s.value, s.important)?,
        };
        now = patch.apply(&now).ok_or("Rettelsen passede ikke til filen.")?;
    }
    Ok(diff(source, &now))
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

const SIDES: [&str; 4] = ["top", "right", "bottom", "left"];

/// Den samlede egenskab, som også sætter den enkelte.
pub fn shorthand(property: &str) -> Option<&'static str> {
    match property {
        "background-color" => Some("background"),
        "font-size" | "font-weight" | "line-height" => Some("font"),
        _ => ["padding", "margin"].into_iter().find(|p| side(property, p).is_some()),
    }
}

fn side(property: &str, shorthand: &str) -> Option<usize> {
    let name = property.strip_prefix(shorthand)?.strip_prefix('-')?;
    SIDES.iter().position(|s| *s == name)
}

/// Den egenskab i reglen, der bestemmer værdien. Den sidste vinder, medmindre en tidligere er `!important`.
pub fn deciding<'a>(decls: &'a [css::Decl], property: &str) -> Option<&'a css::Decl> {
    let fits = |d: &&css::Decl| d.name == property || Some(d.name.as_str()) == shorthand(property);
    decls.iter().rev().filter(fits).find(|d| d.important).or_else(|| decls.iter().rev().find(fits))
}

/// Hvor i værdien der skal skrives. I `background: #fff url(a.png)` er det kun farven.
/// `None` betyder, at egenskaben skal skrives for sig selv lige efter, fx `padding: 8px; padding-left: 4px`.
fn target(value: &str, decl: &css::Decl, property: &str) -> Result<Option<Span>, Refused> {
    if decl.name == property {
        return Ok(Some(Span::new(0, value.len())));
    }
    if let Some(side) = side(property, &decl.name) {
        let words = css::words(value);
        return Ok(if words.len() == 4 { Some(words[side]) } else { None });
    }
    if property != "background-color" {
        return Ok(None);
    }
    match css::colors(value).as_slice() {
        [one] => Ok(Some(*one)),
        _ if !value.contains(char::is_whitespace) && value.starts_with("var(") => Ok(Some(Span::new(0, value.len()))),
        _ => Err("Baggrunden er mere end en enkelt farve. Ret den i koden.".into()),
    }
}

/// En ny egenskab efter en anden, sat op på samme måde.
fn following(source: &str, decl: &css::Decl, written: &str) -> Patch {
    let line = source[..decl.span.start].rfind('\n').map_or(0, |i| i + 1);
    let indent = &source[line..decl.span.start];
    let end = if source[..line].ends_with("\r\n") { "\r\n" } else { "\n" };
    let gap = if line > 0 && indent.chars().all(char::is_whitespace) { format!(";{end}{indent}") } else { "; ".into() };
    Patch::insert(decl.span.end, format!("{gap}{written}"))
}

/// Retter eller tilføjer en værdi i en regel. Nummeret kommer fra `rules_in`.
pub fn rule(source: &str, is_css: bool, index: usize, property: &str, value: &str) -> Result<Patch, Refused> {
    let value = value.trim();
    if !css::safe_value(value) {
        return Err("Værdien kan ikke bruges i CSS.".into());
    }
    let rules = rules_in(source, is_css);
    let found = rules.get(index).ok_or("Reglen findes ikke længere i filen.")?;
    let decided = deciding(&found.decls, property);
    let inner = match decided {
        Some(decl) => target(decl.value.of(source), decl, property)?.map(|s| Span::new(decl.value.start + s.start, decl.value.start + s.end)),
        None => None,
    };
    let patch = match (inner, decided.or(found.decls.last())) {
        (Some(span), _) => Patch::replace(source, span, value),
        (None, Some(decl)) => {
            let important = if decided.is_some_and(|d| d.important) { " !important" } else { "" };
            following(source, decl, &format!("{property}: {value}{important}"))
        }
        (None, None) => Patch::insert(found.body, format!(" {property}: {value}; ")),
    };
    let next = rules_in(&patch.apply(source).ok_or("Rettelsen passede ikke til filen.")?, is_css);
    let same = next.len() == rules.len()
        && next.iter().zip(&rules).enumerate().all(|(i, (a, b))| a.decls.len() == b.decls.len() + usize::from(i == index && inner.is_none()));
    if same { Ok(patch) } else { Err("Værdien ville ændre mere end den ene egenskab.".into()) }
}

/// Den mindste ændring, der gør den ene tekst til den anden.
pub fn diff(before: &str, after: &str) -> Patch {
    let mut head = before.bytes().zip(after.bytes()).take_while(|(a, b)| a == b).count();
    while !before.is_char_boundary(head) || !after.is_char_boundary(head) {
        head -= 1;
    }
    let most = before.len().min(after.len()) - head;
    let mut tail = before.bytes().rev().zip(after.bytes().rev()).take(most).take_while(|(a, b)| a == b).count();
    while !before.is_char_boundary(before.len() - tail) || !after.is_char_boundary(after.len() - tail) {
        tail -= 1;
    }
    Patch { at: head, old: before[head..before.len() - tail].into(), new: after[head..after.len() - tail].into() }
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
                let next = match place(&decls, &text, property)? {
                    Some(inner) => format!("{}{value}{}", &text[..inner.start], &text[inner.end..]),
                    None => format!("{}; {written}", text.trim_end().trim_end_matches(';')),
                };
                return finish(source, &page, Patch::replace(source, span, &format!("\"{}\"", escape(&next, '"'))));
            };
            match place(&decls, &text, property)? {
                Some(inner) => {
                    let raw = Span::new(raw_at(&pieces, inner.start, span.end), raw_at(&pieces, inner.end, span.end));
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

/// Hvor i `style` værdien allerede står.
fn place(decls: &[css::Decl], text: &str, property: &str) -> Result<Option<Span>, Refused> {
    let Some(d) = deciding(decls, property) else { return Ok(None) };
    Ok(target(d.value.of(text), d, property)?.map(|s| Span::new(d.value.start + s.start, d.value.start + s.end)))
}

/// Fra en plads i den læste tekst til pladsen i filen.
pub(crate) fn raw_at(pieces: &[html::Piece], at: usize, end: usize) -> usize {
    let mut seen = 0;
    for piece in pieces {
        if seen >= at {
            return piece.span.start;
        }
        seen += piece.text.len();
    }
    end
}

pub(crate) fn finish(source: &str, page: &Html, patch: Patch) -> Result<Patch, Refused> {
    let next = html::read(&patch.apply(source).ok_or("Rettelsen passede ikke til filen.")?);
    let same = next.tags.len() == page.tags.len() && next.texts.len() == page.texts.len() && next.tags.iter().zip(&page.tags).all(|(a, b)| a.name == b.name);
    if same { Ok(patch) } else { Err("Rettelsen ville ændre mere end det ene element.".into()) }
}
