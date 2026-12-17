/** Content pipeline, in order. Matches the CHECK constraint in migration 0001. */
export const PIPELINE = [
  'idea',
  'scripting',
  'script_review',
  'editing',
  'video_review',
  'approved',
  'scheduled',
  'published',
  'reported'
] as const

export type PipelineStatus = (typeof PIPELINE)[number]

export const PIPELINE_LABELS: Record<PipelineStatus, string> = {
  idea: 'Idea',
  scripting: 'Scripting',
  script_review: 'Script review',
  editing: 'Editing',
  video_review: 'Video review',
  approved: 'Approved',
  scheduled: 'Scheduled',
  published: 'Published',
  reported: 'Reported'
}

/** Statuses from which a post may be scheduled or published (the approval gate). */
export const POSTABLE: readonly PipelineStatus[] = ['approved', 'scheduled', 'published', 'reported']
