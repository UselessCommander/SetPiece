//! Finder hvert starttag, hver attribut og hver tekst i filen.
//!
//! Her bygges ikke et træ. Det gør browseren, og den er den eneste, der ved, hvordan rodet HTML bliver forstået.

use crate::Span;
use html5gum::{emitters::default::DefaultEmitter, State, Token, Tokenizer};

#[derive(Clone, Debug, PartialEq)]
pub struct Attr {
    pub name: String,
    pub span: Span,
    /// Uden anførselstegn. `None`, når attributten står uden værdi.
    pub value: Option<Span>,
    pub quote: Option<char>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tag {
    pub name: String,
    pub span: Span,
    pub attrs: Vec<Attr>,
    /// Inde i `<svg>` eller `<math>`, hvor andre regler gælder.
    pub foreign: bool,
}

impl Tag {
    /// Lige efter navnet. Her kan en attribut sættes ind.
    pub fn after_name(&self) -> usize {
        self.span.start + 1 + self.name.len()
    }
    pub fn attr(&self, name: &str) -> Option<&Attr> {
        // Browseren bruger den første, hvis der står to.
        self.attrs.iter().find(|a| a.name == name)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Normal,
    /// `<title>` og `<textarea>`: entiteter, men ingen tags.
    Plain,
    /// `<style>`, `<script>` og andre, hvor teksten står, som den er.
    Raw,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Text {
    pub span: Span,
    /// Nummeret på det sidste starttag før teksten.
    pub after: Option<usize>,
    /// Hvilken synlig tekst efter det tag det er. Mellemrum mellem tags tæller ikke med.
    pub ordinal: usize,
    pub kind: Kind,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Html {
    pub tags: Vec<Tag>,
    pub texts: Vec<Text>,
    /// Sluttags: navn og sted.
    pub closes: Vec<(String, Span)>,
    /// Slutningen af `<!doctype>`.
    pub doctype_end: Option<usize>,
}

pub fn blank(text: &str) -> bool {
    text.bytes().all(|b| matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0c))
}

pub fn read(source: &str) -> Html {
    let mut out = Html::default();
    let mut emitter = DefaultEmitter::<usize>::new_with_span();
    emitter.naively_switch_states(false);
    let mut tokens = Tokenizer::new_with_emitter(source, emitter);
    let mut foreign: Vec<String> = Vec::new();
    let (mut from, mut kind, mut ordinal) = (0, Kind::Normal, 0);

    let text = |out: &mut Html, span: Span, kind: Kind, ordinal: &mut usize| {
        // BOM er ikke tekst.
        let start = if span.start == 0 && source.starts_with('\u{feff}') { 3.min(span.end) } else { span.start };
        let span = Span::new(start, span.end);
        if span.start < span.end && !blank(span.of(source)) {
            out.texts.push(Text { span, after: out.tags.len().checked_sub(1), ordinal: *ordinal, kind });
            *ordinal += 1;
        }
    };

    while let Some(Ok(token)) = tokens.next() {
        let span = match &token {
            Token::StartTag(t) => t.span,
            Token::EndTag(t) => t.span,
            Token::Comment(t) => t.span,
            Token::Doctype(t) => t.span,
            Token::ProcessingInstruction(t) => t.span,
            Token::String(_) | Token::Error(_) => continue,
        };
        text(&mut out, Span::new(from, span.start), kind, &mut ordinal);
        from = span.end;
        kind = Kind::Normal;
        match token {
            Token::StartTag(tag) => {
                let name = String::from_utf8_lossy(&tag.name).into_owned();
                let span = Span::new(span.start, span.end);
                let was_foreign = in_foreign(&foreign);
                if name == "svg" || name == "math" || was_foreign {
                    if !tag.self_closing {
                        foreign.push(name.clone());
                    }
                } else if let Some((state, k)) = special(&name) {
                    tokens.set_state(state);
                    kind = k;
                }
                out.tags.push(Tag { attrs: attrs(source, span, name.len()), name, span, foreign: was_foreign });
                ordinal = 0;
            }
            Token::EndTag(tag) => {
                let name = String::from_utf8_lossy(&tag.name);
                if let Some(at) = foreign.iter().rposition(|n| *n == name) {
                    foreign.truncate(at);
                }
                out.closes.push((name.into_owned(), Span::new(span.start, span.end)));
            }
            Token::Doctype(_) if out.doctype_end.is_none() => out.doctype_end = Some(span.end),
            _ => {}
        }
    }
    text(&mut out, Span::new(from, source.len()), kind, &mut ordinal);
    out
}

fn in_foreign(open: &[String]) -> bool {
    // I de her må der igen stå almindelig HTML.
    open.last().is_some_and(|n| !matches!(n.as_str(), "foreignobject" | "desc" | "title" | "annotation-xml"))
}

fn special(name: &str) -> Option<(State, Kind)> {
    Some(match name {
        "title" | "textarea" => (State::RcData, Kind::Plain),
        "style" | "xmp" | "iframe" | "noembed" | "noframes" | "noscript" => (State::RawText, Kind::Raw),
        "script" => (State::ScriptData, Kind::Raw),
        "plaintext" => (State::PlainText, Kind::Raw),
        _ => return None,
    })
}

/// Attributterne i et starttag, læst efter de samme regler som browserens.
fn attrs(source: &str, tag: Span, name: usize) -> Vec<Attr> {
    let bytes = source.as_bytes();
    let end = tag.end - 1;
    let space = |b: u8| matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0c);
    let mut at = tag.start + 1 + name;
    let mut out = Vec::new();
    loop {
        while at < end && (space(bytes[at]) || bytes[at] == b'/') {
            at += 1;
        }
        if at >= end {
            return out;
        }
        let start = at;
        at += 1; // Et navn må gerne begynde med =.
        while at < end && !space(bytes[at]) && bytes[at] != b'/' && bytes[at] != b'=' {
            at += 1;
        }
        let name = source[start..at].to_ascii_lowercase();
        let mut next = at;
        while next < end && space(bytes[next]) {
            next += 1;
        }
        let (mut value, mut quote) = (None, None);
        if next < end && bytes[next] == b'=' {
            at = next + 1;
            while at < end && space(bytes[at]) {
                at += 1;
            }
            if at < end && matches!(bytes[at], b'"' | b'\'') {
                quote = Some(bytes[at] as char);
                let from = at + 1;
                at = from;
                while at < end && bytes[at] != bytes[from - 1] {
                    at += 1;
                }
                value = Some(Span::new(from, at));
                at = (at + 1).min(end);
            } else {
                let from = at;
                while at < end && !space(bytes[at]) {
                    at += 1;
                }
                value = Some(Span::new(from, at));
            }
        }
        out.push(Attr { name, span: Span::new(start, at), value, quote });
    }
}

/// Et stykke af teksten og de tegn i filen, det kommer fra. `&amp;` er ét stykke.
#[derive(Clone, Debug, PartialEq)]
pub struct Piece {
    pub span: Span,
    pub text: String,
}

/// Oversætter det, der står i filen, til det, browseren viser.
pub fn decode(source: &str, span: Span, entities: bool) -> Vec<Piece> {
    let raw = span.of(source);
    let bytes = raw.as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    while at < raw.len() {
        let mut end = at + raw[at..].chars().next().unwrap().len_utf8();
        let mut text = raw[at..end].to_string();
        if bytes[at] == b'\r' {
            if bytes.get(at + 1) == Some(&b'\n') {
                end += 1;
            }
            text = "\n".into();
        } else if bytes[at] == b'&' && entities {
            let mut stop = at + 1;
            if bytes.get(stop) == Some(&b'#') {
                stop += 1;
            }
            while stop < raw.len() && bytes[stop].is_ascii_alphanumeric() {
                stop += 1;
            }
            if bytes.get(stop) == Some(&b';') {
                stop += 1;
            }
            let shown = entity(&raw[at..stop]);
            if shown != raw[at..stop] {
                (end, text) = (stop, shown);
            }
        }
        out.push(Piece { span: Span::new(span.start + at, span.start + end), text });
        at = end;
    }
    out
}

fn entity(raw: &str) -> String {
    let mut out = Vec::new();
    for token in Tokenizer::new(raw) {
        if let Ok(Token::String(s)) = token {
            out.extend_from_slice(&s);
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn shown(source: &str, text: &Text) -> String {
    decode(source, text.span, text.kind != Kind::Raw).into_iter().map(|p| p.text).collect()
}
