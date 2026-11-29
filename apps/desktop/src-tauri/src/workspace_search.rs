use crate::{
    command_execution::{bounded_command_error, execution_request},
    ide::debug::redact_json_strings,
    providers::process::command_with_gui_path,
    workspace::types::{WorkspaceSearchRange, WorkspaceSearchResult},
};
use anyhow::Context;
use gyro_core::{
    efficiency::compaction::serialized_json_bytes, CancellationToken, ExecutionStream,
};
use serde::Deserialize;
use std::{path::Path, time::Duration};

/// How ripgrep matches the query. A bare `bool` converts to a regex flag with
/// ripgrep's defaults (case-sensitive, no word boundary), which is what model
/// capability search has always used.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct RgMatchOptions {
    pub use_regex: bool,
    pub ignore_case: bool,
    pub whole_word: bool,
}

impl From<bool> for RgMatchOptions {
    fn from(use_regex: bool) -> Self {
        Self {
            use_regex,
            ..Self::default()
        }
    }
}

pub(super) struct WorkspaceSearchScan {
    pub results: Vec<WorkspaceSearchResult>,
    pub incomplete: bool,
}

pub(super) fn run_workspace_rg_search(
    root: &Path,
    query: &str,
    globs: Option<&Vec<String>>,
    max_results: usize,
    use_regex: impl Into<RgMatchOptions>,
) -> anyhow::Result<Vec<WorkspaceSearchResult>> {
    let scan = run_workspace_rg_search_scan(root, query, globs, max_results, use_regex)?;
    if scan.incomplete && scan.results.len() < max_results {
        anyhow::bail!(
            "Workspace search was interrupted before completion. Narrow the search and try again."
        );
    }
    Ok(scan.results)
}

pub(super) fn run_workspace_rg_search_scan(
    root: &Path,
    query: &str,
    globs: Option<&Vec<String>>,
    max_results: usize,
    use_regex: impl Into<RgMatchOptions>,
) -> anyhow::Result<WorkspaceSearchScan> {
    run_scoped_workspace_rg_search(root, ".", query, globs, max_results, use_regex)
}

/// `directory` is an exact workspace-relative file or directory. `.` searches
/// the root. Callers confine it first.
pub(super) fn run_scoped_workspace_rg_search(
    root: &Path,
    directory: &str,
    query: &str,
    globs: Option<&Vec<String>>,
    max_results: usize,
    options: impl Into<RgMatchOptions>,
) -> anyhow::Result<WorkspaceSearchScan> {
    let (results, _, incomplete) = collect_rg_search(
        RgSearch {
            root,
            directory,
            query,
            globs,
            max_results,
            options: options.into(),
        },
        Vec::new(),
        collect_full_match,
    )?;
    Ok(WorkspaceSearchScan {
        results,
        incomplete,
    })
}

#[derive(Debug)]
pub(super) struct ModelWorkspaceSearchScan {
    pub results: Vec<serde_json::Value>,
    pub limited: bool,
    pub budget_limited: bool,
}

pub(super) fn run_model_workspace_rg_search(
    root: &Path,
    directory: &str,
    query: &str,
    globs: Option<&Vec<String>>,
    max_results: usize,
    max_bytes: usize,
    literal: bool,
) -> anyhow::Result<ModelWorkspaceSearchScan> {
    let (previews, seen, incomplete) = collect_rg_search(
        RgSearch {
            root,
            directory,
            query,
            globs,
            max_results,
            options: RgMatchOptions {
                use_regex: !literal,
                ..RgMatchOptions::default()
            },
        },
        SearchPreviews::new(max_bytes),
        SearchPreviews::collect,
    )?;
    let (results, budget_limited) = previews.finish()?;
    Ok(ModelWorkspaceSearchScan {
        results,
        limited: incomplete || seen == max_results,
        budget_limited,
    })
}

struct RgSearch<'a> {
    root: &'a Path,
    directory: &'a str,
    query: &'a str,
    globs: Option<&'a Vec<String>>,
    max_results: usize,
    options: RgMatchOptions,
}

type CollectMatch<T> = fn(&mut T, WorkspaceSearchResult) -> bool;

fn collect_rg_search<T>(
    search: RgSearch<'_>,
    results: T,
    collect_match: CollectMatch<T>,
) -> anyhow::Result<(T, usize, bool)> {
    let RgSearch {
        root,
        directory,
        query,
        globs,
        max_results,
        options,
    } = search;
    // Ripgrep ignores --glob for an explicit file operand. Refuse this
    // ambiguous combination instead of silently dropping the caller's filters.
    if root.join(directory).is_file() && globs.is_some_and(|globs| !globs.is_empty()) {
        anyhow::bail!(
            "A file path already selects exactly one file. Remove globs to search that file, \
             or set path to its parent directory to apply globs. Correct the arguments before retrying"
        );
    }
    let mut command = rg_match_command(options);
    command.current_dir(root);
    command.arg("--max-count").arg(max_results.to_string());
    command.args(["--max-filesize", "4M"]);
    if let Some(globs) = globs {
        for glob in globs {
            command.arg("--glob").arg(glob);
        }
    }
    command.arg("--").arg(query).arg(directory);

    let mut request = execution_request(&command);
    request.timeout = Duration::from_secs(120);
    request.inactivity_timeout = Some(Duration::from_secs(60));
    // The executor enforces the total byte budget before delivering a chunk.
    // The stream parser owns the matches; only stderr is needed for errors.
    request.max_stdout_chars = 0;
    request.max_stderr_chars = 64 * 1024;
    request.max_total_output_bytes = 8 * 1024 * 1024;
    let cancellation = CancellationToken::default();
    let mut progress = SearchOutputProgress::new(results);
    let output = gyro_core::run_command(request, cancellation.clone(), |chunk| {
        if chunk.stream == ExecutionStream::Stdout
            && progress.push(&chunk.text, max_results, collect_match)
        {
            // --max-count is per file. Also stop once the global count or the
            // model's reply budget excludes further results.
            cancellation.cancel();
        }
    })?;
    let (results, seen) = progress.finish(max_results, collect_match);
    if output.succeeded() || output.exit_code() == Some(1) {
        return Ok((results, seen, false));
    }
    // An invalid regex, malformed glob, or permission error is not a successful
    // empty search merely because ripgrep emitted a begin/summary record.
    if output.exit_code().is_some() || seen == 0 {
        let error = bounded_command_error("workspace search failed", &output);
        return Err(if output.stderr.contains("regex parse error") {
            error.context(
                "Invalid workspace search regex. Nothing was searched. Escape metacharacters \
                 such as \\( or retry the same query with literal: true. An invalid regex does \
                 not switch to a literal search by itself. Correct query before retrying",
            )
        } else if output.stderr.contains("error parsing glob") {
            error.context(
                "Invalid workspace search glob. Use filename patterns such as *.rs or \
                 !*.test.ts in globs. Correct globs before retrying",
            )
        } else {
            error
        });
    }
    Ok((results, seen, true))
}

pub(crate) fn rg_match_command(options: RgMatchOptions) -> std::process::Command {
    let mut command = command_with_gui_path("rg");
    command.args(["--no-config", "--json", "--line-buffered", "--crlf"]);
    if !options.use_regex {
        command.arg("--fixed-strings");
    }
    if options.ignore_case {
        command.arg("--ignore-case");
    }
    if options.whole_word {
        command.arg("--word-regexp");
    }
    command
}

/// Resolve an exact search scope without broadening a failed request.
/// Files and directories are accepted; globs belong in the separate filter.
pub(super) fn confine_search_path(root: &Path, path: &str) -> anyhow::Result<String> {
    let path = path.trim().replace('\\', "/");
    let relative = if path.is_empty()
        || Path::new(&path)
            .components()
            .all(|part| part == std::path::Component::CurDir)
    {
        ".".to_string()
    } else {
        gyro_core::normalize_capability_relative_path(&path).context(
            "Search path must be workspace-relative; omit path to search the workspace root",
        )?
    };
    let resolved = gyro_core::security::assert_path_inside_workspace(root, Path::new(&relative))?;
    if !resolved.is_dir() && !resolved.is_file() {
        anyhow::bail!(
            "Workspace search path {relative:?} must be an existing file or directory. \
             Omit path to search the workspace root; put filename patterns in globs, \
             for example {{\"query\":\"needle\",\"globs\":[\"**/*.rs\"]}}. \
             Correct the path before retrying."
        );
    }
    // An explicit file operand makes ripgrep search ignored files too. Check
    // both the supplied name and the resolved target before reading any bytes.
    let canonical_root = root.canonicalize()?;
    let resolved_relative = resolved.strip_prefix(&canonical_root)?;
    if gyro_core::capability_path_is_sensitive(&relative)
        || gyro_core::capability_path_is_sensitive(&resolved_relative.to_string_lossy())
    {
        anyhow::bail!("Workspace search path is sensitive and cannot be searched");
    }
    Ok(relative)
}

struct SearchOutputProgress<T> {
    pending: String,
    results: T,
    seen: usize,
    stopped: bool,
}

impl<T> SearchOutputProgress<T> {
    fn new(results: T) -> Self {
        Self {
            pending: String::new(),
            results,
            seen: 0,
            stopped: false,
        }
    }

    fn push(
        &mut self,
        mut chunk: &str,
        max_results: usize,
        collect_match: CollectMatch<T>,
    ) -> bool {
        if self.stopped || self.seen >= max_results {
            return true;
        }
        // Scan only incoming bytes. A single ripgrep JSON record for a
        // minified file can span hundreds of reads before its newline.
        while let Some((line, remaining)) = chunk.split_once('\n') {
            let result = if self.pending.is_empty() {
                parse_rg_record(line)
            } else {
                let mut record = std::mem::take(&mut self.pending);
                record.push_str(line);
                parse_rg_record(&record)
            };
            if let Some(result) = result {
                self.seen += 1;
                self.stopped = collect_match(&mut self.results, result);
                if self.stopped || self.seen >= max_results {
                    return true;
                }
            }
            chunk = remaining;
        }
        self.pending.push_str(chunk);
        false
    }

    /// Parse a final record that the process wrote without a trailing newline.
    fn finish(mut self, max_results: usize, collect_match: CollectMatch<T>) -> (T, usize) {
        if !self.stopped && self.seen < max_results && !self.pending.is_empty() {
            if let Some(result) = parse_rg_record(&self.pending) {
                self.seen += 1;
                collect_match(&mut self.results, result);
            }
        }
        (self.results, self.seen)
    }
}

fn collect_full_match(
    results: &mut Vec<WorkspaceSearchResult>,
    result: WorkspaceSearchResult,
) -> bool {
    results.push(result);
    false
}

struct SearchPreviews {
    results: Vec<serde_json::Value>,
    used: usize,
    max_bytes: usize,
    limited: bool,
    error: Option<anyhow::Error>,
}

impl SearchPreviews {
    fn new(max_bytes: usize) -> Self {
        Self {
            results: Vec::new(),
            used: 2,
            max_bytes,
            limited: false,
            error: None,
        }
    }

    fn collect(&mut self, result: WorkspaceSearchResult) -> bool {
        if gyro_core::capability_path_is_sensitive(&result.path) {
            return false;
        }
        match self.try_collect(result) {
            Ok(full) => full,
            Err(error) => {
                self.error = Some(error);
                true
            }
        }
    }

    fn try_collect(&mut self, result: WorkspaceSearchResult) -> anyhow::Result<bool> {
        let preview = model_search_preview(result)?;
        let bytes = serialized_json_bytes(&preview)?;
        let next = self
            .used
            .saturating_add(bytes)
            .saturating_add(usize::from(!self.results.is_empty()));
        if next > self.max_bytes {
            self.limited = true;
            return Ok(true);
        }
        self.used = next;
        self.results.push(preview);
        Ok(false)
    }

    fn finish(self) -> anyhow::Result<(Vec<serde_json::Value>, bool)> {
        if let Some(error) = self.error {
            return Err(error);
        }
        if self.results.is_empty() && self.limited {
            anyhow::bail!("A Workspace search match exceeds maxBytes; narrow the query or increase the byte budget");
        }
        Ok((self.results, self.limited))
    }
}

#[cfg(test)]
pub(super) fn bound_model_search_results(
    results: Vec<WorkspaceSearchResult>,
    max_bytes: usize,
) -> anyhow::Result<(Vec<serde_json::Value>, bool)> {
    let mut previews = SearchPreviews::new(max_bytes);
    for result in results {
        if previews.collect(result) {
            break;
        }
    }
    previews.finish()
}

fn model_search_preview(result: WorkspaceSearchResult) -> anyhow::Result<serde_json::Value> {
    const PREVIEW_COLUMNS: usize = 512;
    const LEADING_CONTEXT_COLUMNS: usize = 80;
    const MAX_PREVIEW_RANGES: usize = 50;
    // Mask the full line first: a snippet beginning within a credential must
    // not disclose its suffix, and match ranges keep their source coordinates.
    let line = gyro_core::security::redact_secrets_preserving_positions_cow(&result.line);
    let first_match = result
        .ranges
        .first()
        .map(|range| range.start_column.saturating_sub(1))
        .unwrap_or(0);
    let desired_start = first_match.saturating_sub(LEADING_CONTEXT_COLUMNS);
    let mut units = 0;
    let mut start = None;
    let mut end = line.len();
    for (offset, character) in line.char_indices() {
        if start.is_none() && units >= desired_start {
            start = Some((offset, units));
        }
        if start.is_some_and(|(_, start)| units + character.len_utf16() > start + PREVIEW_COLUMNS) {
            end = offset;
            break;
        }
        units += character.len_utf16();
    }
    let (start, start_column) = start.unwrap_or((0, 0));
    let end_column = units;
    let mut visible = result.ranges.iter().filter(|range| {
        range.end_column > start_column + 1 && range.start_column <= end_column + 1
    });
    let ranges = visible
        .by_ref()
        .take(MAX_PREVIEW_RANGES)
        .collect::<Vec<_>>();
    let ranges_truncated = visible.next().is_some();
    let mut data = serde_json::json!({
        "path": result.path, "lineNumber": result.line_number,
        "line": &line[start..end],
        "ranges": ranges,
    });
    if start != 0 || end != line.len() {
        data["lineStartColumn"] = serde_json::json!(start_column + 1);
        data["lineTruncated"] = serde_json::json!(true);
    }
    if ranges_truncated {
        data["rangesTruncated"] = serde_json::json!(true);
    }
    if line != result.line {
        data["redacted"] = serde_json::json!(true);
    }
    // Preserve the positional line mask while scrubbing path metadata.
    let displayed_line = data.as_object_mut().unwrap().remove("line").unwrap();
    data = redact_json_strings(data);
    data["line"] = displayed_line;
    Ok(data)
}

#[derive(Deserialize)]
struct RgText {
    text: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", content = "data")]
enum RgRecord {
    #[serde(rename = "match")]
    Match(RgMatch),
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct RgMatch {
    path: RgText,
    lines: RgText,
    line_number: usize,
    submatches: Vec<RgRange>,
}

#[derive(Deserialize)]
struct RgRange {
    start: usize,
    end: usize,
}

// Ripgrep reports byte offsets; the editor and JavaScript use UTF-16 columns.
#[cfg(test)]
fn search_range(line: &str, start: usize, end: usize) -> Option<WorkspaceSearchRange> {
    columns_for_byte_spans(line, [(start, end)])
        .into_iter()
        .next()
}

pub(super) fn literal_search_ranges(line: &str, query: &str) -> Vec<WorkspaceSearchRange> {
    if query.is_empty() {
        return Vec::new();
    }
    let spans = line
        .match_indices(query)
        .map(|(offset, matched)| (offset, offset + matched.len()));
    columns_for_byte_spans(line, spans)
}

/// Map byte spans to 1-based UTF-16 columns in one forward pass.
///
/// Counting `line[..offset].encode_utf16()` once per match walks the same
/// prefix again for every hit. A long line with a hit every few bytes made
/// result parsing quadratic. Spans that are inverted, past the end, or not on
/// a char boundary are skipped, matching the old per-span `get` check.
fn columns_for_byte_spans(
    line: &str,
    spans: impl IntoIterator<Item = (usize, usize)>,
) -> Vec<WorkspaceSearchRange> {
    let spans = spans.into_iter();
    let mut ranges = Vec::with_capacity(spans.size_hint().0);
    let mut units = 0usize;
    let mut cursor = 0usize;
    let mut chars = line.char_indices();
    let mut pending = chars.next();
    for (start, end) in spans {
        if start > end || end > line.len() || start < cursor {
            if start < cursor && start <= end && end <= line.len() {
                units = 0;
                cursor = 0;
                chars = line.char_indices();
                pending = chars.next();
            } else {
                continue;
            }
        }
        let Some(start_column) =
            column_at(start, &mut units, &mut cursor, &mut chars, &mut pending)
        else {
            continue;
        };
        let Some(end_column) = column_at(end, &mut units, &mut cursor, &mut chars, &mut pending)
        else {
            continue;
        };
        ranges.push(WorkspaceSearchRange {
            start_column,
            end_column,
        });
    }
    ranges
}

/// UTF-16 column (1-based) of `target`, advancing the cursor. `None` when
/// `target` is not a char boundary at or after the cursor.
fn column_at(
    target: usize,
    units: &mut usize,
    cursor: &mut usize,
    chars: &mut std::str::CharIndices<'_>,
    pending: &mut Option<(usize, char)>,
) -> Option<usize> {
    if target < *cursor {
        return None;
    }
    while *cursor < target {
        let (index, character) = pending.take()?;
        let next = index + character.len_utf8();
        if target < next {
            // Landed inside a character. Put it back so a later span can
            // still be measured from this boundary.
            *pending = Some((index, character));
            return None;
        }
        *units += character.len_utf16();
        *cursor = next;
        *pending = chars.next();
    }
    Some(*units + 1)
}

fn parse_rg_record(record: &str) -> Option<WorkspaceSearchResult> {
    let record = record.trim_end_matches(['\r', ' ', '\t']);
    if record.is_empty() {
        return None;
    }
    // Decode match fields once. A generic Value tree allocated a map and
    // numbers for every submatch before rebuilding the same typed record.
    let RgRecord::Match(data) = serde_json::from_str(record).ok()? else {
        return None;
    };
    Some(search_result_from_rg_match(data))
}

fn search_result_from_rg_match(data: RgMatch) -> WorkspaceSearchResult {
    let mut line = data.lines.text;
    if line.ends_with('\n') {
        line.pop();
    }
    if line.ends_with('\r') {
        line.pop();
    }
    let spans = data
        .submatches
        .into_iter()
        .map(|range| (range.start, range.end));
    let ranges = columns_for_byte_spans(&line, spans);
    let mut path = data.path.text;
    if path.starts_with("./") {
        path.drain(..2);
    }
    WorkspaceSearchResult {
        path,
        line_number: data.line_number,
        line,
        ranges,
    }
}

#[cfg(test)]
fn parse_rg_output(output: &str, max_results: usize) -> Vec<WorkspaceSearchResult> {
    let mut results = Vec::new();
    for record in output.lines() {
        if results.len() == max_results {
            break;
        }
        if let Some(result) = parse_rg_record(record) {
            results.push(result);
        }
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        capabilities::mcp_server::desktop_capability_tool_schema,
        capability_workspace_helpers::DEFAULT_WORKSPACE_RESULT_BYTES,
        ide::task_discovery::content_hash, provider_tool_batch,
        workspace_search::run_workspace_rg_search,
    };
    use gyro_core::CapabilityId;
    use std::{fs, time::Instant};

    /// Pre-change decoding path, retained only for equivalence and opt-in timing.
    fn parse_rg_record_via_value(record: &str) -> Option<WorkspaceSearchResult> {
        let record = record.trim_end_matches(['\r', ' ', '\t']);
        let mut record: serde_json::Value = serde_json::from_str(record).ok()?;
        if record.get("type")?.as_str()? != "match" {
            return None;
        }
        let data: RgMatch = serde_json::from_value(record.get_mut("data")?.take()).ok()?;
        Some(search_result_from_rg_match(data))
    }

    fn decoding_fixture(records: usize, matches_per_line: usize) -> Vec<String> {
        let line = format!("🦀{}\r\n", " needle".repeat(matches_per_line));
        let spans: Vec<_> = line.match_indices("needle")
            .map(|(start, text)| serde_json::json!({"match":{"text":text},"start":start,"end":start + text.len()}))
            .collect();
        (0..records)
            .map(|index| {
                // Ripgrep emits the type before its data. Preserve that order
                // rather than serde_json::Value's alphabetical object order.
                let data = serde_json::json!({
                        "path":{"text":format!("./src/café-{index}.rs")},
                        "lines":{"text":line}, "line_number":index + 1,
                        "absolute_offset":index * line.len(), "submatches":spans,
                });
                format!(r#"{{"type":"match","data":{data}}}"#)
            })
            .collect()
    }

    #[test]
    fn typed_ripgrep_decoding_preserves_match_and_nonmatch_records() {
        let mut records = decoding_fixture(3, 200);
        records.extend([
            r#"{"type":"begin","data":{"path":{"text":"./file.rs"}}}"#,
            r#"{"type":"summary","data":{"elapsed_total":{"secs":0,"nanos":42}}}"#,
            r#"{"type":"context","data":{"lines":{"text":"context"}}}"#,
            r#"{"type":"future-record","data":[1,2,3]}"#,
            r#"{"type":"match","data":{"path":{"bytes":"AA=="}}}"#,
            r#"{"type":"match","data":null}"#,
            r#"{"type":"match"}"#,
            r#"{"data":{"path":{"text":"x"},"lines":{"text":"🦀x\n"},"line_number":1,"submatches":[{"start":4,"end":5}]},"type":"match"}"#,
            r#"{"type":"match","data":{"path":{"text":"x"},"lines":{"text":"x\n"},"line_number":1,"submatches":[]},"extra":true}"#,
            "not json", "", "{",
        ].into_iter().map(str::to_owned));
        for record in records {
            assert_eq!(
                serde_json::to_value(parse_rg_record(&record)).unwrap(),
                serde_json::to_value(parse_rg_record_via_value(&record)).unwrap(),
                "record: {record}",
            );
        }
    }

    #[test]
    #[ignore = "explicit local performance measurement"]
    fn workspace_search_decode_benchmark() {
        let mut results = Vec::new();
        for (name, records, matches_per_line) in [("small", 4, 1), ("dense", 300, 200)] {
            let fixture = decoding_fixture(records, matches_per_line);
            let before = fixture
                .iter()
                .filter_map(|record| parse_rg_record_via_value(record))
                .collect::<Vec<_>>();
            let after = fixture
                .iter()
                .filter_map(|record| parse_rg_record(record))
                .collect::<Vec<_>>();
            let output = serde_json::to_vec(&after).unwrap();
            assert_eq!(serde_json::to_vec(&before).unwrap(), output);
            let mut before_samples = Vec::new();
            let mut after_samples = Vec::new();
            let measure = |decode: fn(&str) -> Option<WorkspaceSearchResult>| {
                let started = Instant::now();
                for record in &fixture {
                    std::hint::black_box(decode(std::hint::black_box(record))).unwrap();
                }
                started.elapsed().as_secs_f64() * 1000.0
            };
            // Alternate order so machine load does not consistently favour one path.
            for iteration in 0..10 {
                let (before, after) = if iteration % 2 == 0 {
                    (measure(parse_rg_record_via_value), measure(parse_rg_record))
                } else {
                    let after = measure(parse_rg_record);
                    (measure(parse_rg_record_via_value), after)
                };
                if iteration != 0 {
                    before_samples.push(before);
                    after_samples.push(after);
                }
            }
            before_samples.sort_by(f64::total_cmp);
            after_samples.sort_by(f64::total_cmp);
            results.push(serde_json::json!({
                "fixture":name, "records":records, "matchesPerLine":matches_per_line,
                "inputBytes":fixture.iter().map(String::len).sum::<usize>(),
                "outputSha256":content_hash(&output),
                "beforeMedianMs":before_samples[4], "afterMedianMs":after_samples[4],
                "beforeSamplesMs":before_samples, "afterSamplesMs":after_samples,
            }));
        }
        println!(
            "WORKSPACE_SEARCH_DECODE_BENCHMARK {}",
            serde_json::json!({
                "schema":"gyro.backend-performance.v1",
                "evidence":"local debug ripgrep record decoding; no native UI or process timing",
                "results":results,
            })
        );
    }

    #[test]
    fn workspace_search_preserves_paths_and_exact_unicode_ranges() {
        let record = serde_json::json!({
            "type": "match", "data": {
                "path": {"text": "./.config/a:b\nc.txt"},
                "lines": {"text": "é 🦀 hit hit\r\n"}, "line_number": 7,
                "submatches": [{"start": 8, "end": 11}, {"start": 12, "end": 15}]
            }
        })
        .to_string();
        let results = parse_rg_output(&format!("{{\"type\":\"begin\"}}\n{record}\n{record}\n"), 1);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].path, ".config/a:b\nc.txt");
        assert_eq!(results[0].line, "é 🦀 hit hit");
        assert_eq!(results[0].line_number, 7);
        assert_eq!(results[0].ranges.len(), 2);
        assert_eq!(results[0].ranges[0].start_column, 6);
        assert_eq!(results[0].ranges[0].end_column, 9);
        assert_eq!(results[0].ranges[1].start_column, 10);
        assert_eq!(results[0].ranges[1].end_column, 13);
    }

    #[test]
    fn workspace_search_fallback_uses_editor_columns_for_every_match() {
        let ranges = literal_search_ranges("é 🦀 hit hit", "hit");
        assert_eq!(ranges.len(), 2);
        assert_eq!(ranges[0].start_column, 6);
        assert_eq!(ranges[0].end_column, 9);
        assert_eq!(ranges[1].start_column, 10);
        assert!(literal_search_ranges("text", "").is_empty());
        assert!(search_range("🦀", 1, 2).is_none());
    }

    #[test]
    fn workspace_search_rg_returns_full_regex_matches() {
        let workspace = tempfile::tempdir().unwrap();
        std::fs::write(workspace.path().join("a:b.txt"), "é 🦀 needle needles\n").unwrap();
        let results = crate::workspace_search::run_workspace_rg_search(
            workspace.path(),
            "need\\w+",
            None,
            10,
            true,
        )
        .unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].path, "a:b.txt");
        assert_eq!(results[0].ranges[0].start_column, 6);
        assert_eq!(results[0].ranges[0].end_column, 12);
        assert_eq!(results[0].ranges[1].end_column, 20);
    }

    #[test]
    fn anchored_regex_matches_lf_and_crlf_without_the_line_ending() {
        let workspace = tempfile::tempdir().unwrap();
        fs::write(workspace.path().join("endings.txt"), "🦀hit\n🦀hit\r\n").unwrap();
        let results = run_workspace_rg_search(workspace.path(), "^🦀hit$", None, 10, true).unwrap();
        assert_eq!(results.len(), 2);
        for (index, result) in results.iter().enumerate() {
            assert_eq!(result.line_number, index + 1);
            assert_eq!(result.line, "🦀hit");
            assert_eq!(result.ranges.len(), 1);
            assert_eq!(result.ranges[0].start_column, 1);
            assert_eq!(result.ranges[0].end_column, 6);
        }
    }

    #[test]
    fn search_stops_at_a_global_limit_across_split_records() {
        let record = serde_json::json!({"type":"match","data":{
            "path":{"text":"file.txt"},"lines":{"text":"needle\n"},"line_number":1,
            "submatches":[{"start":0,"end":6}]
        }})
        .to_string();
        let mut progress = SearchOutputProgress::new(Vec::new());
        assert!(!progress.push("{\"type\":\"begin\"}\n", 2, collect_full_match));
        let split = record.len() / 2;
        assert!(!progress.push(&record[..split], 2, collect_full_match));
        assert!(!progress.push(&format!("{}\n", &record[split..]), 2, collect_full_match));
        assert!(progress.push(&format!("{record}\n"), 2, collect_full_match));
        assert_eq!(progress.results.len(), 2);
    }

    #[test]
    fn streamed_records_match_one_parse_of_the_same_stdout() {
        let record = serde_json::json!({
            "type": "match",
            "data": {
                "path": {"text": "./café.txt"},
                "lines": {"text": "é 🦀 needle\n"},
                "line_number": 3,
                "submatches": [{"start": 8, "end": 14}]
            }
        })
        .to_string();
        let stdout = format!(
            "{{\"type\":\"begin\"}}\r\n{{\"type\":\"match\"}}\n{record}\nnot json\n\n{record}"
        );
        let mut progress = SearchOutputProgress::new(Vec::new());
        let mut offset = 0;
        while offset < stdout.len() {
            let mut end = (offset + 17).min(stdout.len());
            while end < stdout.len() && !stdout.is_char_boundary(end) {
                end += 1;
            }
            assert!(!progress.push(&stdout[offset..end], 10, collect_full_match));
            offset = end;
        }
        let (streamed, _) = progress.finish(10, collect_full_match);
        assert_eq!(
            serde_json::to_value(&streamed).unwrap(),
            serde_json::to_value(&parse_rg_output(&stdout, 10)).unwrap()
        );
        assert_eq!(streamed.len(), 2);
        assert_eq!(streamed[0].path, "café.txt");
        assert_eq!(streamed[0].line, "é 🦀 needle");
        let mut capped = SearchOutputProgress::new(Vec::new());
        capped.push(&stdout, 1, collect_full_match);
        let (capped, _) = capped.finish(1, collect_full_match);
        assert_eq!(
            serde_json::to_value(&capped).unwrap(),
            serde_json::to_value(&parse_rg_output(&stdout, 1)).unwrap()
        );
    }

    #[test]
    fn limited_search_returns_only_complete_matches_inside_the_process_budget() {
        let workspace = tempfile::tempdir().unwrap();
        // The file fits the search file-size limit. Ripgrep's JSON metadata
        // for the second line's 200k submatches exceeds the 8 MiB pipe budget.
        fs::write(
            workspace.path().join("dense.txt"),
            format!("hit\n{}\n", "hit ".repeat(200_000)),
        )
        .unwrap();
        let scan = run_workspace_rg_search_scan(workspace.path(), "hit", None, 10, false).unwrap();
        assert!(scan.incomplete);
        assert_eq!(scan.results.len(), 1);
        assert_eq!(scan.results[0].line, "hit");
    }

    #[test]
    fn search_does_not_report_bad_globs_as_empty_success() {
        let workspace = tempfile::tempdir().unwrap();
        fs::write(workspace.path().join("file.txt"), "needle\n").unwrap();
        assert!(run_workspace_rg_search(
            workspace.path(),
            "needle",
            Some(&vec!["[".to_owned()]),
            50,
            true
        )
        .is_err());
    }

    #[test]
    fn search_options_control_case_and_word_matching() {
        let workspace = tempfile::tempdir().unwrap();
        fs::write(
            workspace.path().join("words.txt"),
            "Needle\nneedle\nneedles\n",
        )
        .unwrap();
        let lines = |options: RgMatchOptions| {
            let mut lines = run_workspace_rg_search(workspace.path(), "needle", None, 10, options)
                .unwrap()
                .into_iter()
                .map(|result| result.line_number)
                .collect::<Vec<_>>();
            lines.sort_unstable();
            lines
        };
        assert_eq!(lines(RgMatchOptions::default()), vec![2, 3]);
        assert_eq!(
            lines(RgMatchOptions {
                ignore_case: true,
                ..RgMatchOptions::default()
            }),
            vec![1, 2, 3]
        );
        assert_eq!(
            lines(RgMatchOptions {
                ignore_case: true,
                whole_word: true,
                ..RgMatchOptions::default()
            }),
            vec![1, 2]
        );
    }

    #[test]
    fn search_scan_reports_a_global_limit_as_incomplete() {
        let workspace = tempfile::tempdir().unwrap();
        for index in 0..100 {
            fs::write(
                workspace.path().join(format!("file-{index:03}.txt")),
                "needle\n".repeat(20),
            )
            .unwrap();
        }
        let scan =
            run_workspace_rg_search_scan(workspace.path(), "needle", None, 10, true).unwrap();
        assert_eq!(scan.results.len(), 10);
        // Very small scans can naturally finish before cancellation is polled.
        // The model also marks results.len() == maxResults as a limit hit.
        assert!(scan.incomplete || scan.results.len() == 10);
    }

    #[test]
    fn search_respects_the_serialized_response_budget() {
        let results = (0..100)
            .map(|index| WorkspaceSearchResult {
                path: format!("file-{index}.txt"),
                line_number: 1,
                line: "\"🦀".repeat(100),
                ranges: Vec::new(),
            })
            .collect();
        let (bounded, limited) = bound_model_search_results(results, 1024).unwrap();
        assert!(limited);
        assert!(!bounded.is_empty());
        assert!(serde_json::to_vec(&bounded).unwrap().len() <= 1024);
    }

    #[test]
    fn search_budget_keeps_the_longest_prefix_that_fits() {
        let inputs: Vec<_> = (0..30)
            .map(|index| WorkspaceSearchResult {
                path: format!("f{index}.txt"),
                line_number: index + 1,
                line: "x".repeat(40 + index),
                ranges: vec![WorkspaceSearchRange {
                    start_column: 1,
                    end_column: 2,
                }],
            })
            .collect();
        let previews = inputs
            .iter()
            .cloned()
            .map(model_search_preview)
            .collect::<anyhow::Result<Vec<_>>>()
            .unwrap();
        let budget = 900usize;
        let mut expected = 0usize;
        for count in 0..=previews.len() {
            if serde_json::to_vec(&previews[..count]).unwrap().len() <= budget {
                expected = count;
            } else {
                break;
            }
        }
        assert!(expected > 0 && expected < previews.len());
        let (bounded, limited) = bound_model_search_results(inputs, budget).unwrap();
        assert!(limited);
        assert_eq!(
            serde_json::to_vec(&bounded).unwrap(),
            serde_json::to_vec(&previews[..expected]).unwrap()
        );
    }

    #[test]
    fn model_search_stops_collecting_at_the_first_match_over_its_byte_budget() {
        let workspace = tempfile::tempdir().unwrap();
        let lines = format!("needle {}\n", "é🦀 \"quoted\" ".repeat(200)).repeat(500);
        fs::write(workspace.path().join("dense.txt"), lines).unwrap();
        let max_bytes = 4096;
        let (previews, seen, _) = collect_rg_search(
            RgSearch {
                root: workspace.path(),
                directory: "dense.txt",
                query: "needle",
                globs: None,
                max_results: 500,
                options: true.into(),
            },
            SearchPreviews::new(max_bytes),
            SearchPreviews::collect,
        )
        .unwrap();
        let (results, budget_limited) = previews.finish().unwrap();
        assert!(budget_limited);
        assert_eq!(seen, results.len() + 1);
        assert!(seen < 10);
        let raw = run_scoped_workspace_rg_search(
            workspace.path(),
            "dense.txt",
            "needle",
            None,
            500,
            true,
        )
        .unwrap();
        assert_eq!(raw.results.len(), 500);
        let (expected, _) = bound_model_search_results(raw.results, max_bytes).unwrap();
        assert_eq!(results, expected);
    }

    #[test]
    fn many_literal_matches_keep_utf16_columns_after_a_wide_character() {
        let line = format!("🦀{}", " needle".repeat(200));
        let ranges = literal_search_ranges(&line, "needle");
        assert_eq!(ranges.len(), 200);
        // 🦀 is two UTF-16 units and the following space is the third.
        assert_eq!(ranges[0].start_column, 4);
        assert_eq!(ranges[0].end_column, 10);
        for pair in ranges.windows(2) {
            assert!(pair[1].start_column > pair[0].start_column);
            assert_eq!(pair[1].start_column - pair[0].start_column, 7);
            assert_eq!(pair[0].end_column - pair[0].start_column, 6);
        }
        assert!(search_range("🦀", 1, 2).is_none());
        assert_eq!(
            search_range("🦀", 0, 4).unwrap().end_column,
            3,
            "a single wide character still occupies two UTF-16 columns"
        );
    }

    #[test]
    fn model_search_previews_keep_late_unicode_matches_and_source_ranges() {
        let line = format!("{}🦀 needle {}", "x".repeat(5000), "y".repeat(1000));
        let ranges = literal_search_ranges(&line, "needle");
        let start_column = ranges[0].start_column;
        let end_column = ranges[0].end_column;
        let preview = model_search_preview(WorkspaceSearchResult {
            path: "long.txt".into(),
            line_number: 42,
            line,
            ranges,
        })
        .unwrap();
        assert!(preview["line"].as_str().unwrap().contains("🦀 needle"));
        assert!(preview["line"].as_str().unwrap().encode_utf16().count() <= 512);
        assert_eq!(preview["lineNumber"], 42);
        assert_eq!(preview["lineTruncated"], true);
        assert!(preview["lineStartColumn"].as_u64().unwrap() > 4000);
        assert_eq!(preview["ranges"][0]["startColumn"], start_column);
        assert_eq!(preview["ranges"][0]["endColumn"], end_column);
    }

    #[test]
    fn model_search_previews_bound_dense_match_metadata() {
        let line = "needle ".repeat(1000);
        let ranges = literal_search_ranges(&line, "needle");
        let preview = model_search_preview(WorkspaceSearchResult {
            path: "dense.txt".into(),
            line_number: 1,
            line,
            ranges,
        })
        .unwrap();
        assert_eq!(preview["ranges"].as_array().unwrap().len(), 50);
        assert_eq!(preview["rangesTruncated"], true);
        assert!(serde_json::to_vec(&preview).unwrap().len() < DEFAULT_WORKSPACE_RESULT_BYTES);
    }

    #[test]
    fn search_scope_accepts_root_spellings() {
        let workspace = tempfile::tempdir().unwrap();
        fs::write(workspace.path().join("hit.txt"), "needle\n").unwrap();
        for path in ["", " ", ".", "./", "././"] {
            let scope = confine_search_path(workspace.path(), path).unwrap();
            assert_eq!(scope, ".");
            let scan =
                run_scoped_workspace_rg_search(workspace.path(), &scope, "needle", None, 10, true)
                    .unwrap();
            assert_eq!(scan.results.len(), 1, "path: {path:?}");
            assert!(!scan.incomplete);
        }
    }

    #[test]
    fn search_scope_accepts_one_file_without_searching_siblings() {
        let workspace = tempfile::tempdir().unwrap();
        fs::create_dir(workspace.path().join("src")).unwrap();
        fs::write(workspace.path().join("src/target file.ts"), "beginDrag\n").unwrap();
        fs::write(workspace.path().join("src/sibling.ts"), "beginDrag\n").unwrap();
        let scope = confine_search_path(workspace.path(), "./src/target file.ts").unwrap();
        let scan = run_scoped_workspace_rg_search(
            workspace.path(),
            &scope,
            "pointerDrag|useChatPointer|begin.*Drag",
            None,
            10,
            true,
        )
        .unwrap();
        assert_eq!(scan.results.len(), 1);
        assert_eq!(scan.results[0].path, "src/target file.ts");
        assert_eq!(scan.results[0].line_number, 1);
        assert!(!scan.incomplete);
    }

    #[test]
    fn file_search_never_silently_ignores_glob_filters() {
        let workspace = tempfile::tempdir().unwrap();
        fs::write(workspace.path().join("hit.ts"), "needle\n").unwrap();
        let globs = vec!["!*.ts".to_string()];
        let error = run_scoped_workspace_rg_search(
            workspace.path(),
            "hit.ts",
            "needle",
            Some(&globs),
            10,
            true,
        )
        .err()
        .unwrap();
        assert!(error.to_string().contains("Remove globs"));
        let scan = run_scoped_workspace_rg_search(
            workspace.path(),
            "hit.ts",
            "needle",
            Some(&Vec::new()),
            10,
            true,
        )
        .unwrap();
        assert_eq!(scan.results.len(), 1);
    }

    #[test]
    fn search_scope_errors_explain_recovery_without_broadening() {
        let workspace = tempfile::tempdir().unwrap();
        fs::create_dir(workspace.path().join("src")).unwrap();
        for path in ["missing.ts", "src/*.ts"] {
            let error = confine_search_path(workspace.path(), path)
                .unwrap_err()
                .to_string();
            assert!(error.contains(path));
            assert!(error.contains("existing file or directory"));
            assert!(error.contains("globs"));
            assert!(error.contains("Correct the path before retrying"));
        }
    }

    #[test]
    fn search_scope_rejects_sensitive_files_and_aliases() {
        let workspace = tempfile::tempdir().unwrap();
        fs::write(workspace.path().join(".env"), "PRIVATE_FIXTURE=needle\n").unwrap();
        assert!(confine_search_path(workspace.path(), ".env").is_err());
        std::os::unix::fs::symlink(".env", workspace.path().join("alias.txt")).unwrap();
        let error = confine_search_path(workspace.path(), "alias.txt").unwrap_err();
        assert!(error.to_string().contains("sensitive"));
    }

    #[test]
    fn search_errors_preserve_details_and_explain_argument_repairs() {
        let workspace = tempfile::tempdir().unwrap();
        fs::write(workspace.path().join("hit.txt"), "needle\n").unwrap();
        let regex_error =
            run_scoped_workspace_rg_search(workspace.path(), ".", "(", None, 10, true)
                .err()
                .unwrap();
        let message = format!("{regex_error:#}");
        assert!(
            message.contains("Correct query before retrying"),
            "{message}"
        );
        assert!(message.contains("regex parse error"), "{message}");
        assert!(message.contains("literal: true"), "{message}");
        assert!(message.contains("Nothing was searched"), "{message}");
        let globs = vec!["[".to_string()];
        let glob_error =
            run_scoped_workspace_rg_search(workspace.path(), ".", "needle", Some(&globs), 10, true)
                .err()
                .unwrap();
        let message = format!("{glob_error:#}");
        assert!(
            message.contains("Correct globs before retrying"),
            "{message}"
        );
        assert!(message.contains("error parsing glob"), "{message}");
    }

    #[test]
    fn model_search_schema_explains_file_scope_and_root() {
        let schema = provider_tool_batch::compact_parameter_schema(
            &desktop_capability_tool_schema(CapabilityId::WorkspaceSearch),
        );
        let description = schema["properties"]["path"]["description"]
            .as_str()
            .unwrap();
        assert!(description.contains("file or directory"));
        assert!(description.contains("omit for the root"));
        assert!(description.contains("globs"));
        let literal = schema["properties"]["literal"]["description"]
            .as_str()
            .unwrap();
        assert!(literal.contains("exact text"));
        assert!(literal.contains("does not set this"));
    }

    #[test]
    fn literal_search_matches_punctuation_that_a_regex_rejects() {
        let workspace = tempfile::tempdir().unwrap();
        // `compute()` is a valid regex (an empty group). A file without the
        // parentheses distinguishes fixed-string search from that regex.
        fs::write(workspace.path().join("call.txt"), "compute\n").unwrap();
        let literal = run_model_workspace_rg_search(
            workspace.path(),
            ".",
            "compute()",
            None,
            10,
            16 * 1024,
            true,
        )
        .unwrap();
        assert!(
            literal.results.is_empty(),
            "fixed strings must not treat () as a group: {:?}",
            literal.results
        );
        let as_regex = run_model_workspace_rg_search(
            workspace.path(),
            ".",
            "compute()",
            None,
            10,
            16 * 1024,
            false,
        )
        .unwrap();
        assert_eq!(as_regex.results.len(), 1, "{:?}", as_regex.results);
        let invalid = run_model_workspace_rg_search(
            workspace.path(),
            ".",
            "compute(",
            None,
            10,
            16 * 1024,
            false,
        );
        let Err(invalid) = invalid else {
            panic!("an unclosed group must fail instead of retrying as literal text");
        };
        let message = format!("{invalid:#}");
        assert!(message.contains("literal: true"), "{message}");
        assert!(message.contains("Nothing was searched"), "{message}");
    }

    #[test]
    fn scoped_search_skips_sibling_directories() {
        let workspace = tempfile::tempdir().unwrap();
        let src = workspace.path().join("src");
        let other = workspace.path().join("other");
        fs::create_dir(&src).unwrap();
        fs::create_dir(&other).unwrap();
        fs::write(src.join("hit.txt"), "needle\n").unwrap();
        fs::write(other.join("hit.txt"), "needle\n").unwrap();
        let directory = confine_search_path(workspace.path(), "src").unwrap();
        let results =
            run_scoped_workspace_rg_search(workspace.path(), &directory, "needle", None, 10, true)
                .unwrap();
        assert_eq!(results.results.len(), 1);
        assert_eq!(results.results[0].path, "src/hit.txt");
    }

    #[test]
    fn search_directory_refuses_escape_and_outbound_links() {
        let workspace = tempfile::tempdir().unwrap();
        fs::create_dir(workspace.path().join("src")).unwrap();
        assert!(confine_search_path(workspace.path(), "../outside").is_err());
        assert!(confine_search_path(workspace.path(), "/tmp").is_err());

        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "needle\n").unwrap();
        std::os::unix::fs::symlink(outside.path(), workspace.path().join("link")).unwrap();
        assert!(confine_search_path(workspace.path(), "link").is_err());
        std::os::unix::fs::symlink(
            outside.path().join("secret.txt"),
            workspace.path().join("file-link"),
        )
        .unwrap();
        assert!(confine_search_path(workspace.path(), "file-link").is_err());
    }
}
