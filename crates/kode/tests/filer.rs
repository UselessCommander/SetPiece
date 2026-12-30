//! De rodede testfiler og kravene fra planen: kun de nødvendige tegn, og alt kan fortrydes.

use kode::{css, html, line_of, paste, patch, project::Project, serve};

const FILES: &[(&str, &str)] = &[
    ("booking", include_str!("../../../testprojekt/skaerme/booking.html")),
    ("budget", include_str!("../../../testprojekt/skaerme/budget.html")),
    ("kontakt", include_str!("../../../testprojekt/skaerme/kontakt.html")),
];

/// Hver fil som Mac-fil, som Windows-fil og med BOM.
fn all() -> Vec<(String, String)> {
    FILES
        .iter()
        .flat_map(|(name, text)| {
            let text = text.replace("\r\n", "\n");
            let windows = text.replace('\n', "\r\n");
            [(format!("{name}"), text.clone()), (format!("{name} windows"), windows), (format!("{name} bom"), format!("\u{feff}{text}"))]
        })
        .collect()
}

#[test]
fn every_start_tag_is_found() {
    for (name, text) in all() {
        let page = html::read(&text);
        assert!(page.tags.len() > 15, "{name}");
        for tag in &page.tags {
            let raw = tag.span.of(&text);
            assert!(raw.starts_with('<') && raw.ends_with('>'), "{name}: {raw}");
            assert!(raw[1..].to_lowercase().starts_with(&tag.name), "{name}: {raw}");
        }
        // Kode i <script> er ikke elementer.
        assert!(!page.texts.iter().any(|t| t.kind == html::Kind::Normal && t.span.of(&text).contains("innerHTML")), "{name}");
    }
}

#[test]
fn serving_only_adds() {
    for (name, text) in all() {
        let shown = serve::page(&text, "a.html", "<!--først-->");
        let mut clean = shown.replacen("<!--først-->", "", 1).replace(" crossorigin=\"anonymous\"", "");
        for i in 0..html::read(&text).tags.len() {
            clean = clean.replacen(&format!(" data-sp-id=\"{i}\""), "", 1);
        }
        for i in 0..patch::rules_in(&text, false).len() {
            clean = clean.replacen(&format!("--sp-r:\"a.html|{i}\";"), "", 1);
        }
        assert_eq!(clean, text, "{name}");
    }
}

#[test]
fn every_text_can_be_changed_alone() {
    for (name, text) in all() {
        for t in html::read(&text).texts.iter().filter(|t| t.kind != html::Kind::Raw) {
            let shown = html::shown(&text, t);
            let wanted = format!("{shown}X");
            let p = patch::text(&text, t.after, t.ordinal, &shown, &wanted).unwrap_or_else(|e| panic!("{name}: {shown:?}: {e}"));
            assert_eq!((p.old.as_str(), p.new.as_str()), ("", "X"), "{name}");
            let next = p.apply(&text).unwrap();
            assert_eq!(p.reversed().apply(&next).unwrap(), text);
        }
    }
}

#[test]
fn only_the_needed_characters_change() {
    let source = "<p>Smør &amp; br&oslash;d &nbsp;🥐 i dag</p>";
    let shown = "Smør & brød \u{a0}🥐 i dag";
    let p = patch::text(source, Some(0), 0, shown, "Smør & brød \u{a0}🥐 i morgen").unwrap();
    assert_eq!((p.old.as_str(), p.new.as_str()), ("dag", "morgen"));
    let p = patch::text(source, Some(0), 0, shown, "Smør <3 brød \u{a0}🥐 i dag").unwrap();
    assert_eq!((p.old.as_str(), p.new.as_str()), ("&amp;", "&lt;3"));
    // En emoji må ikke blive delt midt over.
    let p = patch::text(source, Some(0), 0, shown, "Smør & brød \u{a0}🥖 i dag").unwrap();
    assert_eq!((p.old.as_str(), p.new.as_str()), ("🥐", "🥖"));
}

#[test]
fn text_from_javascript_is_refused() {
    let source = "<h1>Hej</h1><p>a</p>a";
    assert!(patch::text(source, Some(0), 0, "Hej Gabriel", "x").is_err());
    assert!(patch::text(source, Some(1), 0, "a", " ").is_err());
    let p = patch::text(source, Some(1), 1, "a", "b").unwrap();
    assert_eq!(p.apply(source).unwrap(), "<h1>Hej</h1><p>a</p>b");
}

#[test]
fn script_and_svg_follow_browser_rules() {
    let source = "<svg><style>a{fill:red}</style><title>Kort</title><p/></svg><script>if (a</b>/) '<p>'</script><p>x";
    let page = html::read(source);
    let names: Vec<_> = page.tags.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, ["svg", "style", "title", "p", "script", "p"]);
    assert_eq!(page.texts.last().unwrap().after, Some(5));
}

#[test]
fn css_rules_survive_mess() {
    let source = "a{color:red;;b:c} .x , .y{ color : blue !important ; background:url(a;b.png) #fff }\n@media (x){ p{color:#111} @supports (a:b){q{color:#222}} }\n@font-face{font-family:x}\n@keyframes k{from{color:red}}\n.o{--a:{b:c};&:hover{color:#333} c d{color:#444} a:hover{color:#555}} @import 'x'; z{color:#666";
    let rules = css::read(source, 0);
    let names: Vec<_> = rules.iter().map(|r| r.selector.of(source)).collect();
    assert_eq!(names, ["a", ".x , .y", "p", "q", ".o", "&:hover", "c d", "a:hover", "z"]);
    assert_eq!(rules[1].decls[0].value.of(source), "blue");
    assert!(rules[1].decls[0].important);
    assert_eq!(rules[8].decls[0].value.of(source), "#666");
}

#[test]
fn one_colour_gives_one_change() {
    for (name, text) in all() {
        for (i, rule) in patch::rules_in(&text, false).iter().enumerate() {
            for property in ["color", "background-color"] {
                let Some(decl) = patch::deciding(&rule.decls, property) else { continue };
                match patch::rule(&text, false, i, property, "#abcdef") {
                    Ok(p) => {
                        assert!(p.at >= decl.value.start && p.at + p.old.len() <= decl.value.end, "{name}");
                        assert_eq!(p.new, "#abcdef");
                        let next = p.apply(&text).unwrap();
                        let changed = text.lines().zip(next.lines()).filter(|(a, b)| a != b).count();
                        assert_eq!(changed, 1, "{name}: git skal kun vise én linje");
                    }
                    Err(e) => assert!(decl.value.of(&text).contains("gradient"), "{name}: {} {e}", decl.value.of(&text)),
                }
            }
        }
    }
}

#[test]
fn important_and_shorthand() {
    let source = "<style>.b{color:#1!important;color:#2;background:#fff url(x.png) no-repeat}</style>";
    let fixed = |property| patch::rule(source, false, 0, property, "#0f0").unwrap().apply(source).unwrap();
    assert!(fixed("color").contains("color:#0f0!important;color:#2"));
    assert!(fixed("background-color").contains("background:#0f0 url(x.png) no-repeat"));
    for evil in ["red;}", "red}", "</style>", "url(", "a\\", "red !important", "/*", ""] {
        assert!(patch::rule(source, false, 0, "color", evil).is_err(), "{evil}");
    }
}

#[test]
fn only_this_one_is_written_on_the_element() {
    let run = |source: &str| patch::inline(source, 0, "color", "#0f0", false).unwrap().apply(source).unwrap();
    assert_eq!(run("<p>x"), "<p style=\"color: #0f0\">x");
    assert_eq!(run("<br/>"), "<br style=\"color: #0f0\"/>");
    assert_eq!(run("<p class=a>x"), "<p class=a style=\"color: #0f0\">x");
    assert_eq!(run("<p style='margin: 0; '>x"), "<p style='margin: 0; color: #0f0 '>x".replace(" color", "color").replace("0;", "0; "));
    assert_eq!(run("<p style=\"margin:0\">x"), "<p style=\"margin:0; color: #0f0\">x");
    assert_eq!(run("<p style=color:red>x"), "<p style=\"color:#0f0\">x");
    assert_eq!(run("<p style=\"font-family:&quot;A;B&quot;;color:red;x:y\">x"), "<p style=\"font-family:&quot;A;B&quot;;color:#0f0;x:y\">x");
}

fn random(seed: &mut u64) -> usize {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    (*seed >> 11) as usize
}

#[test]
fn a_hundred_random_edits_can_be_undone() {
    for seed in 1..=5u64 {
        let folder = tempfile::tempdir().unwrap();
        std::fs::create_dir(folder.path().join("skaerme")).unwrap();
        let files: Vec<(String, String)> = all().into_iter().map(|(n, t)| (format!("skaerme/{n}.html"), t)).collect();
        for (name, text) in &files {
            std::fs::write(folder.path().join(name), text).unwrap();
        }
        let mut project = Project::open(folder.path()).unwrap();
        let mut seed = seed * 7919;
        let mut done = 0;
        while done < 100 {
            let (name, _) = &files[random(&mut seed) % files.len()];
            let (kind, pick, colour) = (random(&mut seed) % 3, random(&mut seed), random(&mut seed) % 0xffffff);
            let step = project.edit("Ret", name, |source| {
                let page = html::read(source);
                match kind {
                    0 => {
                        let texts: Vec<_> = page.texts.iter().filter(|t| t.kind != html::Kind::Raw).collect();
                        let t = texts[pick % texts.len()];
                        let shown = html::shown(source, t);
                        let keep: String = shown.chars().skip(pick % 3).collect();
                        patch::text(source, t.after, t.ordinal, &shown, &format!("{colour}<æ&🥐{keep}\nny"))
                    }
                    1 => patch::rule(source, false, pick % patch::rules_in(source, false).len(), "color", &format!("#{colour:06x}")),
                    _ => patch::inline(source, pick % page.tags.len(), "background-color", &format!("#{colour:06x}"), false),
                }
            });
            done += usize::from(step.is_ok_and(|s| s.old != s.new));
        }
        let read = |n: &str| std::fs::read_to_string(folder.path().join(n)).unwrap();
        let edited: Vec<String> = files.iter().map(|(n, _)| read(n)).collect();
        let mut undone = 0;
        while project.undo().unwrap().is_some() {
            undone += 1;
        }
        assert_eq!(undone, 100);
        assert!(files.iter().all(|(n, t)| read(n) == *t));
        while project.redo().unwrap().is_some() {}
        assert!(files.iter().zip(edited).all(|((n, _), t)| read(n) == t));
    }
}

#[test]
fn paths_stay_inside() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().join("projekt");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(folder.path().join("hemmelig.txt"), "x").unwrap();
    let mut project = Project::open(&root).unwrap();
    for path in ["../hemmelig.txt", "/etc/passwd", "a/../../hemmelig.txt", "C:\\x", "a\\..\\b", "", "a//b", "a/.. /b"] {
        assert!(project.bytes(path).is_err() && project.write(path, "x").is_err(), "{path}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(folder.path(), root.join("ud")).unwrap();
        assert!(project.bytes("ud/hemmelig.txt").is_err() && project.write("ud/ny.txt", "x").is_err());
    }
}

#[test]
fn a_file_changed_elsewhere_is_not_overwritten() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("a.html");
    std::fs::write(&file, "<p>a</p>").unwrap();
    let mut project = Project::open(folder.path()).unwrap();
    project.text("a.html").unwrap();
    std::fs::write(&file, "<p>b</p>").unwrap();
    assert!(project.edit("Ret", "a.html", |s| patch::text(s, Some(0), 0, "a", "c")).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "<p>b</p>");
}

#[test]
fn chat_answers_are_unpacked() {
    assert_eq!(paste::unfence("Her:\n```html\n<h1>Hej</h1>\n```\nHeld og lykke"), "<h1>Hej</h1>");
    assert_eq!(paste::unfence("Her:\r\n```\r\n<p>x"), "<p>x");
    assert!(paste::is_component("import React from 'react'") && !paste::is_html("bare tekst"));
    assert_eq!(line_of("a\nb\nc", 4), 3);
}

#[test]
fn any_property_goes_where_it_belongs() {
    let run = |css: &str, property: &str, value: &str| patch::rule(css, true, 0, property, value).unwrap().apply(css).unwrap();
    assert_eq!(run(".a{padding:1px 2px 3px 4px}", "padding-left", "9px"), ".a{padding:1px 2px 3px 9px}");
    assert_eq!(run(".a{padding:1px calc(1px + 2px)}", "padding-left", "9px"), ".a{padding:1px calc(1px + 2px); padding-left: 9px}");
    assert_eq!(run(".a {\n  margin: 1px !important;\n  color: red;\n}", "margin-top", "0"), ".a {\n  margin: 1px !important;\n  margin-top: 0 !important;\n  color: red;\n}");
    assert_eq!(run(".a {\r\n  color: red;\r\n}", "width", "50%"), ".a {\r\n  color: red;\r\n  width: 50%;\r\n}");
    assert_eq!(run(".a{}", "width", "50%"), ".a{ width: 50%; }");
    let html = "<p style=\"padding:1px\">x";
    assert_eq!(patch::inline(html, 0, "padding-top", "2px", false).unwrap().apply(html).unwrap(), "<p style=\"padding:1px; padding-top: 2px\">x");
    // Enhver egenskab i alle testfilerne kan sættes i enhver regel og tages tilbage.
    for (name, text) in all() {
        for i in 0..patch::rules_in(&text, false).len() {
            for property in ["width", "padding-left", "font-size", "border-radius"] {
                let p = patch::rule(&text, false, i, property, "7px").unwrap_or_else(|e| panic!("{name} {i} {property}: {e}"));
                let next = p.apply(&text).unwrap();
                assert_eq!(patch::deciding(&patch::rules_in(&next, false)[i].decls, property).unwrap().value.of(&next).contains("7px"), true);
                assert_eq!(p.reversed().apply(&next).unwrap(), text);
            }
        }
    }
}

#[test]
fn typing_keeps_the_line_endings() {
    use kode::editor;
    for (name, text) in all() {
        let base = editor::shown(&text);
        assert_eq!(editor::typed(&text, &base, &base).unwrap().new, "", "{name}");
        let wanted = base.replacen("</head>", "<!-- 🥐\nø --></head>", 1).replacen("<style>", "<style>\n/* å */", 1);
        let next = editor::typed(&text, &base, &wanted).unwrap().apply(&text).unwrap();
        assert_eq!(editor::shown(&next), wanted);
        assert_eq!(next.contains("\r\n"), text.contains("\r\n"));
        assert_eq!(next.replace("\r\n", "").contains('\n'), !text.contains("\r\n"), "{name}");
        for i in 0..html::read(&text).tags.len() {
            assert_eq!(editor::tag_at(&text, editor::place_of(&text, i).unwrap().0), Some(i));
        }
    }
    assert!(editor::typed("a", "b", "c").is_err());
}

#[test]
fn everything_shares_one_history() {
    use kode::{layout, project::{Change, Step}};
    let folder = tempfile::tempdir().unwrap();
    std::fs::create_dir(folder.path().join("skaerme")).unwrap();
    let mut project = Project::open(folder.path()).unwrap();
    let html = "<title>Blåbær &amp; Brød</title><p>a";
    let file = project.free_name(&paste::title(html).unwrap());
    assert_eq!(file, "skaerme/blaabaer-broed.html");
    let (mut now, _) = layout::read(&mut project);
    now.skaerme.push(serde_json::from_str(&format!("{{\"fil\":\"{file}\",\"x\":1.6,\"y\":0,\"bredde\":390,\"hoejde\":844,\"nyt\":7}}")).unwrap());
    let places = layout::save(&mut project, now.skaerme.clone()).unwrap();
    project.run(Step::new("Ny skærm", vec![Change::Create { file: file.clone(), text: html.into() }, places])).unwrap();
    assert_eq!(project.free_name("Blåbær & Brød"), "skaerme/blaabaer-broed-2.html");
    project.edit("Ret", &file, |s| patch::text(s, Some(1), 0, "a", "b")).unwrap();
    let saved = std::fs::read_to_string(folder.path().join("projekt.json")).unwrap();
    assert!(saved.contains("\"x\": 2") && saved.contains("\"nyt\": 7"), "{saved}");
    // Et andet program retter filen. Det bliver et trin i historikken.
    std::fs::write(folder.path().join(&file), "<title>Blåbær &amp; Brød</title><p>bc").unwrap();
    assert_eq!(project.poll().files.len(), 0, "venter, til filen er i ro");
    assert_eq!(project.poll().files, [file.clone()]);
    assert_eq!(project.poll().files.len(), 0);
    // Opdages det først, når der rettes, bliver det nye ikke overskrevet, og brugerfladen får det stadig at vide.
    std::fs::write(folder.path().join(&file), "<title>Blåbær &amp; Brød</title><p>bcd").unwrap();
    assert!(project.edit("Ret", &file, |s| patch::text(s, Some(1), 0, "bc", "x")).is_err());
    assert_eq!(project.poll().files, [file.clone()]);
    project.undo().unwrap().unwrap();
    for _ in 0..3 {
        project.undo().unwrap().unwrap();
    }
    assert!(project.undo().unwrap().is_none() && project.screens().is_empty() && !folder.path().join("projekt.json").exists());
    for _ in 0..3 {
        project.redo().unwrap().unwrap();
    }
    assert!(std::fs::read_to_string(folder.path().join(&file)).unwrap().ends_with("<p>bc"));
    // Kan én del ikke lade sig gøre, sker intet.
    let half = Step::new("x", vec![Change::Create { file: "a.css".into(), text: "".into() }, Change::Create { file: file.clone(), text: "".into() }]);
    assert!(project.run(half).is_err() && !folder.path().join("a.css").exists());
    // En ødelagt projekt.json bliver ikke overskrevet.
    std::fs::write(folder.path().join("projekt.json"), "{ i stykker").unwrap();
    (project.poll(), project.poll());
    assert!(layout::read(&mut project).1.is_some() && layout::save(&mut project, vec![]).is_err());
}

#[test]
fn opening_changes_nothing() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::create_dir(folder.path().join("skaerme")).unwrap();
    for (name, text) in all() {
        std::fs::write(folder.path().join(format!("skaerme/{name}.html")), text).unwrap();
    }
    let mut project = Project::open(folder.path()).unwrap();
    assert_eq!(kode::layout::read(&mut project).0.skaerme.len(), all().len());
    for (name, text) in all() {
        assert_eq!(project.text(&format!("skaerme/{name}.html")).unwrap(), text);
        assert_eq!(std::fs::read_to_string(folder.path().join(format!("skaerme/{name}.html"))).unwrap(), text);
    }
    assert!(!folder.path().join("projekt.json").exists());
}

#[test]
fn a_whole_heading_is_one_edit() {
    let source = "<h1>Ild, røg og<br><em>sæsonens</em> råvarer.</h1>\n<p>Rør ikke &amp; mig</p>";
    let w = |after, shown: &str, wanted: &str| patch::Wanted { after: Some(after), ordinal: 0, shown: shown.into(), wanted: wanted.into() };
    let run = |list: &[patch::Wanted], cut: &[usize]| patch::texts(source, list, cut).map(|p| p.apply(source).unwrap());
    let all = [w(0, "Ild, røg og", "Ild & røg "), w(2, "sæsonens", "årets"), w(2, "Rør", "x")];
    assert_eq!(run(&all[..2], &[1]).unwrap(), "<h1>Ild &amp; røg <em>årets</em> råvarer.</h1>\n<p>Rør ikke &amp; mig</p>");
    assert!(run(&all, &[]).is_err());
    assert_eq!(run(&[w(2, "sæsonens", "sæ\u{2028}sonens")], &[]).unwrap(), source.replace("sæsonens", "sæ<br>sonens"));
    assert_eq!(run(&[w(2, "sæsonens", "")], &[]).unwrap(), source.replace("sæsonens", ""));
    assert!(run(&[], &[0]).is_err(), "kun <br> kan slettes");
}
