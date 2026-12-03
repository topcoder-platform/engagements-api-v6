import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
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
} from "./dto";
import { TimesheetAccessService } from "./timesheet-access.service";
import {
  addWorkDays,
  parseWorkDateFilter,
  toWorkDateString,
} from "./timesheet-dates.util";

const workPeriodAssignmentSelect = {
  id: true,
  engagementId: true,
  memberId: true,
  memberHandle: true,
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
   * The assignments the caller may see that match the engagement, assignee and test project
   * filters. A TM whose projects cannot be read sees nothing rather than everything.
   */
  private async findScopedAssignments(
    query: WorkPeriodQueryDto,
    authUser: Record<string, any> | undefined,
    authorizationHeader: string | string[] | undefined,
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
