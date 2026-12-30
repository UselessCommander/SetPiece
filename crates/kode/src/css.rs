//! Finder hver CSS-regel og hver værdi i den. Tegnene læses af Servos `cssparser`, som følger
//! browsernes regler, også når koden er i stykker.

use crate::Span;
use cssparser::{Parser, Token};

#[derive(Clone, Debug, PartialEq)]
pub struct Decl {
    pub name: String,
    pub span: Span,
    /// Uden mellemrum omkring og uden `!important`.
    pub value: Span,
    pub important: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Rule {
    pub selector: Span,
    /// Lige efter `{`.
    pub body: usize,
    pub decls: Vec<Decl>,
}

/// Regler, der kun samler andre regler.
const GROUPS: &[&str] = &["media", "supports", "layer", "container", "scope", "starting-style", "document", "-moz-document"];

/// Et tegn på øverste niveau. Parenteser og blokke er sprunget over og tæller som ét.
struct Item {
    span: Span,
    what: What,
}
enum What {
    Space,
    Ident(String),
    At(String),
    Colon,
    Semicolon,
    /// Blokken `{…}`. Placeringen er indholdet.
    Block(Span),
    Bang,
    Other,
}

fn items(css: &str, offset: usize) -> Vec<Item> {
    let mut parser = Parser::new(css);
    let mut out = Vec::new();
    loop {
        let start = parser.position().byte_index();
        let Ok(token) = parser.next_including_whitespace_and_comments() else { return out };
        let mut what = match token {
            Token::WhiteSpace(_) | Token::Comment(_) | Token::CDO | Token::CDC => What::Space,
            Token::Ident(name) => What::Ident(name.to_string()),
            Token::AtKeyword(name) => What::At(name.to_ascii_lowercase()),
            Token::Colon => What::Colon,
            Token::Semicolon => What::Semicolon,
            Token::Delim('!') => What::Bang,
            Token::CurlyBracketBlock => What::Block(Span::new(0, 0)),
            _ => What::Other,
        };
        let block = matches!(token, Token::CurlyBracketBlock | Token::ParenthesisBlock | Token::SquareBracketBlock | Token::Function(_));
        if block {
            let inside = parser.position().byte_index();
            // Læser indholdet igennem, så vi står efter den sidste parentes.
            let _ = parser.parse_nested_block(|p| -> Result<usize, cssparser::ParseError<()>> {
                while p.next_including_whitespace_and_comments().is_ok() {}
                Ok(p.position().byte_index())
            }).map(|end| {
                if let What::Block(span) = &mut what {
                    *span = Span::new(offset + inside, offset + end);
                }
            });
        }
        out.push(Item { span: Span::new(offset + start, offset + parser.position().byte_index()), what });
    }
}

/// `offset` er, hvor i filen `css` begynder.
pub fn read(css: &str, offset: usize) -> Vec<Rule> {
    let mut out = Vec::new();
    rules(css, offset, Span::new(offset, offset + css.len()), &mut out);
    out
}

fn part(css: &str, base: usize, span: Span) -> &str {
    &css[span.start - base..span.end - base]
}

fn rules(css: &str, base: usize, inside: Span, out: &mut Vec<Rule>) {
    let list = items(part(css, base, inside), inside.start);
    let mut at = 0;
    while at < list.len() {
        if matches!(list[at].what, What::Space) {
            at += 1;
            continue;
        }
        let first = at;
        let name = if let What::At(name) = &list[at].what { Some(name.clone()) } else { None };
        // En almindelig regel slutter først ved sin blok. Et semikolon hører til vælgeren og gør den ugyldig.
        while at < list.len() && !matches!(list[at].what, What::Block(_)) && !(name.is_some() && matches!(list[at].what, What::Semicolon)) {
            at += 1;
        }
        if let Some(What::Block(block)) = list.get(at).map(|i| &i.what) {
            match name {
                None => style(css, base, Span::new(list[first].span.start, trim_end(&list, first, at)), *block, out),
                Some(name) if GROUPS.contains(&name.as_str()) => rules(css, base, *block, out),
                Some(_) => {}
            }
        }
        at += 1;
    }
}

fn trim_end(list: &[Item], first: usize, mut end: usize) -> usize {
    while end > first && matches!(list[end - 1].what, What::Space) {
        end -= 1;
    }
    if end == first { list[first].span.start } else { list[end - 1].span.end }
}

fn style(css: &str, base: usize, selector: Span, block: Span, out: &mut Vec<Rule>) {
    let mine = out.len();
    out.push(Rule { selector, body: block.start, decls: Vec::new() });
    let decls = body(css, base, block, out);
    out[mine].decls = decls;
}

/// Indholdet af en regel: egenskaber og eventuelt regler inde i reglen.
fn body(css: &str, base: usize, block: Span, out: &mut Vec<Rule>) -> Vec<Decl> {
    let list = items(part(css, base, block), block.start);
    let mut decls = Vec::new();
    let mut at = 0;
    while at < list.len() {
        match &list[at].what {
            What::Space | What::Semicolon => {
                at += 1;
                continue;
            }
            What::At(name) => {
                let first = at;
                while at < list.len() && !matches!(list[at].what, What::Block(_) | What::Semicolon) {
                    at += 1;
                }
                if let Some(What::Block(inner)) = list.get(at).map(|i| &i.what) {
                    if GROUPS.contains(&name.as_str()) {
                        // Egenskaber direkte i en @media hører til reglen udenom, men får deres egen post.
                        let header = Span::new(list[first].span.start, trim_end(&list, first, at));
                        style(css, base, header, *inner, out);
                    }
                }
                at += 1;
                continue;
            }
            _ => {}
        }
        let stop = (at..list.len()).find(|i| matches!(list[*i].what, What::Semicolon)).unwrap_or(list.len());
        let block_at = (at..stop).find(|i| matches!(list[*i].what, What::Block(_)));
        let colon = (at + 1..stop).find(|i| !matches!(list[*i].what, What::Space)).filter(|i| matches!(list[*i].what, What::Colon));
        let custom = matches!(&list[at].what, What::Ident(n) if n.starts_with("--"));
        if let (What::Ident(name), Some(colon)) = (&list[at].what, colon) {
            if block_at.is_none() || custom {
                if let Some(decl) = decl(&list, at, colon, stop, name) {
                    decls.push(decl);
                }
                at = stop + 1;
                continue;
            }
        }
        if let Some(b) = block_at {
            if let What::Block(inner) = list[b].what {
                style(css, base, Span::new(list[at].span.start, trim_end(&list, at, b)), inner, out);
            }
            at = b + 1;
        } else {
            at = stop + 1;
        }
    }
    decls
}

fn decl(list: &[Item], at: usize, colon: usize, stop: usize, name: &str) -> Option<Decl> {
    let solid = |i: &usize| !matches!(list[*i].what, What::Space);
    let first = (colon + 1..stop).find(solid)?;
    let mut last = (first..stop).rev().find(solid)?;
    let end = list[last].span.end;
    let mut important = false;
    if matches!(&list[last].what, What::Ident(w) if w.eq_ignore_ascii_case("important")) {
        if let Some(bang) = (first..last).rev().find(solid).filter(|i| matches!(list[*i].what, What::Bang)) {
            important = true;
            last = (first..bang).rev().find(solid)?;
        }
    }
    let name = if name.starts_with("--") { name.to_string() } else { name.to_ascii_lowercase() };
    Some(Decl { name, span: Span::new(list[at].span.start, end), value: Span::new(list[first].span.start, list[last].span.end), important })
}

/// Egenskaberne i en `style`-attribut.
pub fn inline(css: &str) -> Vec<Decl> {
    body(css, 0, Span::new(0, css.len()), &mut Vec::new())
}

/// Kan værdien stå for sig selv uden at ødelægge resten af filen?
pub fn safe_value(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    if value.trim().is_empty() || value.contains(['{', '}', ';', '\\', '\n', '\r', '\0']) || ["</", "<!--", "/*", "*/", "!"].iter().any(|s| lower.contains(s)) {
        return false;
    }
    let (mut depth, mut quote) = (0i32, None);
    for c in value.chars() {
        match (quote, c) {
            (Some(q), _) => quote = if c == q { None } else { Some(q) },
            (None, '"' | '\'') => quote = Some(c),
            (None, '(' | '[') => depth += 1,
            (None, ')' | ']') => depth -= 1,
            _ => {}
        }
        if depth < 0 {
            return false;
        }
    }
    depth == 0 && quote.is_none()
}

/// Ordene i en værdi. En parentes tæller med til sit ord, så `calc(1px + 2px)` er ét.
pub fn words(value: &str) -> Vec<Span> {
    items(value, 0).into_iter().filter(|i| !matches!(i.what, What::Space)).map(|i| i.span).collect()
}

/// Er det her ord i værdien en farve? Bruges til at finde farven i fx `background`.
pub fn colors(value: &str) -> Vec<Span> {
    items(value, 0)
        .into_iter()
        .filter(|i| {
            let text = i.span.of(value).to_ascii_lowercase();
            match &i.what {
                What::Ident(name) => NAMED.contains(&name.to_ascii_lowercase().as_str()),
                What::Other => {
                    text.starts_with('#') || ["rgb(", "rgba(", "hsl(", "hsla(", "hwb(", "lab(", "lch(", "oklab(", "oklch(", "color(", "color-mix(", "light-dark("].iter().any(|f| text.starts_with(f))
                }
                _ => false,
            }
        })
        .map(|i| i.span)
        .collect()
}

const NAMED: &[&str] = &[
    "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "bisque", "black", "blanchedalmond", "blue", "blueviolet", "brown",
    "burlywood", "cadetblue", "chartreuse", "chocolate", "coral", "cornflowerblue", "cornsilk", "crimson", "currentcolor", "cyan", "darkblue",
    "darkcyan", "darkgoldenrod", "darkgray", "darkgreen", "darkgrey", "darkkhaki", "darkmagenta", "darkolivegreen", "darkorange", "darkorchid",
    "darkred", "darksalmon", "darkseagreen", "darkslateblue", "darkslategray", "darkslategrey", "darkturquoise", "darkviolet", "deeppink",
    "deepskyblue", "dimgray", "dimgrey", "dodgerblue", "firebrick", "floralwhite", "forestgreen", "fuchsia", "gainsboro", "ghostwhite", "gold",
    "goldenrod", "gray", "green", "greenyellow", "grey", "honeydew", "hotpink", "indianred", "indigo", "ivory", "khaki", "lavender",
    "lavenderblush", "lawngreen", "lemonchiffon", "lightblue", "lightcoral", "lightcyan", "lightgoldenrodyellow", "lightgray", "lightgreen",
    "lightgrey", "lightpink", "lightsalmon", "lightseagreen", "lightskyblue", "lightslategray", "lightslategrey", "lightsteelblue", "lightyellow",
    "lime", "limegreen", "linen", "magenta", "maroon", "mediumaquamarine", "mediumblue", "mediumorchid", "mediumpurple", "mediumseagreen",
    "mediumslateblue", "mediumspringgreen", "mediumturquoise", "mediumvioletred", "midnightblue", "mintcream", "mistyrose", "moccasin",
    "navajowhite", "navy", "oldlace", "olive", "olivedrab", "orange", "orangered", "orchid", "palegoldenrod", "palegreen", "paleturquoise",
    "palevioletred", "papayawhip", "peachpuff", "peru", "pink", "plum", "powderblue", "purple", "rebeccapurple", "red", "rosybrown", "royalblue",
    "saddlebrown", "salmon", "sandybrown", "seagreen", "seashell", "sienna", "silver", "skyblue", "slateblue", "slategray", "slategrey", "snow",
    "springgreen", "steelblue", "tan", "teal", "thistle", "tomato", "transparent", "turquoise", "violet", "wheat", "white", "whitesmoke", "yellow",
    "yellowgreen",
];
