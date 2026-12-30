//! Gør en fil klar til visning. Alt, der bliver sat ind her, findes kun i det, browseren får.

use crate::{css, html, patch::style_blocks};

/// Elementets nummer.
pub const ID: &str = "data-sp-id";
/// Reglens fil og nummer. En CSS-variabel, som ingen bruger, overlever browserens læsning.
pub const RULE: &str = "--sp-r";

fn insert_all(source: &str, mut places: Vec<(usize, String)>) -> String {
    places.sort_by_key(|(at, _)| *at);
    let mut out = String::with_capacity(source.len() + places.iter().map(|(_, s)| s.len()).sum::<usize>());
    let mut from = 0;
    for (at, text) in places {
        out.push_str(&source[from..at]);
        out.push_str(&text);
        from = at;
    }
    out + &source[from..]
}

fn marks(rules: &[css::Rule], file: &str, first: usize) -> Vec<(usize, String)> {
    let file = file.replace(['"', '\\', '\n', '<'], "");
    rules.iter().enumerate().map(|(i, r)| (r.body, format!("{RULE}:\"{file}|{}\";", first + i))).collect()
}

pub fn stylesheet(source: &str, file: &str) -> String {
    insert_all(source, marks(&css::read(source, 0), file, 0))
}

/// `first` er det, der skal stå før alt andet på siden: appens eget script.
pub fn page(source: &str, file: &str, first: &str) -> String {
    let page = html::read(source);
    let mut places: Vec<(usize, String)> = Vec::new();
    let bom = if source.starts_with('\u{feff}') { 3 } else { 0 };
    let start = page
        .tags
        .iter()
        .take(3)
        .find(|t| t.name == "head")
        .or_else(|| page.tags.first().filter(|t| t.name == "html"))
        .map(|t| t.span.end)
        .or(page.doctype_end)
        .unwrap_or(bom);
    places.push((start, first.to_string()));
    for (i, tag) in page.tags.iter().enumerate() {
        places.push((tag.after_name(), format!(" {ID}=\"{i}\"")));
        // Uden den her må siden ikke læse regler fra projektets egne CSS-filer.
        let local = tag.attr("href").and_then(|a| a.value).is_some_and(|v| !v.of(source).contains("//"));
        if tag.name == "link" && local && tag.attr("crossorigin").is_none() {
            places.push((tag.after_name(), " crossorigin=\"anonymous\"".into()));
        }
    }
    let mut count = 0;
    for block in style_blocks(&page) {
        let rules = css::read(block.of(source), block.start);
        places.extend(marks(&rules, file, count));
        count += rules.len();
    }
    insert_all(source, places)
}
