use std::cmp::Ordering;

use crate::contract::{TelemetrySnapshot, ThreadSnapshot};
use crate::math::parse_timestamp_ms;
use crate::sqlite::ThreadRow;

const MIN_TRUNCATED_PREFIX_CHARS: usize = 4;

/// Query inputs collected from a tracked T3 Code composer pane and its OS window.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ComposerMatchQuery<'a> {
    /// Thread title parsed from the composer UIA element (`Message <Thread Title>` -> `<Thread Title>`).
    pub composer_title: &'a str,
    /// Optional OS window title (`<project> / <Thread Title>`).
    pub window_title: Option<&'a str>,
    /// Optional explicit project name hint. Overrides the `<project>` half of `window_title` when non-empty.
    pub project_name: Option<&'a str>,
}

impl<'a> ComposerMatchQuery<'a> {
    #[must_use]
    pub const fn new(composer_title: &'a str) -> Self {
        Self {
            composer_title,
            window_title: None,
            project_name: None,
        }
    }

    #[must_use]
    pub const fn with_window_title(mut self, window_title: Option<&'a str>) -> Self {
        self.window_title = window_title;
        self
    }

    #[must_use]
    pub const fn with_project_name(mut self, project_name: Option<&'a str>) -> Self {
        self.project_name = project_name;
        self
    }
}

/// Strength of a thread title match.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum MatchConfidence {
    /// Exact trimmed string match on thread title.
    Exact,
    /// Case- and whitespace-normalized exact match on thread title.
    CaseInsensitive,
    /// Prefix match for UIA-truncated titles ending in `…` or `...`.
    TruncatedPrefix,
}

/// Matched thread along with match quality metadata.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ThreadMatch<'a> {
    pub thread: &'a ThreadSnapshot,
    pub confidence: MatchConfidence,
    pub disambiguated_by_project: bool,
}

/// Splits a T3 Code OS window title (`<project> / <Thread Title>`) into `(project, title)`.
#[must_use]
pub fn parse_window_title(window_title: &str) -> (Option<&str>, Option<&str>) {
    let Some((project, title)) = window_title.split_once(" / ") else {
        return (None, None);
    };
    let project = project.trim();
    let title = title.trim();
    (
        (!project.is_empty()).then_some(project),
        (!title.is_empty()).then_some(title),
    )
}

fn normalize_text(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn extract_truncated_prefix(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let prefix = trimmed
        .strip_suffix('…')
        .or_else(|| trimmed.strip_suffix("..."))?
        .trim();
    if prefix.chars().count() < MIN_TRUNCATED_PREFIX_CHARS {
        return None;
    }
    Some(normalize_text(prefix))
}

fn project_matches(thread_project: Option<&str>, hint: &str) -> bool {
    let Some(project) = thread_project else {
        return false;
    };
    normalize_text(project) == normalize_text(hint)
}

trait MatchCandidate {
    fn title(&self) -> &str;
    fn project_name(&self) -> Option<&str>;
    fn updated_at(&self) -> Option<&str>;
}

impl MatchCandidate for ThreadSnapshot {
    fn title(&self) -> &str {
        &self.title
    }

    fn project_name(&self) -> Option<&str> {
        self.project_name.as_deref()
    }

    fn updated_at(&self) -> Option<&str> {
        self.updated_at.as_deref()
    }
}

impl MatchCandidate for ThreadRow {
    fn title(&self) -> &str {
        &self.title
    }

    fn project_name(&self) -> Option<&str> {
        self.project_name.as_deref()
    }

    fn updated_at(&self) -> Option<&str> {
        self.updated_at.as_deref()
    }
}

fn compare_recency<T: MatchCandidate>(a: &T, b: &T) -> Ordering {
    let ma = parse_timestamp_ms(a.updated_at());
    let mb = parse_timestamp_ms(b.updated_at());
    match (ma, mb) {
        (Some(ta), Some(tb)) => ta.cmp(&tb),
        (Some(_), None) => Ordering::Greater,
        (None, Some(_)) => Ordering::Less,
        (None, None) => a.updated_at().cmp(&b.updated_at()),
    }
}

fn pick_best_candidate<'a, T: MatchCandidate>(
    candidates: &[(usize, &'a T)],
    project_hint: Option<&str>,
    confidence: MatchConfidence,
) -> Option<(&'a T, MatchConfidence, bool)> {
    if candidates.is_empty() {
        return None;
    }

    let mut disambiguated_by_project = false;
    let pool: Vec<(usize, &'a T)> = if let Some(hint) = project_hint {
        let by_project: Vec<(usize, &'a T)> = candidates
            .iter()
            .copied()
            .filter(|(_, t)| project_matches(t.project_name(), hint))
            .collect();
        if by_project.is_empty() {
            candidates.to_vec()
        } else {
            if candidates.len() > 1 && by_project.len() < candidates.len() {
                disambiguated_by_project = true;
            }
            by_project
        }
    } else {
        candidates.to_vec()
    };

    // Pick the most recently updated candidate; break ties by earliest slice index
    // (preserving SQLite's `ORDER BY updated_at DESC` ordering).
    let best = pool
        .into_iter()
        .max_by(|(idx_a, a), (idx_b, b)| compare_recency(*a, *b).then_with(|| idx_b.cmp(idx_a)))?;

    Some((best.1, confidence, disambiguated_by_project))
}

fn match_candidate<'a, T: MatchCandidate>(
    items: &'a [T],
    query: &ComposerMatchQuery<'_>,
) -> Option<(&'a T, MatchConfidence, bool)> {
    let (window_project, window_title_part) =
        query.window_title.map_or((None, None), parse_window_title);

    let target_title = {
        let primary = query.composer_title.trim();
        if primary.is_empty() {
            window_title_part?
        } else {
            primary
        }
    };

    let project_hint = query
        .project_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(window_project);

    // Tier 1: exact trimmed title match
    let exact: Vec<(usize, &'a T)> = items
        .iter()
        .enumerate()
        .filter(|(_, t)| t.title().trim() == target_title)
        .collect();
    if !exact.is_empty() {
        return pick_best_candidate(&exact, project_hint, MatchConfidence::Exact);
    }

    // Tier 2: case- and whitespace-insensitive exact match
    let normalized_target = normalize_text(target_title);
    let case_insensitive: Vec<(usize, &'a T)> = items
        .iter()
        .enumerate()
        .filter(|(_, t)| normalize_text(t.title()) == normalized_target)
        .collect();
    if !case_insensitive.is_empty() {
        return pick_best_candidate(
            &case_insensitive,
            project_hint,
            MatchConfidence::CaseInsensitive,
        );
    }

    // Tier 3: UIA-truncated title prefix (`Some very long title…`)
    if let Some(prefix) = extract_truncated_prefix(target_title) {
        let prefixed: Vec<(usize, &'a T)> = items
            .iter()
            .enumerate()
            .filter(|(_, t)| normalize_text(t.title()).starts_with(&prefix))
            .collect();
        if !prefixed.is_empty() {
            return pick_best_candidate(&prefixed, project_hint, MatchConfidence::TruncatedPrefix);
        }
    }

    None
}

/// Matches a tracked composer query against a slice of `ThreadSnapshot`s.
///
/// Strategy:
/// 1. Exact trimmed title match (case-sensitive).
/// 2. Case- and whitespace-normalized exact title match.
/// 3. Truncated prefix match (when UIA title ends in `…` or `...`).
///
/// When duplicate titles exist, narrows by project name if a hint is available
/// (from `project_name` or `<project> / <Thread Title>`), then selects the most
/// recently updated matching thread.
#[must_use]
pub fn match_thread<'a>(
    threads: &'a [ThreadSnapshot],
    query: &ComposerMatchQuery<'_>,
) -> Option<ThreadMatch<'a>> {
    let (thread, confidence, disambiguated_by_project) = match_candidate(threads, query)?;
    Some(ThreadMatch {
        thread,
        confidence,
        disambiguated_by_project,
    })
}

/// Matches a tracked composer query against lightweight SQLite `ThreadRow`s using the exact same
/// 3-tier matching, project disambiguation, and recency rules as [`match_thread`].
#[must_use]
pub fn match_thread_row<'a>(
    rows: &'a [ThreadRow],
    query: &ComposerMatchQuery<'_>,
) -> Option<&'a ThreadRow> {
    match_candidate(rows, query).map(|(row, _, _)| row)
}

/// Convenience wrapper matching a composer query against a `TelemetrySnapshot`.
#[must_use]
pub fn match_thread_snapshot<'a>(
    snapshot: &'a TelemetrySnapshot,
    query: &ComposerMatchQuery<'_>,
) -> Option<&'a ThreadSnapshot> {
    match_thread(&snapshot.threads, query).map(|m| m.thread)
}

/// Resolves a batch of visible split-pane composer queries against a single `TelemetrySnapshot`.
#[must_use]
pub fn match_composers<'a>(
    snapshot: &'a TelemetrySnapshot,
    queries: &[ComposerMatchQuery<'_>],
) -> Vec<Option<ThreadMatch<'a>>> {
    queries
        .iter()
        .map(|query| match_thread(&snapshot.threads, query))
        .collect()
}

impl TelemetrySnapshot {
    /// Resolves a tracked composer pane against the threads in this snapshot.
    #[must_use]
    pub fn match_composer(&self, query: &ComposerMatchQuery<'_>) -> Option<ThreadMatch<'_>> {
        match_thread(&self.threads, query)
    }
}

#[cfg(test)]
mod tests {
    use crate::contract::{AgentMetrics, AgentRole, UsageSource};

    use super::*;

    fn mk_thread(
        id: &str,
        title: &str,
        project_name: Option<&str>,
        updated_at: Option<&str>,
    ) -> ThreadSnapshot {
        ThreadSnapshot {
            thread_id: id.to_string(),
            title: title.to_string(),
            project_name: project_name.map(str::to_string),
            provider: "claudeAgent".to_string(),
            updated_at: updated_at.map(str::to_string),
            parent: AgentMetrics {
                id: id.to_string(),
                role: AgentRole::Parent,
                title: title.to_string(),
                provider: "claudeAgent".to_string(),
                model: None,
                status: "idle".to_string(),
                origin: None,
                context: None,
                cumulative: None,
                source: UsageSource::Unavailable,
                started_at: None,
                completed_at: None,
                updated_at: updated_at.map(str::to_string),
            },
            subagents: Vec::new(),
            totals: None,
            active_agent_count: 0,
            total_agent_count: 1,
            smart_cache: None,
        }
    }

    #[test]
    fn parses_project_and_title_from_window_title() {
        assert_eq!(
            parse_window_title("ContextHUD / Phase 2 Telemetry"),
            (Some("ContextHUD"), Some("Phase 2 Telemetry"))
        );
        assert_eq!(parse_window_title("T3 Code"), (None, None));
        assert_eq!(
            parse_window_title("ContextHUD /   "),
            (Some("ContextHUD"), None)
        );
    }

    #[test]
    fn disambiguates_duplicate_titles_by_project_then_recency() {
        let threads = vec![
            mk_thread(
                "th-other-newest",
                "Release Prep",
                Some("LearnShell"),
                Some("2026-12-09T12:00:00Z"),
            ),
            mk_thread(
                "th-ctx-older",
                "Release Prep",
                Some("ContextHUD"),
                Some("2026-12-09T10:00:00Z"),
            ),
            mk_thread(
                "th-ctx-newer",
                "Release Prep",
                Some("ContextHUD"),
                Some("2026-12-09T11:00:00Z"),
            ),
        ];

        let query = ComposerMatchQuery::new("Release Prep")
            .with_window_title(Some("ContextHUD / Release Prep"));
        let matched = match_thread(&threads, &query).expect("matched");
        assert_eq!(matched.thread.thread_id, "th-ctx-newer");
        assert_eq!(matched.confidence, MatchConfidence::Exact);
        assert!(matched.disambiguated_by_project);

        // Without window/project hint, falls back to the globally most recently updated thread.
        let fallback =
            match_thread(&threads, &ComposerMatchQuery::new("Release Prep")).expect("matched");
        assert_eq!(fallback.thread.thread_id, "th-other-newest");
        assert!(!fallback.disambiguated_by_project);
    }

    #[test]
    fn supports_split_pane_cross_project_matches_without_rejecting_sole_exact_title() {
        let threads = vec![
            mk_thread(
                "th-left",
                "Lead Coordinator",
                Some("ContextHUD"),
                Some("2026-12-09T10:00:00Z"),
            ),
            mk_thread(
                "th-right",
                "Builder 2A",
                Some("OtherRepo"),
                Some("2026-12-09T10:05:00Z"),
            ),
        ];
        let snap = TelemetrySnapshot {
            threads,
            captured_at_ms: 0,
            sqlite_available: true,
        };

        // Window title reflects focused left pane ("ContextHUD / Lead Coordinator"),
        // yet right pane in split view ("Builder 2A") still resolves cleanly.
        let results = match_composers(
            &snap,
            &[
                ComposerMatchQuery::new("Lead Coordinator")
                    .with_window_title(Some("ContextHUD / Lead Coordinator")),
                ComposerMatchQuery::new("Builder 2A")
                    .with_window_title(Some("ContextHUD / Lead Coordinator")),
            ],
        );
        assert_eq!(results[0].expect("left").thread.thread_id, "th-left");
        assert_eq!(results[1].expect("right").thread.thread_id, "th-right");
    }

    #[test]
    fn falls_back_to_window_title_and_handles_truncated_uia_titles() {
        let threads = vec![mk_thread(
            "th-long",
            "Implement standalone Rust telemetry crate with full SQLite parity",
            Some("ContextHUD"),
            Some("2026-12-09T10:00:00Z"),
        )];

        let from_window = match_thread(
            &threads,
            &ComposerMatchQuery::new("").with_window_title(Some(
                "ContextHUD / Implement standalone Rust telemetry crate with full SQLite parity",
            )),
        )
        .expect("window fallback");
        assert_eq!(from_window.thread.thread_id, "th-long");
        assert_eq!(from_window.confidence, MatchConfidence::Exact);

        let truncated = match_thread(
            &threads,
            &ComposerMatchQuery::new("Implement standalone Rust telemetry…"),
        )
        .expect("truncated prefix");
        assert_eq!(truncated.thread.thread_id, "th-long");
        assert_eq!(truncated.confidence, MatchConfidence::TruncatedPrefix);
    }
}
