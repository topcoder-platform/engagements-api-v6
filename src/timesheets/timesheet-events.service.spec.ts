import type { ConfigService } from "@nestjs/config";
import type { EventBusService } from "../integrations/event-bus.service";
import { TimesheetEventTopics } from "./timesheet-constants";
import type { TimesheetEmailService } from "./timesheet-email.service";
import {
  TimesheetEventsService,
  type TimesheetEventPayload,
} from "./timesheet-events.service";

describe("TimesheetEventsService", () => {
  const payload: TimesheetEventPayload = {
    engagementId: "engagement-1",
    engagementTitle: "Engagement",
    assignmentId: "assignment-1",
    memberId: "100",
    memberHandle: "member",
    actorUserId: "100",
    actorHandle: "member",
    actorRole: "member",
    entryIds: ["entry-1"],
    workDates: ["2026-12-01"],
    totalHours: "8.00",
    comment: null,
  };

  let calls: string[];
  let eventBusService: { postEvent: jest.Mock };
  let emails: { sendForEvent: jest.Mock };
  let config: Record<string, string | undefined>;
  let service: TimesheetEventsService;

  beforeEach(() => {
    calls = [];
    config = {};
    eventBusService = {
      postEvent: jest.fn((topic: string) => {
        calls.push(`bus:${topic}`);
        return Promise.resolve();
      }),
    };
    emails = {
      sendForEvent: jest.fn((topic: string) => {
        calls.push(`email:${topic}`);
        return Promise.resolve();
      }),
    };
    const configService = { get: jest.fn((key: string) => config[key]) };

    service = new TimesheetEventsService(
      eventBusService as unknown as EventBusService,
      emails as unknown as TimesheetEmailService,
      configService as unknown as ConfigService,
    );
  });

  it("sends the email without publishing the lifecycle topic by default", async () => {
    await service.emit(TimesheetEventTopics.Submitted, payload);

    expect(emails.sendForEvent).toHaveBeenCalledWith(
      TimesheetEventTopics.Submitted,
      payload,
    );
    expect(eventBusService.postEvent).not.toHaveBeenCalled();
  });

  it("does not publish the lifecycle topic unless the flag is exactly true", async () => {
    config.TIMESHEET_LIFECYCLE_EVENTS_ENABLED = "false";
    await service.emit(TimesheetEventTopics.Submitted, payload);

    config.TIMESHEET_LIFECYCLE_EVENTS_ENABLED = "yes";
    await service.emit(TimesheetEventTopics.Submitted, payload);

    expect(eventBusService.postEvent).not.toHaveBeenCalled();
  });

  it("sends the email before publishing the lifecycle topic when enabled", async () => {
    config.TIMESHEET_LIFECYCLE_EVENTS_ENABLED = " TRUE ";

    await service.emit(TimesheetEventTopics.Approved, payload);

    expect(calls).toEqual([
      `email:${TimesheetEventTopics.Approved}`,
      `bus:${TimesheetEventTopics.Approved}`,
    ]);
    expect(eventBusService.postEvent).toHaveBeenCalledWith(
      TimesheetEventTopics.Approved,
      payload,
    );
  });

  it("swallows a lifecycle publish failure", async () => {
    config.TIMESHEET_LIFECYCLE_EVENTS_ENABLED = "true";
    eventBusService.postEvent.mockRejectedValue(new Error("bus down"));

    await expect(
      service.emit(TimesheetEventTopics.Submitted, payload),
    ).resolves.toBeUndefined();
    expect(emails.sendForEvent).toHaveBeenCalledTimes(1);
  });

  it("swallows an email failure and still publishes the lifecycle topic when enabled", async () => {
    config.TIMESHEET_LIFECYCLE_EVENTS_ENABLED = "true";
    emails.sendForEvent.mockRejectedValue(new Error("email failed"));

    await expect(
      service.emit(TimesheetEventTopics.Submitted, payload),
    ).resolves.toBeUndefined();
    expect(eventBusService.postEvent).toHaveBeenCalledWith(
      TimesheetEventTopics.Submitted,
      payload,
    );
  });
});
