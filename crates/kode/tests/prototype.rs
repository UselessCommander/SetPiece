use kode::prototype::{read, renamed, set, Connection, From};

fn screens() -> Vec<String> {
    ["forside", "kontakt", "menu kort"].iter().map(|s| format!("skaerme/{s}.html")).collect()
}
const PAGE: &str = "<body>\n  <a class=x href=\"kontakt.html?a=1#b\">Kontakt <b>os</b></a>\n  <button onclick=\"window.location.href='kontakt.html'\">Gå</button>\n  <a href='#om'>Om</a> <a href=\"#\">Tom</a> <a href=\"/priser\">Priser</a>\n  <button data-gaa-til=\"menu kort\" data-overgang=\"glid\">Menu</button>\n  <button>Løs</button><button onclick=\"vis()\">Vis</button>\n  <a href=\"https://a.dk\">Ud</a>\n  <template><a href=\"kontakt.html\">x</a></template>\n  <section id=\"om\">Om</section>\n</body>";

fn go(to: &str) -> Connection {
    Connection { udloeser: "klik".into(), handling: "gaa-til".into(), maal: to.into(), ..Default::default() }
}
fn change(source: &str, id: usize, link: Option<Connection>) -> String {
    set(source, id, link.as_ref()).unwrap().apply(source).unwrap()
}

#[test]
fn finder_links_knapper_og_det_loese() {
    let found = read(PAGE, &screens());
    let list: Vec<_> = found.links.iter().map(|l| (l.tekst.as_str(), l.fra, l.forbindelse.handling.as_str(), l.fil.as_deref())).collect();
    assert_eq!(list, [
        ("Kontakt os", From::Href, "gaa-til", Some("skaerme/kontakt.html")),
        ("Gå", From::Onclick, "gaa-til", Some("skaerme/kontakt.html")),
        ("Om", From::Href, "scroll-til", None),
        ("Menu", From::Data, "gaa-til", Some("skaerme/menu kort.html")),
        ("Ud", From::Href, "aabn-link", None),
    ]);
    assert_eq!(found.loese.iter().map(|l| (l.tekst.as_str(), l.peger.as_str())).collect::<Vec<_>>(), [("Tom", ""), ("Priser", "/priser"), ("Løs", "")]);
    assert_eq!((found.ankre[0].navn.as_str(), found.body), ("om", Some(0)));
}

#[test]
fn skriver_kun_det_noedvendige() {
    let s = "<button class=\"knap\">Køb</button><a href=\"#\">Læs</a><a>Uden</a>";
    let after = change(s, 0, Some(go("kontakt")));
    assert_eq!(after, "<button class=\"knap\" data-gaa-til=\"kontakt\">Køb</button><a href=\"#\">Læs</a><a>Uden</a>");
    let after = change(&after, 0, Some(Connection { overgang: "glid".into(), varighed: "500".into(), udloeser: "hover".into(), ..go("forside") }));
    assert!(after.starts_with("<button class=\"knap\" data-gaa-til=\"forside\" data-udloeser=\"hover\" data-overgang=\"glid\" data-varighed=\"500\">"), "{after}");
    assert_eq!(change(&after, 0, None), s);
    // Et link får en rigtig adresse, så det også virker i en browser.
    assert!(change(s, 1, Some(go("kontakt"))).contains("<a href=\"kontakt.html\">Læs"));
    assert!(change(s, 2, Some(go("kontakt"))).contains("<a href=\"kontakt.html\">Uden"));
    let overlay = change("<a href=\"kontakt.html\">K</a>", 0, Some(Connection { handling: "aabn-overlay".into(), ..go("menu") }));
    assert_eq!(overlay, "<a href=\"#\" data-aabn-overlay=\"menu\">K</a>");
    assert_eq!(change(s, 0, Some(Connection { handling: "tilbage".into(), maal: String::new(), ..go("") })).split('>').next().unwrap(), "<button class=\"knap\" data-tilbage");
}

#[test]
fn onclick_med_adresse() {
    let s = "<button onclick=\"location.href=&#39;kontakt.html&#39;; return false;\">A</button>";
    assert_eq!(change(s, 0, Some(go("forside"))), s.replace("kontakt", "forside"));
    assert_eq!(change(s, 0, None), "<button>A</button>");
    let more = "<button onclick=\"gem(); location='kontakt.html'\">A</button>";
    assert!(set(more, 0, None).is_err());
    assert_eq!(change(more, 0, Some(go("forside"))), more.replace("kontakt", "forside"));
}

#[test]
fn afviser_forkerte_forbindelser() {
    let s = "<button>A</button>";
    for bad in [
        Connection { handling: "slet-alt".into(), ..go("x") },
        go(""),
        Connection { handling: "aabn-link".into(), ..go("javascript:alert(1)") },
        Connection { varighed: "9999999".into(), ..go("x") },
    ] {
        assert!(set(s, 0, Some(&bad)).is_err());
    }
    let js = Connection { handling: "koer-js".into(), ..go("alert(\"<b>\" && 'x')") };
    let after = change(s, 0, Some(js.clone()));
    assert_eq!(read(&after, &[]).links[0].forbindelse.maal, js.maal);
}

#[test]
fn nyt_navn_foelger_med() {
    let p = renamed(PAGE, "skaerme/kontakt.html", "skaerme/find-os.html", &screens()).unwrap().unwrap();
    let after = p.apply(PAGE).unwrap();
    assert_eq!(after, PAGE.replacen("kontakt.html?", "find-os.html?", 1).replacen("'kontakt.html'", "'find-os.html'", 1));
    assert!(renamed(PAGE, "skaerme/forside.html", "skaerme/x.html", &screens()).unwrap().is_none());
}
