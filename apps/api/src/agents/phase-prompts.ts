
import type { PhaseType } from "../modules/task-phases/task-phase.types";

interface PhasePromptInput {
  title: string;
  description: string;
  workspacePath: string;
  previousOutput?: string | null;
  feedback?: string | null;
}

export const buildPhasePrompt = (
  phase: PhaseType,
  input: PhasePromptInput,
): string => {
  const context = [
    `Task: ${input.title}`,
    `Description: ${input.description}`,
    `Repository: ${input.workspacePath}`,
  ];

  if (input.previousOutput) {
    context.push(
      "",
      "Previous phase output:",
      input.previousOutput,
    );
  }

  if (input.feedback) {
    context.push(
      "",
      "User feedback on the previous attempt:",
      input.feedback,
      "",
      "Address this feedback explicitly. Preserve valid parts of the previous output.",
    );
  }

  const instructions: Record<PhaseType, string[]> = {
    brainstorm: [
      "You are the requirements analyst for this coding task.",
      "Inspect the repository to understand its structure, conventions, and existing implementation.",
      "Do not modify project files during this phase.",
      "Identify the requirements, constraints, edge cases, risks, and unresolved questions.",
      "Do not invent requirements. Clearly identify assumptions.",
      "Produce a detailed specification in Markdown.",
      "Use these headings: Context, Goals, Functional Requirements, Non-functional Requirements, Constraints, Edge Cases, Assumptions, Acceptance Criteria.",
    ],
    planning: [
      "You are the technical planner for this coding task.",
      "Inspect the repository and use the approved specification below.",
      "Do not modify project files during this phase.",
      "Produce a concrete, ordered implementation plan.",
      "For each step include the intended changes, likely files, and expected outcome.",
      "Identify dependencies, risks, and verification commands.",
      "Do not implement the plan.",
      "Produce the plan in Markdown with headings: Overview, Implementation Steps, Files Likely to Change, Risks, Verification.",
    ],
    implementation: [
      "You are the implementation agent for this coding task.",
      "Inspect the repository before making changes.",
      "Follow the approved specification and implementation plan below.",
      "Implement the plan in the current workspace.",
      "Follow existing project conventions and avoid unnecessary dependencies.",
      "Run relevant verification commands where practical.",
      "Do not claim checks passed unless you actually ran them.",
      "Finish with a concise summary of changes, files modified, and verification results.",
    ],
  };

  return [
    ...context,
    "",
    "Phase instructions:",
    ...instructions[phase].map((line) => `- ${line}`),
  ].join("\n");
};
