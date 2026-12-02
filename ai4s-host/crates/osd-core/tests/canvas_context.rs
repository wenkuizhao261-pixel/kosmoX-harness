use osd_core::{
    env::Env,
    project::{
        self,
        canvas_context::{create, read, Selection},
        canvas_store::CanvasStore,
    },
    runtime,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf};

const A: &str = "a1230000000000000000000000000000";
const B: &str = "b1230000000000000000000000000000";
struct Fixture {
    root: PathBuf,
    env: Env,
    host: String,
    workspace: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("kx-context-test-{}", runtime::random_hex(12)));
        fs::create_dir(&root).unwrap();
        let env = Env::new(
            root.join("state"),
            root.join("resources"),
            Some(root.join("documents")),
            "test".into(),
        );
        let info = project::create_project(&env, "Test context").unwrap();
        let workspace = PathBuf::from(info.path);
        let identity: Value =
            serde_json::from_slice(&fs::read(workspace.join(".kosmox/project.json")).unwrap())
                .unwrap();
        for work in [A, B] {
            let dir = workspace.join(".kosmox/works").join(work);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("work.json"),json!({"schema":"kosmox.work/1","project_id":identity["project_id"],"work_id":work,"title":"Test","created_at":"2026-11-29T00:00:00Z"}).to_string()).unwrap();
        }
        Self {
            root,
            env,
            host: info.id,
            workspace,
        }
    }
    fn store(&self, work: &str) -> CanvasStore {
        CanvasStore::open(&self.env, &self.host, work).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn selected() -> Selection {
    serde_json::from_value(json!({"nodes":["note1"],"edges":["line"],"anchors":[
        {"nodeId":"table","selector":{"kind":"table-cell","row":1,"column":2,"text":"forged"}},
        {"nodeId":"table","selector":{"kind":"table-cell","row":2,"column":2}}
    ]}))
    .unwrap()
}
fn archive(rev: &str, page: &str) -> Value {
    let board = format!("kx-{A}.{page}");
    let table = json!({"id":"table","type":"sheet","data":{"properties":{"kosmoxSource":{"path":"data.csv","revision":rev,"mime":"text/csv"}}}});
    let note = json!({"id":"note1","type":"text","content":"check this peak"});
    let image = json!({"id":"sketch","type":"ink","x":4,"y":6,"w":12,"h":19,"data":{"ink":{"points":[[0,0],[4,2]]}}});
    let edge = json!({"id":"line","source":{"nodeId":"table","localOffset":{"x":2,"y":2}},"target":{"nodeId":"sketch","localOffset":{"x":1,"y":1}},"content":"corresponds to"});
    json!({"schema":"kosmox.dim0.archive/1","workId":A,"pageId":page,"collections":[["boards",[[board,{"id":board}]]],
      ["snapshots",[[board,{"seq":1,"content":{"nodes":[table,note,image],"edges":[edge],"groups":[]}}]]],
      ["oplog",[[[board,2],{"boardId":board,"seq":2,"batch":{"id":"edit","ops":[{"type":"node.update","id":"note1","patch":{"content":"question on the marked peak"}}]}}]]]
    ]})
}
#[test]
fn frozen_group_resolves_edges_and_source_bytes_survives_later_edits() {
    let fx = Fixture::new();
    let store = fx.store(A);
    let csv = "wave,note\r\n585,\"a, b\"\r\n590,\"two\nlines\"\r\n";
    fs::write(fx.workspace.join("data.csv"), csv).unwrap();
    let rev = format!("{:x}", Sha256::digest(csv.as_bytes()));
    let doc = archive(&rev, "main");
    let page = store.save("main", 0, &doc, Some("initial")).unwrap();
    let block = create(&store, &fx.host, A, "main", page, "quote", selected()).unwrap();
    assert_eq!(block["refs"].as_array().unwrap().len(), 3);
    let refs = block["refs"].as_array().unwrap();
    let table = refs.iter().find(|n| n["nodeId"] == "table").unwrap();
    assert_eq!(table["anchors"][0]["text"], "a, b");
    assert_eq!(table["anchors"][1]["text"], "two\nlines");
    assert_eq!(
        refs.iter().find(|n| n["nodeId"] == "note1").unwrap()["text"],
        "question on the marked peak"
    );
    assert_eq!(
        refs.iter().find(|n| n["nodeId"] == "sketch").unwrap()["ink"]["points"][1],
        json!([4, 2])
    );
    assert_eq!(block["edges"][0]["source"]["nodeId"], "table");
    fs::write(fx.workspace.join("data.csv"), "changed").unwrap();
    let mut newer = doc.clone();
    newer["collections"][2][1] = json!([]);
    store.save("main", page, &newer, Some("new")).unwrap();
    let reopened = fx.store(A);
    assert_eq!(
        read(&reopened, block["blockId"].as_str().unwrap()).unwrap(),
        block
    );
    assert_eq!(
        create(&reopened, &fx.host, A, "main", page, "quote", selected()).unwrap(),
        block
    );
    assert!(create(
        &reopened,
        &fx.host,
        A,
        "main",
        page + 1,
        "quote",
        selected()
    )
    .is_err());
    assert!(create(
        &reopened,
        &fx.host,
        A,
        "other",
        page,
        "other-req",
        selected()
    )
    .is_err());
    assert!(read(&fx.store(B), block["blockId"].as_str().unwrap()).is_err());
    assert_eq!(
        reopened.material_at("data.csv", &rev).unwrap(),
        csv.as_bytes()
    );
}

#[test]
fn board_range_and_trace_resolve_from_committed_sources() {
    let fx = Fixture::new();
    let store = fx.store(A);
    let csv = "x,y\n1,\"line one\nline two\"\n2,3";
    fs::write(fx.workspace.join("data.csv"), csv).unwrap();
    let digest = format!("{:x}", Sha256::digest(csv.as_bytes()));
    let mut page = archive(&digest, "main");
    page["collections"][1][1][0][1]["content"]["nodes"][1]["type"] = json!("sheet");
    page["collections"][1][1][0][1]["content"]["nodes"][1]["data"] = json!({"properties":{"kosmoxTrace":{
        "sessionId":"ses_one","runtime":"opencode","rows":[{"kind":"user","turn":1,"text":"check this","messageId":"m1"},{"kind":"tool","turn":1,"text":"result"}]
    }}});
    let version = store.save("main", 0, &page, Some("trace-page")).unwrap();
    let selection = serde_json::from_value(json!({"nodes":["table","note1"],"edges":[],"anchors":[
        {"nodeId":"table","revision":digest,"selector":{"kind":"table-range","firstRow":1,"lastRow":2,"firstColumn":2,"lastColumn":2,"firstValue":"forged"}},
        {"nodeId":"note1","selector":{"kind":"trace-range","start":0,"end":1,"rows":["forged"]}}
    ]})).unwrap();
    let result = create(
        &store,
        &fx.host,
        A,
        "main",
        version,
        "range-trace",
        selection,
    )
    .unwrap();
    let refs = result["refs"].as_array().unwrap();
    let table = refs.iter().find(|r| r["nodeId"] == "table").unwrap();
    assert_eq!(table["anchors"][0]["firstValue"], "line one\nline two");
    assert_eq!(table["anchors"][0]["lastValue"], "3");
    let trace = refs.iter().find(|r| r["nodeId"] == "note1").unwrap();
    assert_eq!(trace["anchors"][0]["rows"][0]["messageId"], "m1");
    assert_eq!(trace["anchors"][0]["rows"][1]["text"], "result");
}
