//! Kode fra en AI-chat. Fra Offstage.

/// Fjerner kodeblok-tegn og tekst før og efter koden.
pub fn unfence(text: &str) -> &str {
    if text.trim_start().starts_with('<') {
        return text;
    }
    let mut best = "";
    let mut rest = text;
    while let Some(open) = rest.find("```") {
        let body = &rest[open + 3..];
        let Some(line) = body.find('\n') else { break };
        let body = &body[line + 1..];
        // Er svaret klippet af før det sidste ```, bruges resten.
        let end = body.find("\n```").unwrap_or(body.len());
        let code = &body[..end];
        if code.len() > best.len() {
            best = code;
        }
        rest = body.get(end + 4..).unwrap_or("");
    }
    if best.is_empty() { text } else { best }
}

/// React, Vue og andet, som en browser ikke kan vise.
pub fn is_component(text: &str) -> bool {
    let start = text.trim_start();
    let words = ["import ", "export ", "'use client'", "\"use client\"", "const ", "function ", "<template", "<script setup"];
    words.iter().any(|w| start.starts_with(w))
}

pub fn is_html(text: &str) -> bool {
    text.trim_start_matches('\u{feff}').trim_start().starts_with('<') && !is_component(text)
}
