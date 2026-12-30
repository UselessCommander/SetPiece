use kode::elements::{code, insert, relocate, remove, Pick, Side, Spot};
use kode::html;
use kode::patch::{styles, Style};

/// Finder elementet på dets starttag. `inside` er antallet af starttags i det.
fn pick(source: &str, start: &str, inside: usize) -> Pick {
    let page = html::read(source);
    let id = page.tags.iter().position(|t| t.span.of(source) == start).unwrap();
    let next = id + inside + 1;
    Pick { id, last: id + inside, next: (next < page.tags.len()).then_some(next) }
}
fn spot(at: Pick, side: Side) -> Spot {
    Spot { at, side }
}

const LIST: &str = "<body>\n  <ul class=\"a\">\n    <li id=\"1\">Et <b>fedt</b></li>\n    <li id=\"2\">\n      To\n    </li>\n    <li id=\"3\">Tre</li>\n  </ul>\n  <section></section>\n</body>\n";

#[test]
fn sletter_kun_elementets_egne_linjer() {
    let p = remove(LIST, &[pick(LIST, "<li id=\"2\">", 0)]).unwrap();
    assert_eq!(p.apply(LIST).unwrap(), LIST.replace("    <li id=\"2\">\n      To\n    </li>\n", ""));
    let p = remove(LIST, &[pick(LIST, "<li id=\"1\">", 1), pick(LIST, "<b>", 0), pick(LIST, "<li id=\"3\">", 0)]).unwrap();
    let after = p.apply(LIST).unwrap();
    assert!(!after.contains("Et") && !after.contains("Tre") && after.contains("    <li id=\"2\">\n      To\n    </li>\n  </ul>"));
    assert_eq!(p.reversed().apply(&after).unwrap(), LIST);
    let inline = "<p>Køb <b>nu</b> og <i>her</i>, tak</p>";
    assert_eq!(remove(inline, &[pick(inline, "<b>", 0)]).unwrap().apply(inline).unwrap(), "<p>Køb og <i>her</i>, tak</p>");
    assert_eq!(remove(inline, &[pick(inline, "<i>", 0)]).unwrap().apply(inline).unwrap(), "<p>Køb <b>nu</b> og , tak</p>");
}

#[test]
fn flytter_og_retter_indrykning() {
    let (p, ids) = relocate(LIST, &[pick(LIST, "<li id=\"3\">", 0)], &spot(pick(LIST, "<li id=\"1\">", 1), Side::Foer)).unwrap();
    let after = p.apply(LIST).unwrap();
    assert!(after.contains("<ul class=\"a\">\n    <li id=\"3\">Tre</li>\n    <li id=\"1\">"), "{after}");
    assert_eq!(ids, [2]);
    assert_eq!(after.len(), LIST.len());
    // Ind i en tom kasse, der står længere ude.
    let html = "<body>\n    <div>\n        <article>\n            <p>A</p>\n        </article>\n    </div>\n  <section></section>\n</body>\n";
    let (p, ids) = relocate(html, &[pick(html, "<article>", 1)], &spot(pick(html, "<section>", 0), Side::I)).unwrap();
    assert_eq!(p.apply(html).unwrap(), "<body>\n    <div>\n    </div>\n  <section>\n    <article>\n        <p>A</p>\n    </article>\n  </section>\n</body>\n");
    assert_eq!(ids, [3]);
}

#[test]
fn kopierer_ved_siden_af_og_beholder_windows_linjer() {
    let source = LIST.replace('\n', "\r\n");
    let two = pick(&source, "<li id=\"2\">", 0);
    let codes = code(&source, &[two]).unwrap();
    assert_eq!(codes, ["<li id=\"2\">\n  To\n</li>"]);
    let (p, ids) = insert(&source, &spot(two, Side::Efter), &codes).unwrap();
    assert_eq!((p.old.as_str(), ids), ("", vec![5]));
    let item = "    <li id=\"2\">\r\n      To\r\n    </li>\r\n";
    assert_eq!(p.apply(&source).unwrap(), source.replace(item, &item.repeat(2)));
}

#[test]
fn flere_kopier_paa_en_linje() {
    let s = "<nav><a>A</a> <a href=x>B</a></nav>";
    let b = pick(s, "<a href=x>", 0);
    let (p, ids) = insert(s, &spot(b, Side::Efter), &code(s, &[pick(s, "<a>", 0), b]).unwrap()).unwrap();
    assert_eq!(p.apply(s).unwrap(), "<nav><a>A</a> <a href=x>B</a> <a>A</a> <a href=x>B</a></nav>");
    assert_eq!(ids, [3, 4]);
}

#[test]
fn tags_uden_slut() {
    let s = "<ul>\n  <li>A\n  <li id=b>B <em>b</em>\n  <li id=c>C\n</ul>\n<p>x\n<div>y</div>";
    let after = remove(s, &[pick(s, "<li id=b>", 1)]).unwrap().apply(s).unwrap();
    assert_eq!(after, "<ul>\n  <li>A\n  <li id=c>C\n</ul>\n<p>x\n<div>y</div>");
    assert_eq!(remove(s, &[pick(s, "<p>", 0)]).unwrap().apply(s).unwrap(), "<ul>\n  <li>A\n  <li id=b>B <em>b</em>\n  <li id=c>C\n</ul>\n<div>y</div>");
    let t = "<table><tr><td>1<td id=x>2<tr id=r><td>3</table><svg id=s><path d=1 /><g><circle/></g></svg><img src=a><i>k</i>";
    assert_eq!(remove(t, &[pick(t, "<tr id=r>", 1), pick(t, "<svg id=s>", 3), pick(t, "<img src=a>", 0)]).unwrap().apply(t).unwrap(), "<table><tr><td>1<td id=x>2</table><i>k</i>");
}

#[test]
fn afviser_det_usikre() {
    // Browseren mener, at elementet er større, end filen siger.
    let mut wrong = pick(LIST, "<li id=\"1\">", 1);
    wrong.last += 1;
    assert!(remove(LIST, &[wrong]).is_err());
    let one = pick(LIST, "<li id=\"1\">", 1);
    assert!(relocate(LIST, &[one], &spot(pick(LIST, "<b>", 0), Side::Efter)).is_err());
    assert!(remove(LIST, &[pick(LIST, "<body>", 6)]).is_err());
    // En kasse i et afsnit ville dele afsnittet i to.
    let s = "<p>Hej <b>du</b></p><div>x</div>";
    assert!(relocate(s, &[pick(s, "<div>", 0)], &spot(pick(s, "<b>", 0), Side::Efter)).is_err());
    assert!(insert(s, &spot(pick(s, "<b>", 0), Side::Efter), &["<i>løs".into()]).is_err());
    assert!(insert(s, &spot(pick(s, "<b>", 0), Side::Efter), &["</p>".into()]).is_err());
}

#[test]
fn kommentaren_foelger_naboen_og_pre_beholder_sine_mellemrum() {
    let s = "<main>\n  <!-- Top -->\n  <header>T</header>\n\n  <!-- Bund -->\n  <footer>B</footer>\n</main>\n";
    let (p, _) = relocate(s, &[pick(s, "<footer>", 0)], &spot(pick(s, "<header>", 0), Side::Foer)).unwrap();
    assert!(p.apply(s).unwrap().starts_with("<main>\n  <footer>B</footer>\n  <!-- Top -->\n  <header>"));
    let s = "<div>\n    <pre>a\n    b</pre>\n</div>\n<section>\n</section>";
    let (p, _) = relocate(s, &[pick(s, "<pre>", 0)], &spot(pick(s, "<section>", 0), Side::I)).unwrap();
    assert!(p.apply(s).unwrap().contains("<pre>a\n    b</pre>"));
}

/// Hvert element i de rigtige mockups kan slettes, kopieres og fortrydes.
#[test]
fn alle_elementer_i_mockups() {
    for name in ["booking", "budget", "kontakt"] {
        let path = format!("{}/../../testprojekt/skaerme/{name}.html", env!("CARGO_MANIFEST_DIR"));
        let Ok(source) = std::fs::read_to_string(&path) else { panic!("mangler {path}") };
        let page = html::read(&source);
        let mut tried = 0;
        for id in 0..page.tags.len() {
            for last in id..page.tags.len() {
                let me = Pick { id, last, next: (last + 1 < page.tags.len()).then_some(last + 1) };
                let Ok(p) = remove(&source, &[me]) else { continue };
                let after = p.apply(&source).unwrap();
                assert_eq!(html::read(&after).tags.len(), page.tags.len() - (last - id + 1));
                assert_eq!(p.reversed().apply(&after).unwrap(), source);
                let codes = code(&source, &[me]).unwrap();
                let (p, ids) = insert(&source, &spot(me, Side::Efter), &codes).unwrap_or_else(|e| panic!("{e} {codes:?}"));
                assert_eq!((p.old.as_str(), ids), ("", vec![last + 1]));
                tried += 1;
                break;
            }
        }
        // Ikke html, head, body og det ene skrå ord, der slutter et forkert sted.
        assert!(tried + 5 >= page.tags.len(), "{name}: {tried} af {}", page.tags.len());
    }
}

#[test]
fn flere_stilarter_i_et_trin() {
    let s = "<style>.k{color:red}</style><p class=k>A</p><p>B</p>";
    let wish = |rule, id, value: &str| Style { rule, id, property: "color".into(), value: value.into(), important: false };
    let after = styles(s, &[wish(Some(0), 1, "blue"), wish(None, 2, "blue")]).unwrap().apply(s).unwrap();
    assert_eq!(after, "<style>.k{color:blue}</style><p class=k>A</p><p style=\"color: blue\">B</p>");
}
