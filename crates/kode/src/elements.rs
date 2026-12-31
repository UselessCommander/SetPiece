//! Hele elementer: slet, kopiér, indsæt og flyt. Kun elementets egne linjer bliver rørt.
//!
//! Browseren ved, hvilke elementer der ligger inde i et andet. Her findes stedet i filen, hvor elementet slutter,
//! og det skal passe med det, browseren siger. Ellers er koden for rodet til at rette sikkert.

use crate::html::{self, blank, Html};
use crate::patch::{diff, Patch, Refused};
use crate::Span;
use serde::Deserialize;

/// Et element, som browseren ser det.
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Pick {
    pub id: usize,
    /// Det sidste nummer inde i elementet.
    pub last: usize,
    /// Det første nummer efter elementet.
    pub next: Option<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Foer,
    Efter,
    /// Inde i elementet, til sidst.
    I,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Spot {
    pub at: Pick,
    pub side: Side,
}

/// Hvor et element ligger i filen.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Place {
    all: Span,
    /// Mellem starttag og sluttag.
    pub(crate) inner: Span,
    pub(crate) parent: Option<usize>,
    /// Så langt når elementet. Mangler et sluttag som `</b>`, breder det fede sig ud over sin plads i filen.
    reach: usize,
}

const VOID: &[&str] = &["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"];
const OPTIONAL: &[&str] = &["li", "dt", "dd", "p", "option", "optgroup", "td", "th", "tr", "tbody", "thead", "tfoot", "colgroup", "caption", "html", "head", "body"];
/// De her lukker et åbent `<p>`.
const BLOCK: &[&str] = &[
    "address", "article", "aside", "blockquote", "center", "details", "dialog", "dir", "div", "dl", "dt", "dd", "li", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
    "header", "hgroup", "hr", "main", "menu", "nav", "ol", "p", "pre", "search", "section", "summary", "table", "ul",
];
/// Et sluttag når ikke ud gennem de her.
const WALL: &[&str] = &["table", "td", "th", "caption", "template", "html", "object", "marquee", "applet"];

/// Følger browserens regler for tags, der må undværes, fx `</li>` og `</p>`.
pub(crate) fn places(source: &str, page: &Html) -> Vec<Place> {
    let mut found: Vec<Place> = page.tags.iter().map(|t| Place { all: t.span, inner: Span::new(t.span.end, t.span.end), parent: None, reach: t.span.end }).collect();
    let mut open: Vec<usize> = Vec::new();
    let name = |i: usize| page.tags[i].name.as_str();
    let trimmed = |at: usize| source[..at].trim_end_matches([' ', '\t', '\n', '\r', '\x0c']).len();
    // Lukker alt fra den plads og ind, uden at der står et sluttag.
    let shut = |open: &mut Vec<usize>, found: &mut Vec<Place>, from: usize, at: usize| {
        for i in open.drain(from..) {
            let end = trimmed(at).max(found[i].inner.start);
            found[i].inner.end = end;
            found[i].all.end = end;
            found[i].reach = if OPTIONAL.contains(&name(i)) { end } else { usize::MAX };
        }
    };
    let mut closes = page.closes.iter().peekable();
    for i in 0..=page.tags.len() {
        let here = page.tags.get(i).map_or(source.len(), |t| t.span.start);
        while let Some((closing, span)) = closes.next_if(|(_, s)| s.start < here) {
            let is_block = BLOCK.contains(&closing.as_str()) || WALL.contains(&closing.as_str()) || matches!(closing.as_str(), "button" | "body" | "head" | "tr" | "tbody" | "thead" | "tfoot" | "select" | "svg" | "math");
            let mut at = None;
            for (n, &o) in open.iter().enumerate().rev() {
                if name(o) == closing {
                    at = Some(n);
                    break;
                }
                let wall = if matches!(closing.as_str(), "table" | "tr" | "tbody" | "thead" | "tfoot" | "body" | "html") { matches!(name(o), "table" | "template") } else { WALL.contains(&name(o)) };
                if wall || (!is_block && !page.tags[o].foreign && BLOCK.contains(&name(o))) {
                    break;
                }
            }
            if let Some(n) = at {
                shut(&mut open, &mut found, n + 1, span.start);
                let i = open.pop().unwrap();
                found[i].inner.end = span.start;
                found[i].all.end = span.end;
                found[i].reach = span.end;
            } else if let Some(i) = (0..i).rev().find(|&i| found[i].reach == usize::MAX && !open.contains(&i) && name(i) == closing) {
                // `<b>a <i>b</b> c</i>`: her slutter det skrå.
                found[i].reach = span.end;
            }
        }
        let Some(tag) = page.tags.get(i) else { break };
        let new = tag.name.as_str();
        let plain = !tag.foreign;
        let mut close = |targets: &[&str], walls: &[&str]| {
            for n in (0..open.len()).rev() {
                if targets.contains(&name(open[n])) {
                    shut(&mut open, &mut found, n, here);
                    return;
                }
                if walls.contains(&name(open[n])) {
                    return;
                }
            }
        };
        if plain {
            match new {
                "li" => close(&["li"], &["ul", "ol", "menu", "table", "td", "th", "template"]),
                "dt" | "dd" => close(&["dt", "dd"], &["dl", "table", "td", "th", "template"]),
                "option" => close(&["option"], &["select", "datalist"]),
                "optgroup" => {
                    close(&["option"], &["select", "optgroup"]);
                    close(&["optgroup"], &["select"]);
                }
                "td" | "th" => close(&["td", "th"], &["tr", "table", "template"]),
                "tr" => close(&["tr"], &["table", "template"]),
                "tbody" | "thead" | "tfoot" => close(&["tbody", "thead", "tfoot"], &["table", "template"]),
                "body" => close(&["head"], &[]),
                _ => {}
            }
            if BLOCK.contains(&new) {
                close(&["p"], &["button", "table", "td", "th", "caption", "template", "object", "foreignobject"]);
            }
        }
        found[i].parent = open.last().copied();
        let alone = (tag.foreign || matches!(new, "svg" | "math")) && source[..tag.span.end].ends_with("/>");
        if !(alone || plain && VOID.contains(&new)) {
            open.push(i);
        }
    }
    shut(&mut open, &mut found, 0, source.len());
    found
}

const MESSY: &str = "Koden er rodet omkring elementet, så det er uklart, hvor det slutter. Ret det i koden.";

fn checked(page: &Html, places: &[Place], pick: Pick) -> Result<Place, Refused> {
    let place = *places.get(pick.id).ok_or("Elementet findes ikke længere i filen.")?;
    let end = page.tags.partition_point(|t| t.span.start < place.all.end);
    if pick.last < pick.id || pick.last >= end || pick.next.is_some_and(|n| n < end) || places[pick.id..end].iter().any(|p| p.reach > place.all.end) {
        return Err(MESSY.into());
    }
    Ok(place)
}

/// De markerede i filens rækkefølge. Ligger et element inde i et andet, tæller kun det yderste.
fn all_of(page: &Html, places: &[Place], picks: &[Pick]) -> Result<Vec<Place>, Refused> {
    let mut list = Vec::new();
    for &pick in picks {
        if matches!(page.tags.get(pick.id).map(|t| t.name.as_str()), Some("html" | "head" | "body")) {
            return Err("Hele siden kan ikke flyttes eller slettes her. Markér skærmen i stedet.".into());
        }
        list.push(checked(page, places, pick)?);
    }
    list.sort_by_key(|p| (p.all.start, usize::MAX - p.all.end));
    let mut end = 0;
    list.retain(|p| {
        let outer = p.all.start >= end;
        end = end.max(p.all.end);
        outer
    });
    if list.is_empty() { Err("Der er ikke markeret noget.".into()) } else { Ok(list) }
}

/// Mellemrummet lige før et sted.
fn gap(source: &str, at: usize) -> &str {
    &source[source[..at].trim_end_matches([' ', '\t', '\n', '\r']).len()..at]
}

/// Indrykningen på den linje, stedet ligger på.
fn indent(source: &str, at: usize) -> &str {
    let line = &source[source[..at].rfind('\n').map_or(0, |i| i + 1)..];
    &line[..line.len() - line.trim_start_matches([' ', '\t']).len()]
}

/// I de her betyder mellemrum noget.
fn exact(code: &str) -> bool {
    let low = code.to_ascii_lowercase();
    low.contains("<pre") || low.contains("<textarea") || low.contains('`')
}

/// Koden, som om elementet stod helt ude til venstre.
fn lifted(source: &str, place: Place) -> String {
    let code = place.all.of(source).replace("\r\n", "\n");
    let base = indent(source, place.all.start);
    if exact(&code) || base.is_empty() { code } else { code.replace(&format!("\n{base}"), "\n") }
}

pub fn code(source: &str, picks: &[Pick]) -> Result<Vec<String>, Refused> {
    let page = html::read(source);
    Ok(all_of(&page, &places(source, &page), picks)?.into_iter().map(|p| lifted(source, p)).collect())
}

/// Det, der forsvinder med elementet. Står det på sine egne linjer, går linjerne med.
fn cut(source: &str, place: Place) -> Span {
    let before = gap(source, place.all.start);
    let rest = &source[place.all.end..];
    let line = rest.trim_start_matches([' ', '\t']);
    if let Some(at) = before.rfind('\n') {
        if line.is_empty() || line.starts_with(['\n', '\r']) {
            let at = place.all.start - before.len() + at;
            let start = if source[..at].ends_with('\r') { at - 1 } else { at };
            return Span::new(start, source.len() - line.len());
        }
    } else if !before.is_empty() && rest.starts_with([' ', '\n', '\r', '\t', '<']) {
        return Span::new(place.all.start - before.len(), place.all.end);
    }
    place.all
}

struct Edit {
    span: Span,
    new: String,
    /// Hvor i `new` hvert element begynder.
    starts: Vec<usize>,
}

/// Skriver rettelserne ind og kontrollerer, at browseren vil læse resten som før.
fn finish(source: &str, page: &Html, mut edits: Vec<Edit>, parent: Option<usize>, codes: &[String]) -> Result<(Patch, Vec<usize>), Refused> {
    edits.sort_by_key(|e| (e.span.start, e.span.end));
    let mut now = String::with_capacity(source.len());
    let mut at = 0;
    let mut starts = Vec::new();
    let mut kept: Vec<usize> = Vec::new();
    let mut keep = |from: usize, to: usize| kept.extend((0..page.tags.len()).filter(|&i| page.tags[i].span.start >= from && page.tags[i].span.start < to));
    for e in &edits {
        if e.span.start < at {
            return Err("Elementet kan ikke flyttes ind i sig selv.".into());
        }
        keep(at, e.span.start);
        now.push_str(&source[at..e.span.start]);
        starts.extend(e.starts.iter().map(|s| now.len() + s));
        now.push_str(&e.new);
        at = e.span.end;
    }
    keep(at, source.len());
    now.push_str(&source[at..]);

    let next = html::read(&now);
    let there = places(&now, &next);
    let was = places(source, page);
    let ids: Vec<usize> = starts.iter().filter_map(|s| next.tags.iter().position(|t| t.span.start == *s)).collect();
    let refused = || Err("Elementet kan ikke stå der. Browseren ville flytte rundt på resten af siden.".to_string());
    if ids.len() != starts.len() {
        return refused();
    }
    // Hvert gammelt element skal stå i den samme forælder som før.
    let inserted: Vec<Span> = ids.iter().map(|&i| there[i].all).collect();
    let old: Vec<usize> = (0..next.tags.len()).filter(|&i| !inserted.iter().any(|s| next.tags[i].span.start >= s.start && next.tags[i].span.start < s.end)).collect();
    let same = old.len() == kept.len()
        && old.iter().zip(&kept).all(|(&a, &b)| {
            next.tags[a].span.of(&now) == page.tags[b].span.of(source) && there[a].parent.map(|p| old.binary_search(&p).ok()) == was[b].parent.map(|p| kept.binary_search(&p).ok())
        });
    let home = parent.map(|p| kept.binary_search(&p).ok().map(|n| old.get(n).copied()));
    let fits = ids.iter().zip(codes).all(|(&i, code)| there[i].all.end - there[i].all.start == code.len() && !there[i..next.tags.partition_point(|t| t.span.start < there[i].all.end)].iter().any(|p| p.reach > there[i].all.end) && Some(there[i].parent) == home.unwrap_or(Some(None)));
    if !same || !fits {
        return refused();
    }
    Ok((diff(source, &now), ids))
}

pub fn remove(source: &str, picks: &[Pick]) -> Result<Patch, Refused> {
    let page = html::read(source);
    let list = all_of(&page, &places(source, &page), picks)?;
    let edits = list.into_iter().map(|p| Edit { span: cut(source, p), new: String::new(), starts: vec![] }).collect();
    Ok(finish(source, &page, edits, None, &[])?.0)
}

/// Gør koden klar til stedet: samme indrykning og linjeskift som naboerne.
fn arrange(source: &str, page: &Html, places: &[Place], spot: &Spot, codes: &[String]) -> Result<(Edit, Option<usize>, Vec<String>), Refused> {
    let place = checked(page, places, spot.at)?;
    let tag = &page.tags[spot.at.id];
    let newline = if source.contains("\r\n") { "\r\n" } else { "\n" };
    let fitted = |indent: &str| -> Vec<String> {
        codes.iter().map(|c| c.replace("\r\n", "\n")).map(|c| if exact(&c) { c } else { c.replace('\n', &format!("\n{indent}")) }).map(|c| c.replace('\n', newline)).collect()
    };
    if spot.side == Side::I {
        if VOID.contains(&tag.name.as_str()) || place.all.end == place.inner.end && tag.name != "body" {
            return Err("Der kan ikke stå noget inde i elementet.".into());
        }
        let own = indent(source, place.all.start);
        let deeper = format!("{own}{}", if source.contains("\n\t") { "\t" } else { "  " });
        let content = place.inner.of(source);
        let lines = gap(source, place.all.start).contains('\n') && (blank(content) || content.contains('\n'));
        let codes = fitted(if lines { &deeper } else { own });
        let sep = if lines { format!("{newline}{deeper}") } else { String::new() };
        let (span, end) = if blank(content) {
            (place.inner, if lines { format!("{newline}{own}") } else { String::new() })
        } else {
            let at = place.inner.start + content.trim_end().len();
            (Span::new(at, at), String::new())
        };
        return Ok((joined(span, &codes, &sep, "", &end), Some(spot.at.id), codes));
    }
    if matches!(tag.name.as_str(), "html" | "head" | "body") {
        return Err("Elementet skal stå inde på siden.".into());
    }
    let mut start = place.all.start;
    // En kommentar lige over et element hører til det.
    let above = source[..start].trim_end();
    if spot.side == Side::Foer && above.ends_with("-->") && gap(source, start).matches('\n').count() == 1 {
        start = above.rfind("<!--").unwrap_or(start);
    }
    let sep = gap(source, start).to_string();
    let codes = fitted(indent(source, start));
    let edit = if spot.side == Side::Foer {
        joined(Span::new(start, start), &codes, "", &sep, "")
    } else {
        joined(Span::new(place.all.end, place.all.end), &codes, &sep, "", "")
    };
    Ok((edit, place.parent, codes))
}

fn joined(span: Span, codes: &[String], before: &str, after: &str, end: &str) -> Edit {
    let mut new = String::new();
    let mut starts = Vec::new();
    for code in codes {
        new.push_str(before);
        starts.push(new.len());
        new.push_str(code);
        new.push_str(after);
    }
    new.push_str(end);
    Edit { span, new, starts }
}

/// Sætter kode ind og svarer, hvilke numre de nye elementer får.
pub fn insert(source: &str, spot: &Spot, codes: &[String]) -> Result<(Patch, Vec<usize>), Refused> {
    let page = html::read(source);
    let (edit, parent, codes) = arrange(source, &page, &places(source, &page), spot, codes)?;
    finish(source, &page, vec![edit], parent, &codes)
}

pub fn relocate(source: &str, picks: &[Pick], spot: &Spot) -> Result<(Patch, Vec<usize>), Refused> {
    let page = html::read(source);
    let places = places(source, &page);
    let list = all_of(&page, &places, picks)?;
    if list.iter().any(|p| (p.all.start..p.all.end).contains(&page.tags.get(spot.at.id).map_or(0, |t| t.span.start))) {
        return Err("Elementet kan ikke flyttes ind i sig selv.".into());
    }
    let codes: Vec<String> = list.iter().map(|&p| lifted(source, p)).collect();
    let (edit, parent, codes) = arrange(source, &page, &places, spot, &codes)?;
    let mut edits: Vec<Edit> = list.into_iter().map(|p| Edit { span: cut(source, p), new: String::new(), starts: vec![] }).collect();
    // Bliver stedet ryddet samtidig, går de to rettelser i ét.
    if let Some(same) = edits.iter_mut().find(|e| e.span.start < edit.span.start && edit.span.start < e.span.end) {
        let first = Span::new(same.span.start, edit.span.start);
        same.span.start = edit.span.start;
        edits.push(Edit { span: first, new: String::new(), starts: vec![] });
    }
    edits.push(edit);
    finish(source, &page, edits, parent, &codes)
}
