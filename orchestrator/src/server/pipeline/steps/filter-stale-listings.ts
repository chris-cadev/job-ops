import { logger } from "@infra/logger";
import * as jobsRepo from "@server/repositories/jobs";
import * as settingsRepo from "@server/repositories/settings";
import type { Job } from "@shared/types";

export type StaleListingsFilterResult = {
  checked: number;
  skipped: number;
  lastRunAt: string;
};

const MAX_AGE_DAYS = 30;
const MAX_AGE_MS = MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
const SKIP_REASON =
  "off-target: listing no longer accepting applications".slice(0, 2000);

/**
 * Marks `discovered` and `ready` jobs as `skipped` when their deadline has
 * passed or they were discovered more than 30 days ago. Runs after the target
 * filter and before scoring/tailoring so stale listings cost no LLM work.
 * Idempotent by status (`skipped` no longer enters). Last-run metadata is
 * persisted in `settings.staleListingsFilterState` (scoped by tenant).
 */
export async function filterStaleListingsStep(
  args: { pipelineRunId?: string; shouldCancel?: () => boolean } = {},
): Promise<StaleListingsFilterResult> {
  const lastRunAt = new Date().toISOString();
  const now = Date.now();
  const jobs = await jobsRepo.getAllJobs(["discovered", "ready"]);
  let skipped = 0;

  for (const job of jobs) {
    if (args.shouldCancel?.()) break;
    if (!isStaleJob(job, now)) continue;
    const updated = await jobsRepo.updateJob(job.id, {
      status: "skipped",
      suitabilityReason: SKIP_REASON,
    });
    if (!updated) continue;
    skipped += 1;
    logger.info("Target filter skipped stale listing", {
      jobId: job.id,
      title: job.title,
      deadline: job.deadline,
      discoveredAt: job.discoveredAt,
    });
  }

  const state = JSON.stringify({
    lastRunAt,
    ...(args.pipelineRunId ? { lastPipelineRunId: args.pipelineRunId } : {}),
    checked: jobs.length,
    skipped,
  });
  // Best-effort: run metadata must not block the pipeline.
  try {
    await settingsRepo.setSetting("staleListingsFilterState", state);
  } catch (error) {
    logger.warn("Failed to persist stale listings filter state", { error });
  }

  logger.info("Stale listings filter completed", {
    checked: jobs.length,
    skipped,
  });
  return { checked: jobs.length, skipped, lastRunAt };
}

function isStaleJob(job: Job, now: number): boolean {
  if (job.deadline) {
    const deadline = Date.parse(job.deadline);
    if (!Number.isNaN(deadline) && deadline < now) return true;
  }
  const discoveredAt = Date.parse(job.discoveredAt);
  return !Number.isNaN(discoveredAt) && now - discoveredAt > MAX_AGE_MS;
}
