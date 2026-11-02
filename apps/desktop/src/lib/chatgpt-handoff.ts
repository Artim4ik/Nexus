import type { TaskRecord } from '@nexus/shared'

/**
 * Safe advisory handoff to the user's ChatGPT browser account.
 * Not a CLI subagent and not programmatic ChatGPT conversation creation.
 * Deliberately excludes cwd, local file paths, task prompts, logs, diffs and tokens.
 */
export function buildChatGptAdvisoryBrief(
  task: Pick<TaskRecord, 'title' | 'role' | 'acceptanceCriteria'>,
): string {
  const criteria = task.acceptanceCriteria.slice(0, 10).map(item => `- ${item.slice(0, 240)}`).join('\n')
  return [
    'I am opening a manual advisory ChatGPT conversation for a NEXUS task.',
    'You do NOT have access to my local NEXUS, repository, files, or executing CLI agents.',
    'Do not claim you ran commands, edited files, saw screenshots, or launched any agents.',
    '',
    `Task: ${task.title.slice(0, 240)}`,
    `Role: ${task.role}`,
    criteria ? `Acceptance criteria:\n${criteria}` : '',
    '',
    'Help me reason about this task. Ask for any required source or evidence.',
    'I will decide what to copy back into NEXUS. Do not claim task completion.',
  ].filter(Boolean).join('\n')
}
