//! Observable workflow signals from user prompts, independent of model access.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Workflow {
    pub prompted_sessions: u64,
    pub signals: Vec<WorkflowSignal>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowSignal {
    pub kind: String,
    pub sessions: u64,
    pub examples: Vec<String>,
}

const SIGNALS: [(&str, &[&str]); 7] = [
    (
        "context",
        &[
            "read the handover",
            "read the handoff",
            "get familiar",
            "read the spec",
            "read the prd",
            "project context",
            "architecture document",
        ],
    ),
    (
        "explore",
        &[
            "trade offs",
            "recommend and why",
            "compare options",
            "evaluate options",
            "discuss before",
            "alternative approaches",
            "what already exists",
        ],
    ),
    (
        "prototype",
        &[
            "prototype",
            "proof of concept",
            "clickable demo",
            "mockup",
            "build a demo",
        ],
    ),
    (
        "delegate",
        &[
            "subagent",
            "subagents",
            "delegate",
            "hand off to",
            "assign to codex",
            "assign to claude",
            "coordinate the agents",
        ],
    ),
    (
        "review",
        &[
            "review the",
            "code review",
            "design review",
            "run tests",
            "run the tests",
            "end to end",
            "regression test",
            "test it",
            "verify the",
        ],
    ),
    (
        "release",
        &[
            "draft pr",
            "pull request",
            "push the branch",
            "git push",
            "deploy to",
            "merge it",
            "merge the",
            "ship it",
        ],
    ),
    (
        "reuse",
        &[
            "document what we learned",
            "update agents md",
            "update claude md",
            "capture the lessons",
            "create a skill",
            "reusable workflow",
            "write a runbook",
            "record the decision",
        ],
    ),
];

impl Workflow {
    pub(super) fn new() -> Self {
        Self {
            prompted_sessions: 0,
            signals: SIGNALS
                .iter()
                .map(|(kind, _)| *kind)
                .chain(["prototype_then_review", "review_then_release"])
                .map(|kind| WorkflowSignal {
                    kind: kind.into(),
                    sessions: 0,
                    examples: Vec::new(),
                })
                .collect(),
        }
    }

    pub(super) fn observe(&mut self, id: &str, prompts: &[&str]) {
        if prompts.is_empty() {
            return;
        }
        self.prompted_sessions += 1;
        let mut matched = [false; SIGNALS.len() + 2];
        for prompt in prompts {
            let normalized = prompt
                .to_lowercase()
                .replace(|ch: char| !ch.is_alphanumeric(), " ");
            let words = format!(
                " {} ",
                normalized.split_whitespace().collect::<Vec<_>>().join(" ")
            );
            let hits = SIGNALS.map(|(_, phrases)| {
                phrases.iter().any(|phrase| {
                    words.match_indices(phrase).any(|(start, text)| {
                        start > 0
                            && words.as_bytes()[start - 1] == b' '
                            && words.as_bytes().get(start + text.len()) == Some(&b' ')
                    })
                })
            });
            let [_, _, _, _, review, release, _] = hits;
            let [_, _, prototyped, _, reviewed, _, _, _, _] = matched;
            // Require a later turn so a single instruction doesn't imply an observed sequence.
            matched[7] |= prototyped && review;
            matched[8] |= reviewed && release;
            for (seen, hit) in matched.iter_mut().zip(hits) {
                *seen |= hit;
            }
        }
        for (signal, seen) in self.signals.iter_mut().zip(matched) {
            if seen {
                signal.sessions += 1;
                if signal.examples.len() < 2 {
                    signal.examples.push(id.to_owned());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workflow_counts_sessions_and_requires_separate_turns_for_sequences() {
        let mut workflow = Workflow::new();
        workflow.observe(
            "a",
            &[
                "Get familiar with the project",
                "Prototype it",
                "Please review the prototype",
                "Open a draft PR",
            ],
        );
        workflow.observe(
            "b",
            &[
                "Prototype, review the result and open a draft PR",
                "Mergeable?",
            ],
        );
        workflow.observe("c", &[]);
        let count = |kind| {
            workflow
                .signals
                .iter()
                .find(|row| row.kind == kind)
                .unwrap()
                .sessions
        };
        assert_eq!(workflow.prompted_sessions, 2);
        assert_eq!(count("prototype"), 2);
        assert_eq!(count("prototype_then_review"), 1);
        assert_eq!(count("review_then_release"), 1);
        assert_eq!(workflow.signals[7].examples, ["a"]);
    }
}
