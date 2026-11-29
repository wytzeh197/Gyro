//! Native boundaries for memory, review, workflows and optional device access.
pub(crate) mod advisor;
pub(crate) mod artifacts;
#[path = "code_reviews/mod.rs"]
pub(crate) mod code_reviews;
#[path = "project_memory/mod.rs"]
pub(crate) mod project_memory;
pub(crate) mod remote_access;
pub(crate) mod scope;
pub(crate) mod server_runs;
pub(crate) mod workflow_execution;
pub(crate) mod workflow_extraction;
pub(crate) mod workflows;
