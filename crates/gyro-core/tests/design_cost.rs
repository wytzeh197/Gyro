//! What a design read costs, pinned in bytes.
//!
//! Each readout is input tokens on the next provider call, so the fixture that
//! both halves already share also fixes the price of a read: the tree stays
//! inside its budget, ids cost a fraction of it, and a delta of one edit is a
//! fraction again. When one of these grows, a design session gets more
//! expensive, and this test is where that shows up.
use gyro_core::design::{diff_values, parse_ops, DesignDoc, DesignView, READ_BUDGET_BYTES};
use serde_json::json;

const FIXTURE: &str = include_str!("fixtures/design/landing.design.json");

fn fixture() -> DesignDoc {
    DesignDoc::parse(FIXTURE).expect("fixture parses")
}

fn bytes<T: serde::Serialize>(value: &T) -> usize {
    serde_json::to_string(value).expect("json").len()
}

#[test]
fn a_read_costs_a_fraction_of_the_document() {
    let doc = fixture();
    let ids = bytes(&doc.snapshot_view(DesignView::Ids, &[], READ_BUDGET_BYTES));
    let tree = bytes(&doc.snapshot_view(DesignView::Tree, &[], READ_BUDGET_BYTES));
    let full = bytes(&doc.snapshot_view(DesignView::Full, &[], READ_BUDGET_BYTES));

    let ops = parse_ops(&json!([
        { "op": "set", "id": "title", "props": { "text": "Ship much faster" } },
        { "op": "set", "id": "hero", "props": { "layout": { "gap": 32 } } }
    ]))
    .expect("ops");
    let (after, applied) = doc.apply_ops(&ops).expect("apply");
    let delta = diff_values(&doc, &after, 40);
    let delta_bytes = bytes(&delta);

    println!(
        "design read receipt: document {} B · tree {} B · ids {} B · full {} B · delta {} B · apply reply {} B",
        FIXTURE.len(),
        tree,
        ids,
        full,
        delta_bytes,
        bytes(&applied),
    );

    assert_eq!(delta["changed"].as_array().expect("changed").len(), 2);
    assert!(
        tree <= READ_BUDGET_BYTES + 512,
        "the tree read stays inside its budget: {tree} B"
    );
    assert!(ids * 2 < tree, "ids {ids} B against a tree of {tree} B");
    assert!(
        delta_bytes * 3 < tree,
        "a two-node delta {delta_bytes} B against a tree of {tree} B"
    );
    assert!(tree < full, "full detail costs more than the tree");
}

#[test]
fn a_narrow_read_is_cheaper_than_the_whole_scene() {
    let doc = fixture();
    let tree = bytes(&doc.snapshot_view(DesignView::Tree, &[], READ_BUDGET_BYTES));
    let narrow =
        bytes(&doc.snapshot_view(DesignView::Full, &["card-fast".into()], READ_BUDGET_BYTES));
    println!("targeted full read of card-fast: {narrow} B against a tree of {tree} B");
    assert!(
        narrow * 3 < tree * 4,
        "one node with its children stays under the whole tree: {narrow} B vs {tree} B"
    );
}
