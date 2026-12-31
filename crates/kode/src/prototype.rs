//! Forbindelser mellem skærme. De står i HTML som attributter, der er til at læse: `data-gaa-til="kontakt" data-overgang="glid"`.
//! Almindelige links mellem skærmene er også forbindelser, og på et `<a>` skrives målet i `href`, så det også virker i en browser.

use crate::elements::places;
use crate::html::{self, blank, Html, Tag};
use crate::patch::{diff, finish, raw_at, Patch, Refused};
use crate::Span;
use serde::{Deserialize, Serialize};

pub const TRIGGERS: &[&str] = &["klik", "hover", "tryk", "tast", "pause", "scroll"];
/// Handlingen og attributten hedder det samme.
pub const ACTIONS: &[&str] = &["gaa-til", "tilbage", "aabn-overlay", "luk-overlay", "scroll-til", "aabn-link", "koer-js"];
const DETAILS: &[&str] = &["udloeser", "tast", "pause", "overgang", "retning", "varighed", "easing", "plads"];

/// Én forbindelse. Tomme felter er standard og bliver ikke skrevet.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Connection {
    pub udloeser: String,
    pub handling: String,
    pub maal: String,
    pub tast: String,
    pub pause: String,
    pub overgang: String,
    pub retning: String,
    pub varighed: String,
    pub easing: String,
    pub plads: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum From {
    Data,
    Href,
    Onclick,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Link {
    pub id: usize,
    pub tag: String,
    pub tekst: String,
    pub fra: From,
    /// Skærmen, målet peger på. `None`, når den ikke findes, eller handlingen ikke har en skærm som mål.
    pub fil: Option<String>,
    #[serde(flatten)]
    pub forbindelse: Connection,
}

/// En knap eller et link, der ikke fører nogen steder hen.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Loose {
    pub id: usize,
    pub tag: String,
    pub tekst: String,
    /// Tom, når målet mangler. Ellers det, der peges på, og som ikke findes.
    pub peger: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Anchor {
    pub id: usize,
    pub navn: String,
    pub tag: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Links {
    pub links: Vec<Link>,
    pub loese: Vec<Loose>,
    /// Elementer med et id. Dem kan man rulle til.
    pub ankre: Vec<Anchor>,
    pub body: Option<usize>,
}

pub fn short(file: &str) -> &str {
    file.strip_prefix("skaerme/").unwrap_or(file).trim_end_matches(".html")
}

fn value(source: &str, tag: &Tag, name: &str) -> Option<String> {
    let attr = tag.attr(name)?;
    Some(attr.value.map_or(String::new(), |v| html::decode(source, v, true).into_iter().map(|p| p.text).collect()))
}

fn unescape(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let code = (bytes[i] == b'%').then(|| text.get(i + 1..i + 3)).flatten().and_then(|h| u8::from_str_radix(h, 16).ok());
        out.push(code.unwrap_or(bytes[i]));
        i += if code.is_some() { 3 } else { 1 };
    }
    String::from_utf8(out).unwrap_or_else(|_| text.into())
}

/// Den skærm, et navn eller en adresse peger på.
pub fn screen<'a>(target: &str, screens: &'a [String]) -> Option<&'a String> {
    let path = unescape(target.trim().split(['?', '#']).next().unwrap_or(""));
    let path = path.trim_start_matches("./").trim_start_matches("../skaerme/").trim_start_matches("skaerme/");
    let name = path.strip_suffix(".html").or(path.strip_suffix(".htm")).unwrap_or(path);
    if name.is_empty() {
        return None;
    }
    screens.iter().find(|s| short(s) == name).or_else(|| screens.iter().find(|s| short(s).eq_ignore_ascii_case(name)))
}

fn outside(address: &str) -> bool {
    let low = address.trim().to_ascii_lowercase();
    ["https://", "http://", "mailto:", "tel:"].iter().any(|p| low.starts_with(p))
}

/// `onclick="location.href='kontakt.html'"`: hvor adressen står, og om der ikke står andet.
fn jump(js: &str) -> Option<(Span, bool)> {
    let at = js.find("location")?;
    let mut rest = js[at + 8..].trim_start();
    for word in [".href", ".assign", ".replace"] {
        rest = rest.strip_prefix(word).unwrap_or(rest).trim_start();
    }
    let rest = rest.strip_prefix('=').or(rest.strip_prefix('('))?.trim_start();
    let quote = rest.chars().next().filter(|c| matches!(c, '"' | '\'' | '`'))?;
    let start = js.len() - rest.len() + 1;
    let end = start + js[start..].find(quote)?;
    let before = js[..at].trim();
    let after: String = js[end + 1..].chars().filter(|c| !c.is_whitespace() && !matches!(c, ';' | ')')).collect();
    Some((Span::new(start, end), matches!(before, "" | "window." | "document." | "self." | "top." | "parent.") && matches!(after.as_str(), "" | "returnfalse")))
}

fn label(source: &str, page: &Html, inner: Span, tag: &Tag) -> String {
    let words: Vec<String> = page.texts.iter().filter(|t| t.kind != html::Kind::Raw && t.span.start >= inner.start && t.span.end <= inner.end).take(4).map(|t| html::shown(source, t)).collect();
    let text = words.join(" ").split_whitespace().collect::<Vec<_>>().join(" ");
    let text = if text.is_empty() { ["aria-label", "title", "alt", "value", "id", "class"].iter().find_map(|a| value(source, tag, a).filter(|v| !blank(v))).unwrap_or_default() } else { text };
    text.chars().take(60).collect()
}

fn link_of(source: &str, tag: &Tag, screens: &[String]) -> Option<(From, Option<String>, Connection)> {
    let data = |name: &str| value(source, tag, &format!("data-{name}")).map(|v| v.trim().to_string());
    let mut link = Connection::default();
    for (name, field) in [
        ("udloeser", &mut link.udloeser),
        ("tast", &mut link.tast),
        ("pause", &mut link.pause),
        ("overgang", &mut link.overgang),
        ("retning", &mut link.retning),
        ("varighed", &mut link.varighed),
        ("easing", &mut link.easing),
        ("plads", &mut link.plads),
    ] {
        *field = data(name).unwrap_or_default();
    }
    if !TRIGGERS.contains(&link.udloeser.as_str()) {
        link.udloeser = "klik".into();
    }
    if let Some((action, target)) = ACTIONS.iter().find_map(|a| data(a).map(|t| (a, t))) {
        link.handling = action.to_string();
        let fil = matches!(*action, "gaa-til" | "aabn-overlay").then(|| screen(&target, screens).cloned()).flatten();
        link.maal = fil.as_deref().map_or(target, |f| short(f).to_string());
        return Some((From::Data, fil, link));
    }
    // Et almindeligt link eller en knap med en adresse bliver altid fulgt ved klik.
    link.udloeser = "klik".into();
    let mut to = |action: &str, target: String| {
        link.handling = action.into();
        link.maal = target;
    };
    if tag.name == "a" {
        let href = value(source, tag, "href").unwrap_or_default();
        let href = href.trim();
        if outside(href) {
            to("aabn-link", href.into());
            return Some((From::Href, None, link));
        }
        if href.len() > 1 && href.starts_with('#') {
            to("scroll-til", unescape(href));
            return Some((From::Href, None, link));
        }
        if let Some(file) = screen(href, screens).filter(|_| href.contains(".htm")) {
            to("gaa-til", short(file).into());
            return Some((From::Href, Some(file.clone()), link));
        }
    }
    let js = value(source, tag, "onclick")?;
    let (at, _) = jump(&js)?;
    let file = screen(at.of(&js), screens)?;
    to("gaa-til", short(file).into());
    Some((From::Onclick, Some(file.clone()), link))
}

/// Alle forbindelser på en skærm, og det, der ligner en, men ikke fører nogen steder hen.
pub fn read(source: &str, screens: &[String]) -> Links {
    let page = html::read(source);
    let places = places(source, &page);
    let mut out = Links { body: page.tags.iter().position(|t| t.name == "body"), ..Links::default() };
    for (id, tag) in page.tags.iter().enumerate() {
        let mut above = places[id].parent;
        while above.is_some_and(|p| page.tags[p].name != "template") {
            above = places[above.unwrap()].parent;
        }
        if above.is_some() {
            continue;
        }
        if let Some(navn) = value(source, tag, "id").filter(|v| !v.is_empty() && !v.contains(char::is_whitespace)) {
            out.ankre.push(Anchor { id, navn, tag: tag.name.clone() });
        }
        let tekst = || label(source, &page, places[id].inner, tag);
        if let Some((fra, fil, forbindelse)) = link_of(source, tag, screens) {
            out.links.push(Link { id, tag: tag.name.clone(), tekst: if tag.name == "body" { String::new() } else { tekst() }, fra, fil, forbindelse });
            continue;
        }
        let kind = value(source, tag, "type").unwrap_or_default().to_ascii_lowercase();
        let button = tag.name == "button" || tag.name == "input" && matches!(kind.as_str(), "submit" | "button" | "image") || value(source, tag, "role").is_some_and(|r| r == "button");
        if !(button || tag.name == "a" && !tag.foreign) || tag.attr("onclick").is_some() || tag.attr("disabled").is_some() {
            continue;
        }
        let href = value(source, tag, "href").unwrap_or_default();
        let href = href.trim();
        let nowhere = matches!(href, "" | "#") || href.to_ascii_lowercase().starts_with("javascript:");
        out.loese.push(Loose { id, tag: tag.name.clone(), tekst: tekst(), peger: if nowhere { String::new() } else { href.into() } });
    }
    out
}

/// Sætter, retter eller fjerner én attribut. `Some("")` er en attribut uden værdi.
fn attribute(source: &str, id: usize, name: &str, wanted: Option<&str>) -> Result<String, Refused> {
    let page = html::read(source);
    let tag = page.tags.get(id).ok_or("Elementet findes ikke længere i filen.")?;
    let escaped = |quote: char| {
        let text = wanted.unwrap_or("").replace('&', "&amp;");
        if quote == '\'' { text.replace('\'', "&#39;") } else { text.replace('"', "&quot;") }
    };
    let whole = || if wanted == Some("") && name != "href" { name.to_string() } else { format!("{name}=\"{}\"", escaped('"')) };
    let patch = match (tag.attr(name), wanted) {
        (None, None) => return Ok(source.into()),
        (Some(attr), None) => {
            let start = source[..attr.span.start].trim_end().len();
            Patch { at: start, old: source[start..attr.span.end].into(), new: String::new() }
        }
        (None, Some(_)) => Patch::insert(tag.attrs.last().map_or(tag.after_name(), |a| a.span.end), format!(" {}", whole())),
        (Some(attr), Some(_)) => match (attr.value, attr.quote) {
            (Some(span), Some(quote)) => Patch { at: span.start, old: span.of(source).into(), new: escaped(quote) },
            _ => Patch { at: attr.span.start, old: attr.span.of(source).into(), new: whole() },
        },
    };
    finish(source, &page, patch.clone())?;
    patch.apply(source).ok_or_else(|| "Rettelsen passede ikke til filen.".into())
}

/// Skifter adressen i `onclick="location.href='…'"` ud.
fn jump_to(source: &str, id: usize, address: &str) -> Result<String, Refused> {
    let page = html::read(source);
    let span = page.tags.get(id).and_then(|t| t.attr("onclick")).and_then(|a| a.value).ok_or("Elementet findes ikke længere i filen.")?;
    let pieces = html::decode(source, span, true);
    let js: String = pieces.iter().map(|p| p.text.as_str()).collect();
    let (at, _) = jump(&js).ok_or("Adressen findes ikke længere i koden.")?;
    let raw = Span::new(raw_at(&pieces, at.start, span.end), raw_at(&pieces, at.end, span.end));
    Ok(format!("{}{address}{}", &source[..raw.start], &source[raw.end..]))
}

fn checked(link: &Connection) -> Result<(), Refused> {
    let number = |v: &str| v.is_empty() || v.parse::<u32>().is_ok_and(|n| n <= 60_000);
    if !TRIGGERS.contains(&link.udloeser.as_str()) || !ACTIONS.contains(&link.handling.as_str()) || !number(&link.pause) || !number(&link.varighed) {
        return Err("Forbindelsen kendes ikke.".into());
    }
    if link.maal.trim().is_empty() && !matches!(link.handling.as_str(), "tilbage" | "luk-overlay") {
        return Err("Forbindelsen mangler et mål.".into());
    }
    if link.handling == "aabn-link" && !outside(&link.maal) {
        return Err("Adressen skal begynde med https://, http://, mailto: eller tel:.".into());
    }
    Ok(())
}

/// Skriver en forbindelse på et element. `None` fjerner den.
pub fn set(source: &str, id: usize, link: Option<&Connection>) -> Result<Patch, Refused> {
    let page = html::read(source);
    let tag = page.tags.get(id).ok_or("Elementet findes ikke længere i filen.")?;
    if let Some(link) = link {
        checked(link)?;
    }
    let anchor = tag.name == "a";
    let href = value(source, tag, "href").unwrap_or_default();
    let found = value(source, tag, "onclick").and_then(|js| jump(&js).map(|(_, whole)| whole));
    let is = |l: &Connection, action: &str| l.handling == action && l.udloeser == "klik";
    let mut now = source.to_string();

    // Først det gamle væk.
    let address = link.filter(|_| anchor).and_then(|l| {
        if is(l, "gaa-til") {
            Some(format!("{}.html", l.maal))
        } else if is(l, "scroll-til") || is(l, "aabn-link") {
            Some(l.maal.clone())
        } else {
            None
        }
    });
    let stays = !anchor && found.is_some() && link.is_some_and(|l| is(l, "gaa-til"));
    if let (Some(whole), false) = (found, stays) {
        if !whole {
            return Err("Elementets onclick gør også andet end at skifte side. Ret det i koden.".into());
        }
        now = attribute(&now, id, "onclick", None)?;
    }
    let action = link.filter(|_| address.is_none() && !stays).map(|l| l.handling.as_str());
    for name in ACTIONS {
        if action != Some(name) {
            now = attribute(&now, id, &format!("data-{name}"), None)?;
        }
    }
    if let Some(address) = &address {
        now = attribute(&now, id, "href", Some(address))?;
    } else if anchor && !matches!(href.trim(), "" | "#") {
        now = attribute(&now, id, "href", Some("#"))?;
    }
    if let (Some(link), true) = (link, stays) {
        now = jump_to(&now, id, &format!("{}.html", link.maal))?;
    }
    if let (Some(action), Some(link)) = (action, link) {
        now = attribute(&now, id, &format!("data-{action}"), Some(link.maal.trim()))?;
    }
    let details = link.map(|l| [&l.udloeser, &l.tast, &l.pause, &l.overgang, &l.retning, &l.varighed, &l.easing, &l.plads]);
    for (i, name) in DETAILS.iter().enumerate() {
        let wanted = details.map(|d| d[i].trim()).filter(|v| !v.is_empty() && *v != "klik" && *v != "ingen");
        now = attribute(&now, id, &format!("data-{name}"), wanted)?;
    }
    Ok(diff(source, &now))
}

/// Når en skærm får nyt navn, skal alt, der peger på den, følge med.
pub fn renamed(source: &str, old: &str, new: &str, screens: &[String]) -> Result<Option<Patch>, Refused> {
    let mut now = source.to_string();
    for link in read(source, screens).links.iter().filter(|l| l.fil.as_deref() == Some(old)) {
        now = match link.fra {
            From::Data => attribute(&now, link.id, &format!("data-{}", link.forbindelse.handling), Some(short(new)))?,
            From::Onclick => jump_to(&now, link.id, &format!("{}.html", short(new)))?,
            From::Href => {
                let page = html::read(&now);
                let href = value(&now, &page.tags[link.id], "href").unwrap_or_default();
                let rest = href.find(['?', '#']).map_or("", |i| &href[i..]);
                attribute(&now, link.id, "href", Some(&format!("{}.html{rest}", short(new))))?
            }
        };
    }
    Ok((now != source).then(|| diff(source, &now)))
}
