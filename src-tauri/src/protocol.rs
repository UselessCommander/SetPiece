//! skaerm://localhost/<nøgle>/<sti>: serverer kun den ene skærm, nøglen hører til, og projektets billeder, fonte og CSS.

use crate::AppState;
use kode::serve;
use percent_encoding::percent_decode_str;
use tauri::http::{header, Request, Response, StatusCode};

const BRIDGE: &str = include_str!("bridge.js");

pub struct View {
    pub file: String,
    pub js: bool,
}

/// Uforudsigelig, så en skærm ikke kan gætte adressen på en anden.
pub fn secret() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("systemet har ingen tilfældige tal");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Kun almindelige webfiler. `.html` og `projekt.json` er her med vilje ikke.
fn mime(path: &str) -> Option<&'static str> {
    Some(match path.rsplit('.').next().unwrap_or("").to_lowercase().as_str() {
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        _ => return None,
    })
}

pub fn respond(state: &AppState, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    // Skærme har ingen origin, så fonte og CSS kræver CORS.
    let base = || {
        Response::builder()
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::REFERRER_POLICY, "no-referrer")
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
    };
    let answer = || {
        let path = percent_decode_str(request.uri().path()).decode_utf8().ok()?.into_owned();
        let (key, file) = path.strip_prefix('/')?.split_once('/')?;
        let views = state.views.lock().unwrap();
        let view = views.get(key)?;
        let mut project = state.project.lock().unwrap();
        let project = project.as_mut()?;
        if file == view.file {
            let nonce = secret();
            // Er JS slået fra, må kun appens eget script køre.
            let policy = if view.js { String::new() } else { format!("<meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'nonce-{nonce}'\">") };
            let first = format!("{policy}<script nonce=\"{nonce}\">{BRIDGE}</script>");
            let body = serve::page(project.text(file).ok()?, file, &first).into_bytes();
            let mut response = base().header(header::CONTENT_TYPE, "text/html; charset=utf-8");
            // Et ekstra lag: Skærmen kan ikke engang spørge appen. Tauri afviser den også selv på dens oprindelse.
            response = response.header(header::CONTENT_SECURITY_POLICY, "connect-src https: wss: data: blob: skaerm: http://skaerm.localhost");
            if !view.js {
                response = response.header(header::CONTENT_SECURITY_POLICY, format!("script-src 'nonce-{nonce}'"));
            }
            return response.body(body).ok();
        }
        // Siden er på vej væk med sin egen JS, fx `location.href = 'kontakt.html'`. Afspilleren får navnet og skifter selv skærm.
        if file.to_lowercase().ends_with(".html") || file.to_lowercase().ends_with(".htm") {
            let nonce = secret();
            let name = serde_json::to_string(file).ok()?.replace('<', "\\u003c");
            let body = format!("<!doctype html><script nonce=\"{nonce}\">parent.postMessage({{ sp: 'proto', href: {name}, left: true }}, '*')</script>");
            // Uden CORS, så den kun kan åbnes som side og ikke hentes af en skærm.
            let response = Response::builder().header(header::CACHE_CONTROL, "no-store").header(header::CONTENT_TYPE, "text/html; charset=utf-8");
            return response.header(header::CONTENT_SECURITY_POLICY, format!("default-src 'none'; script-src 'nonce-{nonce}'")).body(body.into_bytes()).ok();
        }
        let kind = mime(file)?;
        let body = if file.ends_with(".css") {
            serve::stylesheet(project.text(file).ok()?, file).into_bytes()
        } else {
            project.bytes(file).ok()?
        };
        base().header(header::CONTENT_TYPE, kind).body(body).ok()
    };
    answer().unwrap_or_else(|| base().status(StatusCode::NOT_FOUND).body(Vec::new()).unwrap())
}
