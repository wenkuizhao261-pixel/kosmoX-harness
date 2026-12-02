//! Same-machine service baseline; an empty profile index is the cold case.
use osd_core::{
    env::Env,
    project::{self, canvas_store::CanvasStore},
};
use serde_json::{json, Value};
use std::{fs, path::Path, time::Instant};

fn elapsed_ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}
fn database_bytes(root: &Path, work: &str) -> u64 {
    fs::metadata(
        root.join(".kosmox/works")
            .join(work)
            .join("collaboration.sqlite"),
    )
    .map(|m| m.len())
    .unwrap_or_default()
}
#[test]
#[ignore = "opt-in performance run; set KOSMOX_BENCHMARK_REPORT to write a JSON receipt"]
fn work_index_and_large_page() {
    let temp = std::env::temp_dir().join(format!(
        "kosmox-service-bench-{}",
        osd_core::runtime::random_hex(12)
    ));
    fs::create_dir(&temp).unwrap();
    let env = Env::new(
        temp.join("state"),
        temp.join("resources"),
        Some(temp.join("docs")),
        "test".into(),
    );
    let proj = project::create_project(&env, "Bench").unwrap();
    let root = Path::new(&proj.path);
    let manifest: Value =
        serde_json::from_slice(&fs::read(root.join(".kosmox/project.json")).unwrap()).unwrap();
    let works = root.join(".kosmox/works");
    for i in 0..128 {
        let id = format!("{i:032x}");
        let d = works.join(&id);
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("work.json"),json!({"project_id":manifest["project_id"],"work_id":id,"schema":"kosmox.work/1","created_at":format!("2026-11-28T01:00:00.{i:03}Z"),"title":format!("Synthetic work {i}")}).to_string()).unwrap();
    }
    let mut times = vec![];
    for _ in 0..6 {
        let start = Instant::now();
        let first = project::recent_works(&env, None, 100).unwrap();
        let second = project::recent_works(&env, first["nextCursor"].as_str(), 100).unwrap();
        times.push(elapsed_ms(start));
        assert_eq!(
            first["entries"].as_array().unwrap().len()
                + second["entries"].as_array().unwrap().len(),
            128
        );
        assert_eq!(first["entries"][0]["workId"], format!("{:032x}", 127));
        assert!(second["nextCursor"].is_null());
        let ids = first["entries"]
            .as_array()
            .unwrap()
            .iter()
            .chain(second["entries"].as_array().unwrap().iter())
            .map(|v| v["workId"].as_str().unwrap())
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(ids.len(), 128);
    }
    // The content has SVG media properties and is intentionally deterministic; no compression or GPU render in this benchmark.
    let mut image = String::from("<svg xmlns='http://www.w3.org/2000/svg'>");
    let point = "<path d='M 0 0 L 1 1'/>";
    while image.len() < 512 * 1024 {
        image.push_str(point)
    }
    image.push_str("</svg>");
    fs::write(root.join("figure.svg"), image.as_bytes()).unwrap();
    let work = format!("{:032x}", 0);
    let page = "bench";
    let service = CanvasStore::open(&env, &proj.id, &work).unwrap();
    let material_start = Instant::now();
    let file = service.register_material("figure.svg").unwrap();
    let material_ms = elapsed_ms(material_start);
    let pinned_size = database_bytes(root, &work);
    let source =
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, image.as_bytes());
    let url = format!("data:image/svg+xml;base64,{source}");
    let mut ops = vec![];
    let mut base = 0;
    let mut measures = vec![];
    for (name, count) in [
        ("first_placement", 1),
        ("six_placements_of_same_source", 6),
        ("one_geometry_move", 6),
    ] {
        if name == "one_geometry_move" {
            let seq = ops.len() + 1;
            ops.push(json!([["bench",seq],{"boardId":"bench","seq":seq,"batch":{"id":"move","ops":[{"type":"node.update","id":"n0","patch":{"x":180},"prev":{"x":0}}]}}]));
        } else {
            while ops.len() < count {
                let n = ops.len();
                let seq = n + 1;
                ops.push(json!([["bench",seq],{"boardId":"bench","seq":seq,"batch":{"id":format!("p{seq}"),"ops":[{"type":"node.add","node":{"id":format!("n{n}"),"type":"image","x":n*30,"y":20,"w":300,"h":160,"data":{"properties":{"imageUrl":{"type":"image","image":{"url":url}},"kosmoxSource":{"path":"figure.svg","objectId":format!("p{seq}"),"revision":file["revision"]["value"],"mime":"image/svg+xml"}}}}}]}}]));
            }
        }
        let doc = json!({"schema":"kosmox.dim0.archive/1","workId":work,"pageId":page,"collections":[["oplog",ops],["boards",[]]]});
        let wire_bytes = serde_json::to_vec(&doc).unwrap().len();
        let before = database_bytes(root, &work);
        let start = Instant::now();
        let rev = service.save(page, base, &doc, None).unwrap();
        let save = elapsed_ms(start);
        let start = Instant::now();
        let reopened = CanvasStore::open(&env, &proj.id, &work)
            .unwrap()
            .page(page, Some(rev))
            .unwrap();
        let open = elapsed_ms(start);
        assert_eq!(reopened["document"], doc);
        base = rev;
        let disk = database_bytes(root, &work);
        measures.push(json!({"operation":name,"revision":base,"archiveBytes":wire_bytes,"saveMs":save,"reopenMs":open,"databaseBytes":disk,"growthBytes":disk as i64-before as i64}));
    }
    let source_len = image.len();
    let baseline = json!({"surface":"Rust osd-core dev build, Windows, synthetic local project on host TEMP. Cold = empty application index; OS file cache is uncontrolled.",
        "records":128,"activityQuery":"all records in two keyset pages, asserted 128 distinct IDs and rank", "activityMs":times,
        "imageBytes":source_len,"materialRegistrationMs":material_ms,"databaseAfterPinBytes":pinned_size,"page":measures,
        "checks":["128 Work IDs and latest Work verified on all six queries", "Byte-equivalent whole document restored at every measured revision"]});
    if let Some(dest) = std::env::var_os("KOSMOX_BENCHMARK_REPORT") {
        fs::write(dest, serde_json::to_vec_pretty(&baseline).unwrap()).unwrap();
    }
    if packed_growth_gate_requested() {
        assert!(
            baseline["page"][1]["growthBytes"].as_i64().unwrap() < 64 * 1024,
            "Repeated placement wrote a new inline image instead of a reference."
        );
        assert!(
            baseline["page"][2]["growthBytes"].as_i64().unwrap() < 64 * 1024,
            "A move rewrote the image bytes."
        );
    }
    println!("{baseline}");
    fs::remove_dir_all(temp).unwrap();
}

fn packed_growth_gate_requested() -> bool {
    std::env::var_os("KOSMOX_CHECK_PACKED_GROWTH").is_some()
}
