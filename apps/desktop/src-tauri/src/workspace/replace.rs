//! Compute a replacement against the exact UTF-8 snapshot supplied by the
//! editor. Ripgrep owns every match span, including Unicode word boundaries.
use crate::{
    app::limits::MAX_WORKSPACE_FILE_EDIT_BYTES,
    command_execution::{bounded_command_error, execution_request},
    workspace_search::{rg_match_command, RgMatchOptions},
};
use anyhow::{ensure, Context, Result};
use gyro_core::CancellationToken;
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    io::{Seek, Write},
    time::Duration,
};

const MAX_MATCH_OUTPUT: usize = 8 * 1024 * 1024;
const TOO_LARGE: &str =
    "Replacement exceeds the editor file limit. Narrow the search or shorten the replacement.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplaceRequest {
    content: String,
    query: String,
    replacement: String,
    regex: bool,
    case_sensitive: bool,
    whole_word: bool,
}

#[derive(Serialize)]
pub(crate) struct ReplacePreview {
    content: String,
    occurrences: usize,
}

#[tauri::command]
pub(crate) async fn preview_workspace_search_replace(
    request: ReplaceRequest,
) -> Result<ReplacePreview, String> {
    tauri::async_runtime::spawn_blocking(move || preview(request).map_err(|e| format!("{e:#}")))
        .await
        .map_err(|e| format!("Replacement preview failed: {e}"))?
}

enum Part<'a> {
    Text(Cow<'a, str>),
    Whole,
    Prefix,
    Suffix,
    Capture(usize),
}

struct Replacement<'a> {
    parts: Vec<Part<'a>>,
    capture_pattern: Option<regex::Regex>,
}

impl<'a> Replacement<'a> {
    fn parse(request: &'a ReplaceRequest) -> Result<Self> {
        let mut rest = request.replacement.as_str();
        let mut plan = Self {
            parts: Vec::new(),
            capture_pattern: None,
        };
        if !request.regex || !rest.contains('$') {
            plan.push(Part::Text(rest.into()));
            return Ok(plan);
        }
        // Capture metadata distinguishes e.g. $12 from $1 followed by "2".
        // A replacement that only inserts text or the whole match needs no
        // second matcher, including patterns supported only by the installed rg.
        let has_reference = rest
            .as_bytes()
            .windows(2)
            .any(|pair| pair[0] == b'$' && (pair[1].is_ascii_digit() || pair[1] == b'<'));
        let pattern = if has_reference {
            let body = if request.whole_word {
                format!(r"\b{{start-half}}(?:{})\b{{end-half}}", request.query)
            } else {
                request.query.clone()
            };
            Some(regex::RegexBuilder::new(&body).case_insensitive(!request.case_sensitive)
                .crlf(true).build().context("Cannot verify capture groups. Simplify the expression or use $& to insert the whole match.")?)
        } else {
            None
        };
        let names: std::collections::HashMap<_, _> = pattern
            .iter()
            .flat_map(|regex| regex.capture_names().enumerate())
            .filter_map(|(index, name)| name.map(|name| (name, index)))
            .collect();
        let capture_count = pattern.as_ref().map_or(0, regex::Regex::captures_len);
        // A missing closing '>' should not rescan a megabyte-long replacement
        // for each subsequent '$<'.
        let last_close = rest.rfind('>').map(|idx| rest.len() - idx);
        while let Some((text, tail)) = rest.split_once('$') {
            ensure!(
                plan.parts.len() + 2 <= MAX_MATCH_OUTPUT / std::mem::size_of::<Part>(),
                "Too many replacement expansion tokens. Simplify the replacement."
            );
            if !text.is_empty() {
                plan.push(Part::Text(text.into()));
            }
            let mut consumed = 1;
            let part = match tail.as_bytes().first().copied() {
                Some(b'$') => Part::Text("$".into()),
                Some(b'&') => Part::Whole,
                Some(0x60) => Part::Prefix,
                Some(b'\'') => Part::Suffix,
                Some(b'<')
                    if !names.is_empty()
                        && last_close.is_some_and(|distance| distance <= tail.len()) =>
                {
                    let end = tail.find('>').unwrap();
                    consumed = end + 1;
                    names
                        .get(&tail[1..end])
                        .map_or(Part::Text("".into()), |index| Part::Capture(*index))
                }
                Some(first @ b'0'..=b'9') => {
                    let first = (first - b'0') as usize;
                    let both = tail
                        .as_bytes()
                        .get(1)
                        .filter(|b| b.is_ascii_digit())
                        .map(|b| 10 * first + (b - b'0') as usize)
                        .filter(|n| *n != 0 && *n < capture_count);
                    if let Some(index) = both {
                        consumed = 2;
                        Part::Capture(index)
                    } else if first != 0 && first < capture_count {
                        Part::Capture(first)
                    } else {
                        consumed = 0;
                        Part::Text("$".into())
                    }
                }
                _ => {
                    consumed = 0;
                    Part::Text("$".into())
                }
            };
            plan.push(part);
            rest = &tail[consumed..];
        }
        if !rest.is_empty() {
            plan.push(Part::Text(rest.into()));
        }
        if plan
            .parts
            .iter()
            .any(|part| matches!(part, Part::Capture(_)))
        {
            plan.capture_pattern = pattern;
        }
        Ok(plan)
    }

    fn push(&mut self, part: Part<'a>) {
        if let Part::Text(text) = &part {
            if text.is_empty() {
                return;
            }
            if let Some(Part::Text(previous)) = self.parts.last_mut() {
                previous.to_mut().push_str(text);
                return;
            }
        }
        self.parts.push(part);
    }
}

#[derive(Deserialize)]
struct Text {
    text: String,
}
#[derive(Deserialize)]
struct Hit {
    start: usize,
    end: usize,
}
#[derive(Deserialize)]
struct Line {
    absolute_offset: usize,
    lines: Text,
    submatches: Vec<Hit>,
}
#[derive(Deserialize)]
#[serde(tag = "type", content = "data")]
enum Record {
    #[serde(rename = "match")]
    Match(Line),
    #[serde(rename = "summary")]
    Summary(serde::de::IgnoredAny),
    #[serde(rename = "begin", alias = "end", alias = "context")]
    Other(serde::de::IgnoredAny),
}

fn native_matches(request: &ReplaceRequest) -> Result<Vec<Line>> {
    let mut cmd = rg_match_command(RgMatchOptions {
        use_regex: request.regex,
        ignore_case: !request.case_sensitive,
        whole_word: request.whole_word,
    });
    cmd.arg("--").arg(&request.query).arg("-");
    let mut execution = execution_request(&cmd);
    let mut stdin = tempfile::tempfile()?;
    stdin.write_all(request.content.as_bytes())?;
    stdin.rewind()?;
    execution.timeout = Duration::from_secs(30);
    execution.max_total_output_bytes = MAX_MATCH_OUTPUT;
    execution.max_stdout_chars = MAX_MATCH_OUTPUT;
    execution.max_stderr_chars = 32 * 1024;
    let output = gyro_core::execution::run_command_with_stdin(
        execution,
        CancellationToken::default(),
        Some(stdin),
        |_| {},
    )?;
    if output.exit_code() == Some(1) {
        return Ok(Vec::new());
    }
    if !output.succeeded() || output.stdout_truncated {
        return Err(bounded_command_error("Replacement preview", &output))
            .context("Could not verify every match. Check the expression or narrow the search");
    }
    let mut lines = Vec::new();
    let mut complete = false;
    for record in output.stdout.lines() {
        match serde_json::from_str(record).context("Cannot read ripgrep match data")? {
            Record::Match(line) => lines.push(line),
            Record::Summary(_) => complete = true,
            Record::Other(_) => {}
        }
    }
    ensure!(
        complete,
        "Ripgrep did not finish reporting matches. Retry the replacement."
    );
    Ok(lines)
}

fn preview(request: ReplaceRequest) -> Result<ReplacePreview> {
    ensure!(
        request.content.len() <= MAX_WORKSPACE_FILE_EDIT_BYTES
            && request.replacement.len() <= MAX_WORKSPACE_FILE_EDIT_BYTES,
        TOO_LARGE
    );
    ensure!(
        !request.query.is_empty() && request.query.len() <= 64 * 1024,
        "Use a nonempty search expression up to 64 KiB long."
    );
    ensure!(
        !request.query.contains('\0')
            && !request.content.contains('\0')
            && !request.replacement.contains('\0'),
        "Replacement requires text without NUL bytes."
    );
    let plan = Replacement::parse(&request)?;
    let lines = native_matches(&request)?;
    let count = lines
        .iter()
        .map(|line| line.submatches.len())
        .sum::<usize>();
    if count == 0 {
        return Ok(ReplacePreview {
            content: request.content,
            occurrences: 0,
        });
    }
    ensure!(
        count.saturating_mul(plan.parts.len()) <= MAX_MATCH_OUTPUT,
        "Too many replacement expansions. Narrow the search or simplify the replacement."
    );
    let mut capture_locations = plan
        .capture_pattern
        .as_ref()
        .map(regex::Regex::capture_locations);
    // Ripgrep removes the UTF-8 BOM before reporting offsets.
    let bom = if request.content.starts_with('\u{feff}') {
        3
    } else {
        0
    };
    let mut content = String::new();
    let mut previous = 0;
    let mut occurrences = 0;
    let mut append = |value: &str| -> Result<()> {
        ensure!(
            value.len() <= MAX_WORKSPACE_FILE_EDIT_BYTES - content.len(),
            TOO_LARGE
        );
        content.push_str(value);
        Ok(())
    };
    for line in lines {
        let text = &line.lines.text;
        let offset = line.absolute_offset.saturating_add(bom);
        ensure!(request.content.get(offset..offset.saturating_add(text.len())) == Some(text), "Ripgrep's byte offsets differ from this file. Check the file encoding before replacing.");
        let body = text
            .strip_suffix("\r\n")
            .or_else(|| text.strip_suffix('\n'))
            .unwrap_or(text);
        for hit in line.submatches {
            let source = body
                .get(hit.start..hit.end)
                .context("Invalid match offsets in replacement preview")?;
            let start = offset + hit.start;
            let end = offset + hit.end;
            append(
                request
                    .content
                    .get(previous..start)
                    .context("Overlapping replacement matches")?,
            )?;
            if let (Some(pattern), Some(locations)) =
                (&plan.capture_pattern, &mut capture_locations)
            {
                let matched = pattern.captures_read_at(locations, body, hit.start);
                ensure!(matched.map(|m| (m.start(), m.end())) == Some((hit.start, hit.end)),
                    "Capture groups differ from ripgrep's match. Simplify the expression or use $& to insert the whole match.");
            }
            for part in &plan.parts {
                append(match part {
                    Part::Text(text) => text,
                    Part::Whole => source,
                    Part::Prefix => &body[..hit.start],
                    Part::Suffix => &body[hit.end..],
                    Part::Capture(index) => capture_locations
                        .as_ref()
                        .and_then(|loc| loc.get(*index))
                        .map_or("", |(a, b)| &body[a..b]),
                })?;
            }
            occurrences += 1;
            previous = end;
        }
    }
    append(&request.content[previous..])?;
    Ok(ReplacePreview {
        content,
        occurrences,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(content: &str, query: &str, replacement: &str) -> ReplaceRequest {
        ReplaceRequest {
            content: content.into(),
            query: query.into(),
            replacement: replacement.into(),
            regex: true,
            whole_word: false,
            case_sensitive: true,
        }
    }

    #[test]
    fn native_unicode_captures_keep_delimiters_and_both_line_endings() {
        let p = preview(request("café\r\n🦀\nŁódź", r"^(\w+)$", "$1tail ($&) $$")).unwrap();
        assert_eq!(p.content, "cafétail (café) $\r\n🦀\nŁódźtail (Łódź) $");
        assert_eq!(p.occurrences, 2);
    }

    #[test]
    fn literal_whole_word_observes_combining_marks_and_literal_replacements() {
        let mut r = request("Cat\u{301}\ncat!\r\ncat_1\nCAT", "cat", "$1 $&");
        r.regex = false;
        r.case_sensitive = false;
        r.whole_word = true;
        let p = preview(r).unwrap();
        assert_eq!(p.content, "Cat\u{301}\n$1 $&!\r\ncat_1\n$1 $&");
        assert_eq!(p.occurrences, 2);
    }

    #[test]
    fn whole_word_capture_honors_the_same_alternative_as_ripgrep() {
        let mut r = request("ab a abc", "(a|ab)", "[$1]");
        r.whole_word = true;
        assert_eq!(preview(r).unwrap().content, "[ab] [a] abc");
    }

    #[test]
    fn exact_capture_references_follow_javascript_numbering_and_names() {
        let p = preview(request(
            "a ab",
            "(?<letter>a)(b)?",
            "$01:$12:$2:$9:$<letter>:$<missing>:$0",
        ))
        .unwrap();
        assert_eq!(p.content, "a:a2::$9:a::$0 a:a2:b:$9:a::$0");
        let p = preview(request("one x two\r\nx", "x", "$`[$&]$'")).unwrap();
        assert_eq!(p.content, "one one [x] two two\r\n[x]");
    }

    #[test]
    fn blank_lines_and_unterminated_eof_use_native_spans() {
        let p = preview(request("a\r\n\r\n\n", "^$", "empty")).unwrap();
        assert_eq!(p.content, "a\r\nempty\r\nempty\n");
        assert_eq!(p.occurrences, 2);
        assert_eq!(preview(request("abc", "zzz", "yy")).unwrap().content, "abc");
        assert!(preview(request("abc", "(", "yy")).is_err());
        assert_eq!(
            preview(request("\u{feff}start\nstart", "^start", "end"))
                .unwrap()
                .content,
            "\u{feff}end\nend"
        );
    }

    #[test]
    fn output_limit_stops_an_expanding_replacement() {
        let replacement = "x".repeat(MAX_WORKSPACE_FILE_EDIT_BYTES);
        assert!(preview(request("aa", "a", &replacement))
            .err()
            .unwrap()
            .to_string()
            .contains("file limit"));
    }
}
