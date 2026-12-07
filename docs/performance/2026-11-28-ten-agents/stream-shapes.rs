// Compiled separately so allocation counting cannot change runner timings.
include!("event.rs");

use gyro_core::provider_runtime::types::ProviderChatRequest;
use gyro_core::WorkspaceContextSnapshot;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::Arc;

struct Tracked;
static BYTES: AtomicIsize = AtomicIsize::new(0);
unsafe impl GlobalAlloc for Tracked {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let pointer = System.alloc(layout);
        if !pointer.is_null() {
            BYTES.fetch_add(layout.size() as isize, Ordering::Relaxed);
        }
        pointer
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        BYTES.fetch_sub(layout.size() as isize, Ordering::Relaxed);
        System.dealloc(pointer, layout)
    }
}
#[global_allocator]
static ALLOCATOR: Tracked = Tracked;

// These match the desktop run's binding for each request representation.
trait BindSnapshot {
    fn bind(snapshot: &Arc<WorkspaceContextSnapshot>) -> Self;
}
impl BindSnapshot for WorkspaceContextSnapshot {
    fn bind(snapshot: &Arc<WorkspaceContextSnapshot>) -> Self {
        snapshot.as_ref().clone()
    }
}
impl BindSnapshot for Arc<WorkspaceContextSnapshot> {
    fn bind(snapshot: &Arc<WorkspaceContextSnapshot>) -> Self {
        snapshot.clone()
    }
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("wire") {
        let frame = events::ProviderChatStreamEvent {
            session_id: "f52856d4-ab23-495d-9466-dac7f391d789".into(),
            turn_id: Some("ef6717e4-afd5-4ad2-9be4-daae281c20bd".into()),
            provider_id: "ollama".into(),
            model_id: Some("fixture-model".into()),
            event_id: "bb1f5958-9577-4fa8-ad6b-68683636073a".into(),
            sequence: 101,
            timeline: provider_timeline::TimelinePosition {
                timeline_order: 42,
                timeline_created_at: "2026-11-28T12:00:00.123Z".into(),
            },
            timeline_segments: None,
            activity_sequence: None,
            phase: "delta".into(),
            status: Some("running".into()),
            text_delta: Some("Streaming text.".into()),
            activity_id: None,
            activity_kind: None,
            activity_label: None,
            activity_detail: None,
            activity_note: None,
            additions: None,
            deletions: None,
            activity_status: None,
            message: None,
            error: None,
            recovery_kind: None,
            quiet_seconds: None,
        };
        println!("{}", serde_json::to_vec(&frame).unwrap().len());
        return;
    }
    let mut snapshot = WorkspaceContextSnapshot::empty("/workspace");
    snapshot.buffers = (0..12).map(|index| serde_json::json!({
        "path": format!("src/module-{index}.ts"), "dirty": true, "content": "a".repeat(8192),
    })).collect();
    snapshot.diagnostics = (0..20).map(|index| serde_json::json!({
        "path": format!("src/module-{index}.ts"), "message": "diagnostic", "severity": "warning", "line": index + 1,
    })).collect();
    let snapshot = Arc::new(snapshot);
    let context_bytes = serde_json::to_vec(&*snapshot).unwrap().len();
    let initial_bytes = BYTES.load(Ordering::Relaxed);
    let mut requests = Vec::new();
    for index in 0..10 {
        let mut request: ProviderChatRequest = serde_json::from_value(serde_json::json!({
            "sessionId": format!("s-{index}"), "providerId": "ollama", "message": "task",
            "modelId": "fixture", "suggestTitle": false,
        }))
        .unwrap();
        request.workspace_context = Some(BindSnapshot::bind(&snapshot));
        for _ in 0..3 {
            requests.push(request.clone());
        }
        requests.push(request);
    }
    std::hint::black_box(&requests);
    let bytes = BYTES.load(Ordering::Relaxed) - initial_bytes;
    assert_eq!(
        requests
            .iter()
            .map(|request| request.workspace_context.as_ref().unwrap().buffers.len())
            .sum::<usize>(),
        480
    );
    println!(
        "{}",
        serde_json::json!({"contextBytes": context_bytes, "tenSessionsHeapBytes": bytes})
    );
}
