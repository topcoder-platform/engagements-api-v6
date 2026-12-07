import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from "@nestjs/common";
import { AssignmentStatus, Prisma, TimesheetEntryStatus } from "@prisma/client";
import { ERROR_MESSAGES } from "../common/constants";
import { getTestProjectIds } from "../common/project-ids.util";
import { DbService } from "../db/db.service";
import {
  FinanceService,
  ProcessedAssignmentPayment,
} from "../integrations/finance.service";
import { MemberService } from "../integrations/member.service";
import { ProjectService } from "../integrations/project.service";
import {
  PaidWorkPeriodListResponseDto,
  PaidWorkPeriodRowDto,
  PaidWorkPeriodSource,
  WorkPeriodQueryDto,
  WorkPeriodStatus,
  WorkPeriodSummaryPeriodDto,
  WorkPeriodSummaryResponseDto,
  WorkPeriodSummaryRowDto,
} from "./dto";
import { TimesheetAccessService } from "./timesheet-access.service";
import { WORK_PERIOD_MAX_RANGE_DAYS } from "./timesheet-constants";
import {
  addWorkDays,
  countWorkDays,
  parseWorkDateFilter,
  toWorkDateString,
  toWorkDay,
} from "./timesheet-dates.util";

/** Longest period the Summary view covers; it is worked out day by day for every assignment. */

/** Assignments that had a timesheet: the member is working now, or did work that may need paying. */
const SUMMARY_ASSIGNMENT_STATUSES: AssignmentStatus[] = [
  AssignmentStatus.ASSIGNED,
  AssignmentStatus.COMPLETED,
  AssignmentStatus.TERMINATED,
];

function isWeekend(day: Date): boolean {
  const weekday = day.getUTCDay();
  return weekday === 0 || weekday === 6;
}

const workPeriodAssignmentSelect = {
  id: true,
  engagementId: true,
  memberId: true,
  memberHandle: true,
  startDate: true,
  endDate: true,
  engagement: { select: { title: true, projectId: true } },
} satisfies Prisma.EngagementAssignmentSelect;

type WorkPeriodAssignment = Prisma.EngagementAssignmentGetPayload<{
  select: typeof workPeriodAssignmentSelect;
}>;

/** The work period filter; either end may be open. */
interface WorkPeriodRange {
  fromDate?: Date;
  toDate?: Date;
}

/**
 * The Work App's Work Periods views: what was paid for which work period, across engagements.
 *
 * An administrator sees every engagement; a TM sees only engagements on projects they are a member
 * of, the same scope as the Approved Timesheets list.
 */
@Injectable()
export class WorkPeriodsService {
  private readonly logger = new Logger(WorkPeriodsService.name);

  constructor(
    private readonly db: DbService,
    private readonly access: TimesheetAccessService,
    private readonly financeService: FinanceService,
    private readonly memberService: MemberService,
    private readonly projectService: ProjectService,
  ) {}

  /**
   * Payments made for a work period, newest first. Two kinds:
   *
   * - paid from approved timesheets: one row per payment, its work period being the dates of the
   *   entries it paid. It matches the filter when that period overlaps it.
   * - paid from the assignment directly, without timesheets: finance records no work period for
   *   these, so the paid date stands in for it, both in the row and for the filter.
   *
   * Amounts and who paid come from finance. When finance cannot be read the timesheet payments are
   * still listed, without amounts, and `financeAvailable` says the list is incomplete.
   */
  async findPaidWorkPeriods(
    query: WorkPeriodQueryDto,
    authUser?: Record<string, any>,
    authorizationHeader?: string | string[],
  ): Promise<PaidWorkPeriodListResponseDto> {
    const range = this.parseRange(query);
    const assignments = await this.findScopedAssignments(
      query,
      authUser,
      authorizationHeader,
    );

    if (!assignments.length) {
      return this.toResponse([], query, true);
    }

    const assignmentsById = new Map(
      assignments.map((assignment) => [assignment.id, assignment]),
    );
    const assignmentIds = Array.from(assignmentsById.keys());

    const [timesheetPeriods, payments] = await Promise.all([
      this.findTimesheetPaymentPeriods(assignmentIds, range),
      this.financeService.getProcessedPaymentsByAssignmentIds(assignmentIds),
    ]);
    const financeAvailable = payments !== null;
    const paymentsById = new Map(
      (payments ?? []).map((payment) => [payment.id, payment]),
    );
    // Every reference any entry on these assignments carries, not just the filtered ones: a
    // timesheet payment outside the period must not reappear as a payment made without timesheets.
    const timesheetPaymentIds =
      await this.findTimesheetPaymentIds(assignmentIds);

    const individualPayments = (payments ?? []).filter(
      (payment) =>
        !timesheetPaymentIds.has(payment.id) &&
        !payment.timesheetEntryIds.length &&
        this.isPaidInRange(payment.createdAt, range),
    );

    const handles = await this.resolveHandles([
      ...timesheetPeriods.map(
        (period) => paymentsById.get(period.paymentReference)?.createdBy,
      ),
      ...individualPayments.map((payment) => payment.createdBy),
    ]);

    const rows: PaidWorkPeriodRowDto[] = [
      ...timesheetPeriods.flatMap((period) => {
        const assignment = assignmentsById.get(period.assignmentId);
        if (!assignment) {
          return [];
        }
        const payment = paymentsById.get(period.paymentReference);

        return [
          this.toRow(assignment, {
            id: `timesheet:${period.assignmentId}:${period.paymentReference}`,
            source: PaidWorkPeriodSource.TIMESHEET,
            payment,
            paymentId: payment ? payment.id : null,
            workPeriodStart: period.workPeriodStart,
            workPeriodEnd: period.workPeriodEnd,
            paidAt: period.paidAt ?? payment?.createdAt ?? null,
            hours: period.hours,
            handles,
          }),
        ];
      }),
      ...individualPayments.flatMap((payment) => {
        const assignment = assignmentsById.get(payment.assignmentId);
        if (!assignment) {
          return [];
        }
        const paidDate = toWorkDateString(payment.createdAt);

        return [
          this.toRow(assignment, {
            id: `payment:${payment.id}`,
            source: PaidWorkPeriodSource.ASSIGNMENT,
            payment,
            paymentId: payment.id,
            workPeriodStart: paidDate,
            workPeriodEnd: paidDate,
            paidAt: payment.createdAt,
            hours: payment.hoursWorked,
            handles,
          }),
        ];
      }),
    ];

    rows.sort(
      (left, right) =>
        right.paidAt.getTime() - left.paidAt.getTime() ||
        left.engagementTitle.localeCompare(right.engagementTitle) ||
        left.assigneeHandle.localeCompare(right.assigneeHandle),
    );

    return this.toResponse(rows, query, financeAvailable);
  }

  /**
   * Each assignment's state over the work period, as consecutive runs of days: Paid (approved and
   * consumed by a payment), Approved, Pending Approval (submitted), or Not Submitted (draft or
   * nothing logged). Rows are ordered by engagement, then assignee, so the Work App can group them
   * by engagement.
   *
   * Only days the assignment covers count. Weekends count only when they have submitted work, and
   * otherwise do not split a run. Payments made without timesheets cannot be tied to days, so a day
   * is Paid only through its timesheet entry.
   */
  async findWorkPeriodSummary(
    query: WorkPeriodQueryDto,
    authUser?: Record<string, any>,
    authorizationHeader?: string | string[],
  ): Promise<WorkPeriodSummaryResponseDto> {
    const { fromDate, toDate } = this.parseRange(query);

    if (!fromDate || !toDate) {
      throw new BadRequestException(
        ERROR_MESSAGES.WorkPeriodSummaryRangeRequired,
      );
    }

    const assignments = await this.findScopedAssignments(
      query,
      authUser,
      authorizationHeader,
      {
        status: { in: SUMMARY_ASSIGNMENT_STATUSES },
        AND: [
          {
            OR: [
              { startDate: null },
              { startDate: { lt: addWorkDays(toDate, 1) } },
            ],
          },
          { OR: [{ endDate: null }, { endDate: { gte: fromDate } }] },
        ],
      },
    );

    const entries = assignments.length
      ? await this.db.engagementTimesheetEntry.findMany({
          where: {
            engagementAssignmentId: {
              in: assignments.map((assignment) => assignment.id),
            },
            workDate: { gte: fromDate, lte: toDate },
          },
          select: {
            engagementAssignmentId: true,
            workDate: true,
            status: true,
            paidPaymentReference: true,
          },
        })
      : [];

    const statusByAssignmentDay = new Map<string, WorkPeriodStatus>();
    entries.forEach((entry) => {
      statusByAssignmentDay.set(
        `${entry.engagementAssignmentId}:${toWorkDateString(entry.workDate)}`,
        entry.status === TimesheetEntryStatus.APPROVED
          ? entry.paidPaymentReference
            ? WorkPeriodStatus.PAID
            : WorkPeriodStatus.APPROVED
          : entry.status === TimesheetEntryStatus.SUBMITTED
            ? WorkPeriodStatus.PENDING_APPROVAL
            : WorkPeriodStatus.NOT_SUBMITTED,
      );
    });

    const rows: WorkPeriodSummaryRowDto[] = assignments
      .map((assignment) => ({
        id: assignment.id,
        engagementId: assignment.engagementId,
        engagementTitle: assignment.engagement.title,
        projectId: assignment.engagement.projectId,
        assignmentId: assignment.id,
        assigneeId: assignment.memberId,
        assigneeHandle: assignment.memberHandle,
        periods: this.toSummaryPeriods(
          assignment,
          fromDate,
          toDate,
          statusByAssignmentDay,
        ),
      }))
      .filter((row) => row.periods.length > 0)
      .sort(
        (left, right) =>
          left.engagementTitle.localeCompare(right.engagementTitle) ||
          left.engagementId.localeCompare(right.engagementId) ||
          left.assigneeHandle.localeCompare(right.assigneeHandle),
      );

    const { page, perPage } = query;

    return {
      data: rows.slice((page - 1) * perPage, page * perPage),
      meta: {
        page,
        perPage,
        totalCount: rows.length,
        totalPages: Math.ceil(rows.length / perPage) || 0,
      },
    };
  }

  private toSummaryPeriods(
    assignment: WorkPeriodAssignment,
    fromDate: Date,
    toDate: Date,
    statusByAssignmentDay: Map<string, WorkPeriodStatus>,
  ): WorkPeriodSummaryPeriodDto[] {
    const start =
      assignment.startDate && toWorkDay(assignment.startDate) > fromDate
        ? toWorkDay(assignment.startDate)
        : fromDate;
    const end =
      assignment.endDate && toWorkDay(assignment.endDate) < toDate
        ? toWorkDay(assignment.endDate)
        : toDate;
    const periods: WorkPeriodSummaryPeriodDto[] = [];

    for (let day = start; day <= end; day = addWorkDays(day, 1)) {
      const date = toWorkDateString(day);
      const logged = statusByAssignmentDay.get(`${assignment.id}:${date}`);

      // Nobody is expected to work weekends: they show only when work was submitted for them.
      if (
        isWeekend(day) &&
        (!logged || logged === WorkPeriodStatus.NOT_SUBMITTED)
      ) {
        continue;
      }

      const status = logged ?? WorkPeriodStatus.NOT_SUBMITTED;
      const current = periods[periods.length - 1];

      if (current && current.status === status) {
        current.end = date;
      } else {
        periods.push({ start: date, end: date, status });
      }
    }

    return periods;
  }

  /**
   * The assignments the caller may see that match the engagement, assignee and test project
   * filters. A TM whose projects cannot be read sees nothing rather than everything.
   */
  private async findScopedAssignments(
    query: WorkPeriodQueryDto,
    authUser: Record<string, any> | undefined,
    authorizationHeader: string | string[] | undefined,
    extraWhere: Prisma.EngagementAssignmentWhereInput = {},
  ): Promise<WorkPeriodAssignment[]> {
    const isAdministrator = this.access.isTimesheetAdmin(authUser);

    if (!isAdministrator && !this.access.isTimesheetTm(authUser)) {
      throw new ForbiddenException(ERROR_MESSAGES.UnauthorizedWorkPeriodList);
    }

    let projectIds: string[] | undefined;
    if (!isAdministrator) {
      projectIds =
        await this.projectService.getMemberProjectIdsForUser(
          authorizationHeader,
        );

      if (!projectIds.length) {
        return [];
      }
    }

    const engagementFilters: Prisma.EngagementWhereInput = {};
    if (query.engagement) {
      engagementFilters.title = {
        contains: query.engagement,
        mode: "insensitive",
      };
    }
    const testProjectIds = query.excludeTestProjects ? getTestProjectIds() : [];
    if (projectIds || testProjectIds.length) {
      engagementFilters.projectId = {
        ...(projectIds ? { in: projectIds } : {}),
        ...(testProjectIds.length ? { notIn: testProjectIds } : {}),
      };
    }

    return this.db.engagementAssignment.findMany({
      where: {
        ...extraWhere,
        ...(query.assignee
          ? {
              memberHandle: { contains: query.assignee, mode: "insensitive" },
            }
          : {}),
        ...(Object.keys(engagementFilters).length
          ? { engagement: engagementFilters }
          : {}),
      },
      select: workPeriodAssignmentSelect,
    });
  }

  /**
   * One period per timesheet payment whose entries overlap the range: the payments with an entry
   * dated inside it, each spanning all of its entries.
   */
  private async findTimesheetPaymentPeriods(
    assignmentIds: string[],
    range: WorkPeriodRange,
  ): Promise<
    Array<{
      assignmentId: string;
      paymentReference: string;
      workPeriodStart: string;
      workPeriodEnd: string;
      paidAt: Date | null;
      hours: number;
    }>
  > {
    const inRange = await this.db.engagementTimesheetEntry.findMany({
      where: {
        engagementAssignmentId: { in: assignmentIds },
        paidPaymentReference: { not: null },
        ...this.workDateWhere(range),
      },
      select: { paidPaymentReference: true },
      distinct: ["paidPaymentReference"],
    });
    const references = inRange
      .map((entry) => entry.paidPaymentReference)
      .filter((reference): reference is string => Boolean(reference));

    if (!references.length) {
      return [];
    }

    const entries = await this.db.engagementTimesheetEntry.findMany({
      where: {
        engagementAssignmentId: { in: assignmentIds },
        paidPaymentReference: { in: references },
      },
      select: {
        engagementAssignmentId: true,
        paidPaymentReference: true,
        paidAt: true,
        workDate: true,
        hoursWorked: true,
      },
      orderBy: { workDate: "asc" },
    });

    const periods = new Map<
      string,
      {
        assignmentId: string;
        paymentReference: string;
        start: Date;
        end: Date;
        paidAt: Date | null;
        hundredths: number;
      }
    >();

    entries.forEach((entry) => {
      const reference = entry.paidPaymentReference as string;
      const key = `${entry.engagementAssignmentId}:${reference}`;
      const hundredths = Math.round(Number(entry.hoursWorked.toString()) * 100);
      const period = periods.get(key);

      if (!period) {
        periods.set(key, {
          assignmentId: entry.engagementAssignmentId,
          paymentReference: reference,
          start: entry.workDate,
          end: entry.workDate,
          paidAt: entry.paidAt,
          hundredths,
        });
        return;
      }

      period.end = entry.workDate;
      period.hundredths += hundredths;
      if (entry.paidAt && (!period.paidAt || entry.paidAt < period.paidAt)) {
        period.paidAt = entry.paidAt;
      }
    });

    return Array.from(periods.values()).map((period) => ({
      assignmentId: period.assignmentId,
      paymentReference: period.paymentReference,
      workPeriodStart: toWorkDateString(period.start),
      workPeriodEnd: toWorkDateString(period.end),
      paidAt: period.paidAt,
      hours: period.hundredths / 100,
    }));
  }

  private async findTimesheetPaymentIds(
    assignmentIds: string[],
  ): Promise<Set<string>> {
    const entries = await this.db.engagementTimesheetEntry.findMany({
      where: {
        engagementAssignmentId: { in: assignmentIds },
        paidPaymentReference: { not: null },
      },
      select: { paidPaymentReference: true },
      distinct: ["paidPaymentReference"],
    });

    return new Set(
      entries
        .map((entry) => entry.paidPaymentReference)
        .filter((reference): reference is string => Boolean(reference)),
    );
  }

  private async resolveHandles(
    userIds: Array<string | null | undefined>,
  ): Promise<Map<string, string>> {
    const ids = userIds.filter((id): id is string => Boolean(id));

    if (!ids.length) {
      return new Map();
    }

    try {
      return await this.memberService.getMemberHandlesByUserIds(ids);
    } catch (error) {
      // Paid by falls back to blank; the rest of the row is still worth showing.
      this.logger.warn(
        `Failed to look up the handles of who paid: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return new Map();
    }
  }

  private toRow(
    assignment: WorkPeriodAssignment,
    values: {
      id: string;
      source: PaidWorkPeriodSource;
      payment: ProcessedAssignmentPayment | undefined;
      paymentId: string | null;
      workPeriodStart: string;
      workPeriodEnd: string;
      paidAt: Date | null;
      hours: number | null;
      handles: Map<string, string>;
    },
  ): PaidWorkPeriodRowDto {
    const paidBy = values.payment?.createdBy ?? null;

    return {
      id: values.id,
      source: values.source,
      paymentId: values.paymentId,
      engagementId: assignment.engagementId,
      engagementTitle: assignment.engagement.title,
      projectId: assignment.engagement.projectId,
      assignmentId: assignment.id,
      assigneeId: assignment.memberId,
      assigneeHandle: assignment.memberHandle,
      workPeriodStart: values.workPeriodStart,
      workPeriodEnd: values.workPeriodEnd,
      // A timesheet payment always records when it was linked; the epoch only guards bad data.
      paidAt: values.paidAt ?? new Date(0),
      paidBy,
      paidByHandle: paidBy ? (values.handles.get(paidBy) ?? null) : null,
      hours: values.hours,
      memberPaymentAmount: values.payment?.memberAmount ?? null,
      challengeFee: values.payment?.challengeFee ?? null,
    };
  }

  private toResponse(
    rows: PaidWorkPeriodRowDto[],
    query: WorkPeriodQueryDto,
    financeAvailable: boolean,
  ): PaidWorkPeriodListResponseDto {
    const { page, perPage } = query;

    return {
      data: rows.slice((page - 1) * perPage, page * perPage),
      meta: {
        page,
        perPage,
        totalCount: rows.length,
        totalPages: Math.ceil(rows.length / perPage) || 0,
      },
      financeAvailable,
    };
  }

  protected parseRange(query: WorkPeriodQueryDto): WorkPeriodRange {
    const fromDate = query.fromDate
      ? parseWorkDateFilter(query.fromDate, "fromDate")
      : undefined;
    const toDate = query.toDate
      ? parseWorkDateFilter(query.toDate, "toDate")
      : undefined;

    if (fromDate && toDate && toDate.getTime() < fromDate.getTime()) {
      throw new BadRequestException(ERROR_MESSAGES.TimesheetRangeInverted);
    }
    if (
      fromDate &&
      toDate &&
      countWorkDays(fromDate, toDate) > WORK_PERIOD_MAX_RANGE_DAYS
    ) {
      throw new BadRequestException(ERROR_MESSAGES.WorkPeriodRangeTooLong);
    }

    return { fromDate, toDate };
  }

  private workDateWhere(
    range: WorkPeriodRange,
  ): Prisma.EngagementTimesheetEntryWhereInput {
    if (!range.fromDate && !range.toDate) {
      return {};
    }

    return {
      workDate: {
        ...(range.fromDate ? { gte: range.fromDate } : {}),
        ...(range.toDate ? { lte: range.toDate } : {}),
      },
    };
  }

  /** Paid dates are timestamps: anything on the last day of the range still counts. */
  private isPaidInRange(paidAt: Date, range: WorkPeriodRange): boolean {
    if (range.fromDate && paidAt.getTime() < range.fromDate.getTime()) {
      return false;
    }

    return !(
      range.toDate && paidAt.getTime() >= addWorkDays(range.toDate, 1).getTime()
    );
  }
}
