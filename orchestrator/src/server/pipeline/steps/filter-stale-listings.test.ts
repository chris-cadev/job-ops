import { createJob } from "@shared/testing/factories";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { filterStaleListingsStep } from "./filter-stale-listings";

vi.mock("@infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@server/repositories/jobs", () => ({
  getAllJobs: vi.fn(),
  updateJob: vi.fn(),
}));

vi.mock("@server/repositories/settings", () => ({
  setSetting: vi.fn(),
}));

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function freshOverrides(days = 2) {
  return { discoveredAt: daysAgo(days), deadline: null };
}

describe("filterStaleListingsStep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("skips jobs with a past deadline or discovered more than 30 days ago", async () => {
    const jobsRepo = await import("@server/repositories/jobs");
    const settingsRepo = await import("@server/repositories/settings");

    vi.mocked(jobsRepo.getAllJobs).mockResolvedValue([
      createJob({
        id: "past-deadline",
        status: "ready",
        ...freshOverrides(),
        deadline: daysAgo(1),
      }),
      createJob({
        id: "old",
        status: "discovered",
        discoveredAt: daysAgo(31),
      }),
      createJob({ id: "fresh", status: "ready", ...freshOverrides(5) }),
    ]);
    vi.mocked(jobsRepo.updateJob).mockImplementation(async (id) =>
      createJob({ id }),
    );
    vi.mocked(settingsRepo.setSetting).mockResolvedValue(undefined);

    const result = await filterStaleListingsStep({ pipelineRunId: "run-1" });

    expect(result).toMatchObject({ checked: 3, skipped: 2 });
    expect(jobsRepo.getAllJobs).toHaveBeenCalledWith(["discovered", "ready"]);
    expect(jobsRepo.updateJob).toHaveBeenCalledTimes(2);
    expect(jobsRepo.updateJob).toHaveBeenCalledWith(
      "past-deadline",
      expect.objectContaining({
        status: "skipped",
        suitabilityReason: expect.stringContaining("off-target"),
      }),
    );
    expect(jobsRepo.updateJob).toHaveBeenCalledWith(
      "old",
      expect.objectContaining({ status: "skipped" }),
    );
    expect(settingsRepo.setSetting).toHaveBeenCalledWith(
      "staleListingsFilterState",
      expect.stringContaining("run-1"),
    );
  });

  it("keeps fresh jobs and ignores invalid dates", async () => {
    const jobsRepo = await import("@server/repositories/jobs");
    const settingsRepo = await import("@server/repositories/settings");

    vi.mocked(jobsRepo.getAllJobs).mockResolvedValue([
      createJob({
        id: "fresh",
        status: "ready",
        ...freshOverrides(),
        deadline: new Date(Date.now() + 86400000).toISOString(),
      }),
      createJob({
        id: "invalid-deadline",
        status: "discovered",
        ...freshOverrides(),
        deadline: "not-a-date",
      }),
    ]);
    vi.mocked(settingsRepo.setSetting).mockResolvedValue(undefined);

    const result = await filterStaleListingsStep();

    expect(result).toMatchObject({ checked: 2, skipped: 0 });
    expect(jobsRepo.updateJob).not.toHaveBeenCalled();
  });

  it("honors cancellation", async () => {
    const jobsRepo = await import("@server/repositories/jobs");
    const settingsRepo = await import("@server/repositories/settings");

    vi.mocked(jobsRepo.getAllJobs).mockResolvedValue([
      createJob({
        id: "stale-1",
        status: "ready",
        ...freshOverrides(),
        deadline: daysAgo(1),
      }),
      createJob({
        id: "stale-2",
        status: "ready",
        ...freshOverrides(),
        deadline: daysAgo(1),
      }),
    ]);
    vi.mocked(jobsRepo.updateJob).mockImplementation(async (id) =>
      createJob({ id }),
    );
    vi.mocked(settingsRepo.setSetting).mockResolvedValue(undefined);

    let checked = 0;
    const result = await filterStaleListingsStep({
      shouldCancel: () => ++checked > 1,
    });

    expect(result).toMatchObject({ checked: 2, skipped: 1 });
    expect(jobsRepo.updateJob).toHaveBeenCalledTimes(1);
  });
});
