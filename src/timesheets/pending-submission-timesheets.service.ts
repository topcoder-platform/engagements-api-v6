import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  AssignmentStatus,
  Prisma,
  TimesheetEntryStatus,
  TimesheetReminderType,
} from "@prisma/client";
import { ERROR_MESSAGES } from "../common/constants";
import { getTestProjectIds } from "../common/project-ids.util";
import { DbService } from "../db/db.service";
import {
  PendingSubmissionReminderRecipientDto,
  PendingSubmissionTimesheetListResponseDto,
  PendingSubmissionTimesheetQueryDto,
  PendingSubmissionTimesheetRowDto,
  PendingSubmissionWorkPeriodDto,
  SendPendingSubmissionRemindersDto,
  SendPendingSubmissionRemindersResponseDto,
} from "./dto";
import { TimesheetAccessService } from "./timesheet-access.service";
import { PENDING_SUBMISSION_MAX_RANGE_DAYS } from "./timesheet-constants";
import {
  addWorkDays,
  countWorkDays,
  parseWorkDateFilter,
  toWorkDateString,
  toWorkDay,
} from "./timesheet-dates.util";
import { TimesheetEmailService } from "./timesheet-email.service";

/** Entries in these statuses count as submitted: waiting for approval, or already approved. */
const SUBMITTED_STATUSES: TimesheetEntryStatus[] = [
  TimesheetEntryStatus.SUBMITTED,
  TimesheetEntryStatus.APPROVED,
];

const pendingAssignmentSelect = {
  id: true,
  engagementId: true,
  memberId: true,
  memberHandle: true,
  candidateWiproId: true,
  startDate: true,
  endDate: true,
  paymentCycle: true,
  engagement: { select: { title: true, projectId: true } },
} satisfies Prisma.EngagementAssignmentSelect;

type PendingAssignment = Prisma.EngagementAssignmentGetPayload<{
  select: typeof pendingAssignmentSelect;
}>;

interface WorkPeriod {
  fromDate: Date;
  toDate: Date;
}

function reminderKey(assignmentId: string, fromDate: Date, toDate: Date) {
  return [
    assignmentId,
    toWorkDateString(fromDate),
    toWorkDateString(toDate),
  ].join(":");
}

/**
 * The timesheets nobody has submitted yet behind the Work App's Pending Timesheet Submissions tab,
 * and the reminder emails an administrator sends from it to the members.
 *
 * "Not submitted" is judged per work period: an active assignment is pending when none of its entries
 * dated inside the period has been submitted or approved. Drafts do not count - saved hours are not a
 * timesheet the manager can act on until they are submitted.
 */
@Injectable()
export class PendingSubmissionTimesheetsService {
  private readonly logger = new Logger(PendingSubmissionTimesheetsService.name);

  constructor(
    private readonly db: DbService,
    private readonly access: TimesheetAccessService,
    private readonly emailService: TimesheetEmailService,
  ) {}

  /**
   * One row per assignment with nothing submitted for the work period. Administrators only.
   */
  async findPendingSubmissions(
    query: PendingSubmissionTimesheetQueryDto,
    authUser?: Record<string, any>,
  ): Promise<PendingSubmissionTimesheetListResponseDto> {
    this.assertAdministrator(authUser);

    const period = this.parsePeriod(query);
    const page = query.page;
    const perPage = query.perPage;

    const engagementFilters: Prisma.EngagementWhereInput = {};
    if (query.engagement) {
      engagementFilters.title = {
        contains: query.engagement,
        mode: "insensitive",
      };
    }
    const testProjectIds = query.excludeTestProjects ? getTestProjectIds() : [];
    if (testProjectIds.length) {
      engagementFilters.projectId = { notIn: testProjectIds };
    }
    // Same managers as the Approver column: removed ones do not count.
    if (query.managerAssigned) {
      engagementFilters.managers = { some: { removedAt: null } };
    }

    const where: Prisma.EngagementAssignmentWhereInput = {
      ...this.pendingInPeriod(period),
      ...(Object.keys(engagementFilters).length
        ? { engagement: engagementFilters }
        : {}),
    };

    const [assignments, totalCount] = await Promise.all([
      this.db.engagementAssignment.findMany({
        where,
        select: pendingAssignmentSelect,
        orderBy: [
          { engagement: { title: "asc" } },
          { memberHandle: "asc" },
          { id: "asc" },
        ],
        skip: (page - 1) * perPage,
        take: perPage,
      }),
      this.db.engagementAssignment.count({ where }),
    ]);

    return {
      data: await this.toRows(assignments, period),
      meta: {
        page,
        perPage,
        totalCount,
        totalPages: Math.ceil(totalCount / perPage) || 0,
      },
    };
  }

  /**
   * Emails each selected member, once per assignment, to submit their timesheet for the work period.
   * Assignments that are no longer pending for it are skipped, so a stale selection cannot nag a
   * member who has submitted since the list was loaded.
   */
  async sendReminders(
    body: SendPendingSubmissionRemindersDto,
    authUser?: Record<string, any>,
  ): Promise<SendPendingSubmissionRemindersResponseDto> {
    this.assertAdministrator(authUser);

    if (!this.emailService.isSubmissionReminderConfigured()) {
      throw new ServiceUnavailableException(
        ERROR_MESSAGES.PendingSubmissionRemindersNotConfigured,
      );
    }

    const period = this.parsePeriod(body);
    const requestedIds = Array.from(new Set(body.assignmentIds));
    const assignments = await this.db.engagementAssignment.findMany({
      where: { id: { in: requestedIds }, ...this.pendingInPeriod(period) },
      select: pendingAssignmentSelect,
    });

    const pendingIds = new Set(assignments.map((assignment) => assignment.id));
    const skippedAssignmentIds = requestedIds.filter(
      (id) => !pendingIds.has(id),
    );

    const recipients: PendingSubmissionReminderRecipientDto[] =
      await Promise.all(
        assignments.map(async (assignment) => {
          const workPeriod = this.clipToAssignment(assignment, period);

          return {
            assignmentId: assignment.id,
            userId: assignment.memberId,
            handle: assignment.memberHandle,
            sent: await this.emailService.sendSubmissionReminderEmail({
              engagementId: assignment.engagementId,
              engagementTitle: assignment.engagement.title,
              assignmentId: assignment.id,
              memberUserId: assignment.memberId,
              memberHandle: assignment.memberHandle,
              candidateWiproId: assignment.candidateWiproId,
              fromDate: toWorkDateString(workPeriod.fromDate),
              toDate: toWorkDateString(workPeriod.toDate),
            }),
          };
        }),
      );
    const sentCount = recipients.filter((recipient) => recipient.sent).length;

    await this.recordReminders(
      assignments.filter((_assignment, index) => recipients[index].sent),
      period,
      authUser,
    );

    this.logger.log(
      `Timesheet submission reminders requested by ${authUser?.userId ?? "unknown"}: ` +
        `${sentCount}/${recipients.length} members reminded for ` +
        `${toWorkDateString(period.fromDate)} - ${toWorkDateString(period.toDate)}.`,
    );

    return { sentCount, recipients, skippedAssignmentIds };
  }

  /**
   * Keeps a record of the reminders that went out, for the list's Reminder Sent column. The emails are
   * already on their way, so a failed write is logged rather than reported as a failed send.
   */
  private async recordReminders(
    assignments: PendingAssignment[],
    period: WorkPeriod,
    authUser?: Record<string, any>,
  ): Promise<void> {
    if (!assignments.length) {
      return;
    }

    try {
      await this.db.engagementTimesheetReminder.createMany({
        data: assignments.map((assignment) => {
          const workPeriod = this.clipToAssignment(assignment, period);

          return {
            engagementAssignmentId: assignment.id,
            type: TimesheetReminderType.SUBMISSION,
            fromDate: workPeriod.fromDate,
            toDate: workPeriod.toDate,
            sentBy: authUser?.userId ? String(authUser.userId) : null,
          };
        }),
      });
    } catch (error) {
      this.logger.error(
        `Failed to record timesheet submission reminders: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }

  /**
   * When each listed assignment was last reminded about the exact period its row shows. A reminder
   * about another period is not about this row, so it does not count.
   */
  private async findLastReminders(
    assignments: PendingAssignment[],
  ): Promise<Map<string, Date>> {
    const reminders = await this.db.engagementTimesheetReminder.findMany({
      where: {
        engagementAssignmentId: {
          in: assignments.map((assignment) => assignment.id),
        },
        type: TimesheetReminderType.SUBMISSION,
      },
      select: {
        engagementAssignmentId: true,
        fromDate: true,
        toDate: true,
        sentAt: true,
      },
      orderBy: { sentAt: "desc" },
    });
    const lastSent = new Map<string, Date>();

    reminders.forEach((reminder) => {
      if (!reminder.fromDate || !reminder.toDate) {
        return;
      }

      const key = reminderKey(
        reminder.engagementAssignmentId,
        reminder.fromDate,
        reminder.toDate,
      );
      if (!lastSent.has(key)) {
        lastSent.set(key, reminder.sentAt);
      }
    });

    return lastSent;
  }

  private assertAdministrator(authUser?: Record<string, any>): void {
    if (!this.access.isTimesheetAdmin(authUser)) {
      throw new ForbiddenException(
        ERROR_MESSAGES.UnauthorizedPendingSubmissionTimesheets,
      );
    }
  }

  /**
   * Capped at {@link PENDING_SUBMISSION_MAX_RANGE_DAYS}. The reminder email clips its timesheet link
   * to a range the member can save, so a period longer than a save is still safe to remind about.
   */
  private parsePeriod(dto: PendingSubmissionWorkPeriodDto): WorkPeriod {
    const fromDate = parseWorkDateFilter(dto.fromDate, "fromDate");
    const toDate = parseWorkDateFilter(dto.toDate, "toDate");

    if (toDate.getTime() < fromDate.getTime()) {
      throw new BadRequestException(ERROR_MESSAGES.TimesheetRangeInverted);
    }

    if (countWorkDays(fromDate, toDate) > PENDING_SUBMISSION_MAX_RANGE_DAYS) {
      throw new BadRequestException(
        ERROR_MESSAGES.PendingSubmissionRangeTooLong,
      );
    }

    return { fromDate, toDate };
  }

  /**
   * An active assignment that overlaps the period and has no submitted or approved entry inside it.
   * Only ASSIGNED members can submit, so completed, terminated, and not-yet-accepted assignments are
   * never pending.
   */
  private pendingInPeriod(
    period: WorkPeriod,
  ): Prisma.EngagementAssignmentWhereInput {
    return {
      status: AssignmentStatus.ASSIGNED,
      // Start and end dates are timestamps; anything on or before the last day of the period counts.
      AND: [
        {
          OR: [
            { startDate: null },
            { startDate: { lt: addWorkDays(period.toDate, 1) } },
          ],
        },
        {
          OR: [{ endDate: null }, { endDate: { gte: period.fromDate } }],
        },
      ],
      timesheetEntries: {
        none: {
          status: { in: SUBMITTED_STATUSES },
          workDate: { gte: period.fromDate, lte: period.toDate },
        },
      },
    };
  }

  /** The part of the period the assignment covers, so a mid-week start is not asked about Monday. */
  private clipToAssignment(
    assignment: PendingAssignment,
    period: WorkPeriod,
  ): WorkPeriod {
    const start = assignment.startDate ? toWorkDay(assignment.startDate) : null;
    const end = assignment.endDate ? toWorkDay(assignment.endDate) : null;

    return {
      fromDate:
        start && start.getTime() > period.fromDate.getTime()
          ? start
          : period.fromDate,
      toDate:
        end && end.getTime() < period.toDate.getTime() ? end : period.toDate,
    };
  }

  private async toRows(
    assignments: PendingAssignment[],
    period: WorkPeriod,
  ): Promise<PendingSubmissionTimesheetRowDto[]> {
    if (!assignments.length) {
      return [];
    }

    const [managersByEngagement, lastReminders] = await Promise.all([
      this.access.findActiveManagers(
        assignments.map((assignment) => assignment.engagementId),
      ),
      this.findLastReminders(assignments),
    ]);

    return assignments.map((assignment) => {
      const workPeriod = this.clipToAssignment(assignment, period);

      return {
        id: assignment.id,
        engagementId: assignment.engagementId,
        engagementTitle: assignment.engagement.title,
        projectId: assignment.engagement.projectId,
        assignmentId: assignment.id,
        assigneeId: assignment.memberId,
        assigneeHandle: assignment.memberHandle,
        paymentCycle: assignment.paymentCycle,
        workPeriodStart: toWorkDateString(workPeriod.fromDate),
        workPeriodEnd: toWorkDateString(workPeriod.toDate),
        approvers: managersByEngagement.get(assignment.engagementId) ?? [],
        reminderSentAt:
          lastReminders.get(
            reminderKey(assignment.id, workPeriod.fromDate, workPeriod.toDate),
          ) ?? null,
      };
    });
  }
}
