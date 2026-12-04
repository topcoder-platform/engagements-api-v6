import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventBusService } from "../integrations/event-bus.service";
import { TimesheetEmailService } from "./timesheet-email.service";

export interface TimesheetEventPayload {
  engagementId: string;
  engagementTitle: string;
  assignmentId: string;
  memberId: string;
  memberHandle: string;
  actorUserId: string;
  actorHandle?: string | null;
  actorRole: string;
  entryIds: string[];
  workDates: string[];
  totalHours: string;
  comment?: string | null;
}

/**
 * Turns on publishing the `engagement.timesheet.*` lifecycle topics. Off unless set to `true`: nothing
 * consumes them, and when the bus rejects one of them it can briefly stop accepting any publish,
 * including the emails of the next timesheet action.
 */
const LIFECYCLE_EVENTS_ENABLED_KEY = "TIMESHEET_LIFECYCLE_EVENTS_ENABLED";

@Injectable()
export class TimesheetEventsService {
  private readonly logger = new Logger(TimesheetEventsService.name);

  constructor(
    private readonly eventBusService: EventBusService,
    private readonly emails: TimesheetEmailService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Sends the email that goes with a timesheet lifecycle event, then emits the event itself when
   * lifecycle events are enabled.
   *
   * The emails go first because they are what people rely on: if the bus rejects the lifecycle event,
   * the emails for the same action have already been published.
   *
   * Never throws: a bus or email failure is logged and swallowed. The workflow mutation has already
   * committed by the time this runs, and losing a notification is not a reason to fail a member's
   * submission or a manager's approval.
   */
  async emit(topic: string, payload: TimesheetEventPayload): Promise<void> {
    try {
      await this.emails.sendForEvent(topic, payload);
    } catch (error) {
      this.logger.error(
        `Failed to send ${topic} emails for assignment ${payload.assignmentId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }

    if (!this.lifecycleEventsEnabled()) {
      return;
    }

    try {
      await this.eventBusService.postEvent(topic, payload);
      this.logger.log(
        `Emitted ${topic} for assignment ${payload.assignmentId} (${payload.entryIds.length} entries)`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit ${topic} for assignment ${payload.assignmentId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }

  private lifecycleEventsEnabled(): boolean {
    return (
      this.configService
        .get<string>(LIFECYCLE_EVENTS_ENABLED_KEY)
        ?.trim()
        .toLowerCase() === "true"
    );
  }
}
