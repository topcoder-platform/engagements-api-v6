import { ForbiddenException, Injectable, Logger } from "@nestjs/common";
import { Prisma, TimesheetEntryStatus } from "@prisma/client";
import { ERROR_MESSAGES } from "../common/constants";
import { getTestProjectIds } from "../common/project-ids.util";
import { DbService } from "../db/db.service";
import { FinanceService } from "../integrations/finance.service";
import { MemberService } from "../integrations/member.service";
import { ProjectService } from "../integrations/project.service";
import {
  ApprovedTimesheetListResponseDto,
  ApprovedTimesheetQueryDto,
  ApprovedTimesheetRowDto,
} from "./dto";
import { TimesheetAccessService } from "./timesheet-access.service";

const approvedEntrySelect = {
  id: true,
  workDate: true,
  hoursWorked: true,
  approvedAt: true,
  approvedBy: true,
  approvedByHandle: true,
  approvalComment: true,
  paidPaymentReference: true,
  paidAt: true,
  assignment: {
    select: {
      id: true,
      engagementId: true,
      memberId: true,
      memberHandle: true,
      agreementRate: true,
      ratePerHour: true,
      paymentCycle: true,
      standardHoursPerDay: true,
      standardHoursPerWeek: true,
      totalHours: true,
      engagement: { select: { title: true, projectId: true } },
    },
  },
} satisfies Prisma.EngagementTimesheetEntrySelect;

type ApprovedEntry = Prisma.EngagementTimesheetEntryGetPayload<{
  select: typeof approvedEntrySelect;
}>;

type ApprovedEntryAssignment = ApprovedEntry["assignment"];

interface ApprovalKeyFields {
  assignmentId: string;
  approvedAt: Date | null;
  approvedBy: string | null;
  paidPaymentReference: string | null;
}

interface ApprovalKey extends ApprovalKeyFields {
  id: string;
  engagementTitle: string;
  memberHandle: string;
  firstWorkDate: number;
}

interface ApprovalGroup {
  id: string;
  assignment: ApprovedEntryAssignment;
  entries: ApprovedEntry[];
}

/**
 * Entries approved in one action share an `approvedAt`, so that, with the approver, identifies an
 * approval. Its paid entries form a row per payment. An unpaid row keeps the id it always had, so a
 * selection in the client survives a refresh.
 */
function approvalId(key: ApprovalKeyFields): string {
  return [
    key.assignmentId,
    key.approvedAt?.toISOString() ?? "",
    key.approvedBy ?? "",
    ...(key.paidPaymentReference ? ["paid", key.paidPaymentReference] : []),
  ].join(":");
}

/** Formats a stored date column back to the YYYY-MM-DD the API speaks. */
function toDateString(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** Summed in hundredths so float drift cannot leak into an hours figure. */
function totalHundredths(entries: ApprovedEntry[]): number {
  return entries.reduce(
    (total, entry) =>
      total + Math.round(Number(entry.hoursWorked.toString()) * 100),
    0,
  );
}

/**
 * The approved timesheet list behind the Work App's Approved Timesheets tab, which is where Admins and
 * TMs pick timesheets to pay across engagements. Unpaid by default; paid ones can be listed alongside.
 */
@Injectable()
export class ApprovedTimesheetsService {
  private readonly logger = new Logger(ApprovedTimesheetsService.name);

  constructor(
    private readonly db: DbService,
    private readonly access: TimesheetAccessService,
    private readonly memberService: MemberService,
    private readonly financeService: FinanceService,
    private readonly projectService: ProjectService,
  ) {}

  /**
   * One row per approval: the unpaid entries an approver approved together on one assignment. Entries
   * approved in one action share an `approvedAt`, so that is what groups them. With `includePaid`, the
   * paid entries of an approval are listed too, as one row per payment, flagged as paid.
   *
   * An administrator sees every engagement. A TM sees only engagements on projects they are a member
   * of, resolved with their own token so the projects API applies its own membership rules.
   */
  async findApprovedTimesheets(
    query: ApprovedTimesheetQueryDto,
    authUser?: Record<string, any>,
    authorizationHeader?: string | string[],
  ): Promise<ApprovedTimesheetListResponseDto> {
    const page = query.page;
    const perPage = query.perPage;
    const isAdministrator = this.access.isTimesheetAdmin(authUser);

    if (!isAdministrator && !this.access.isTimesheetTm(authUser)) {
      throw new ForbiddenException(
        ERROR_MESSAGES.UnauthorizedApprovedTimesheetList,
      );
    }

    let projectIds: string[] | undefined;
    if (!isAdministrator) {
      projectIds =
        await this.projectService.getMemberProjectIdsForUser(
          authorizationHeader,
        );

      // Fails closed: a TM whose projects could not be read sees nothing rather than everything.
      if (!projectIds.length) {
        return this.toResponse([], 0, page, perPage);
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

    const assignmentFilters: Prisma.EngagementAssignmentWhereInput = {};
    if (query.assignee) {
      assignmentFilters.memberHandle = {
        contains: query.assignee,
        mode: "insensitive",
      };
    }
    if (Object.keys(engagementFilters).length) {
      assignmentFilters.engagement = engagementFilters;
    }

    const where: Prisma.EngagementTimesheetEntryWhereInput = {
      status: TimesheetEntryStatus.APPROVED,
      ...(query.includePaid ? {} : { paidPaymentReference: null }),
      ...(Object.keys(assignmentFilters).length
        ? { assignment: assignmentFilters }
        : {}),
    };

    // Rows cannot be paginated before they are sorted, and they sort on assignment fields, so every
    // approval is listed first - as one aggregate per approval, not its entries, which keeps the paid
    // history cheap to read. Only the page's entries are then loaded.
    const approvals = await this.findSortedApprovals(where);
    const pageApprovals = approvals.slice((page - 1) * perPage, page * perPage);
    const data = await this.toRows(await this.loadGroups(pageApprovals));

    return this.toResponse(data, approvals.length, page, perPage);
  }

  /** Every matching approval with worked hours, in list order. */
  private async findSortedApprovals(
    where: Prisma.EngagementTimesheetEntryWhereInput,
  ): Promise<ApprovalKey[]> {
    const aggregates = await this.db.engagementTimesheetEntry.groupBy({
      by: [
        "engagementAssignmentId",
        "approvedAt",
        "approvedBy",
        "paidPaymentReference",
      ],
      where,
      _sum: { hoursWorked: true },
      _min: { workDate: true },
    });

    // An approval that adds up to no hours has nothing to pay, so it is left off the list.
    const withHours = aggregates.filter(
      (aggregate) => Number(aggregate._sum.hoursWorked?.toString() ?? 0) > 0,
    );
    if (!withHours.length) {
      return [];
    }

    const assignments = await this.db.engagementAssignment.findMany({
      where: {
        id: {
          in: Array.from(
            new Set(withHours.map((item) => item.engagementAssignmentId)),
          ),
        },
      },
      select: {
        id: true,
        memberHandle: true,
        engagement: { select: { title: true } },
      },
    });
    const assignmentsById = new Map(
      assignments.map((assignment) => [assignment.id, assignment]),
    );

    return withHours
      .map((aggregate) => {
        const assignment = assignmentsById.get(
          aggregate.engagementAssignmentId,
        );
        const key = {
          assignmentId: aggregate.engagementAssignmentId,
          approvedAt: aggregate.approvedAt,
          approvedBy: aggregate.approvedBy,
          paidPaymentReference: aggregate.paidPaymentReference,
        };

        return {
          ...key,
          id: approvalId(key),
          engagementTitle: assignment?.engagement.title ?? "",
          memberHandle: assignment?.memberHandle ?? "",
          firstWorkDate: aggregate._min.workDate?.getTime() ?? 0,
        };
      })
      .sort(
        (left, right) =>
          left.engagementTitle.localeCompare(right.engagementTitle) ||
          left.memberHandle.localeCompare(right.memberHandle) ||
          left.firstWorkDate - right.firstWorkDate ||
          left.id.localeCompare(right.id),
      );
  }

  /** The entries of the given approvals, grouped and kept in the approvals' order. */
  private async loadGroups(approvals: ApprovalKey[]): Promise<ApprovalGroup[]> {
    if (!approvals.length) {
      return [];
    }

    const entries = await this.db.engagementTimesheetEntry.findMany({
      where: {
        status: TimesheetEntryStatus.APPROVED,
        OR: approvals.map((approval) => ({
          engagementAssignmentId: approval.assignmentId,
          approvedAt: approval.approvedAt,
          approvedBy: approval.approvedBy,
          paidPaymentReference: approval.paidPaymentReference,
        })),
      },
      select: approvedEntrySelect,
      orderBy: { workDate: "asc" },
    });

    const groupsById = new Map<string, ApprovalGroup>();
    entries.forEach((entry) => {
      const id = approvalId({
        assignmentId: entry.assignment.id,
        approvedAt: entry.approvedAt,
        approvedBy: entry.approvedBy,
        paidPaymentReference: entry.paidPaymentReference,
      });
      const group = groupsById.get(id);

      if (group) {
        group.entries.push(entry);
      } else {
        groupsById.set(id, {
          id,
          assignment: entry.assignment,
          entries: [entry],
        });
      }
    });

    return approvals
      .map((approval) => groupsById.get(approval.id))
      .filter((group): group is ApprovalGroup => Boolean(group));
  }

  private async toRows(
    groups: ApprovalGroup[],
  ): Promise<ApprovedTimesheetRowDto[]> {
    if (!groups.length) {
      return [];
    }

    const assignments = new Map(
      groups.map((group) => [group.assignment.id, group.assignment]),
    );
    const approverIds = groups
      .map((group) => group.entries[0].approvedBy)
      .filter((userId): userId is string => Boolean(userId));
    const paidAssignmentIds = Array.from(
      new Set(
        groups
          .filter((group) => group.entries[0].paidPaymentReference)
          .map((group) => group.assignment.id),
      ),
    );
    const [
      approverNames,
      projectNames,
      hoursLeftByAssignment,
      paymentStatuses,
    ] = await Promise.all([
      this.resolveMemberNames(approverIds),
      this.resolveProjectNames(
        Array.from(assignments.values()).map(
          (assignment) => assignment.engagement.projectId,
        ),
      ),
      this.resolveHoursLeft(Array.from(assignments.values())),
      this.resolvePaymentStatuses(paidAssignmentIds),
    ]);

    return groups.map((group) => {
      const { assignment, entries } = group;
      const approval = entries[0];
      const hundredths = totalHundredths(entries);

      return {
        id: group.id,
        engagementId: assignment.engagementId,
        engagementTitle: assignment.engagement.title,
        projectId: assignment.engagement.projectId,
        projectName: projectNames.get(assignment.engagement.projectId) ?? null,
        assignmentId: assignment.id,
        assigneeId: assignment.memberId,
        assigneeHandle: assignment.memberHandle,
        agreementRate: assignment.agreementRate ?? null,
        ratePerHour: assignment.ratePerHour ?? null,
        paymentCycle: assignment.paymentCycle,
        standardHoursPerDay: assignment.standardHoursPerDay ?? null,
        standardHoursPerWeek: assignment.standardHoursPerWeek ?? null,
        hoursLeft: hoursLeftByAssignment.get(assignment.id) ?? null,
        workPeriodStart: toDateString(entries[0].workDate),
        workPeriodEnd: toDateString(entries[entries.length - 1].workDate),
        hours: hundredths / 100,
        entryIds: entries.map((entry) => entry.id),
        paid: Boolean(approval.paidPaymentReference),
        paidAt: approval.paidPaymentReference
          ? (approval.paidAt ?? null)
          : null,
        paymentReference: approval.paidPaymentReference ?? null,
        paymentStatus: approval.paidPaymentReference
          ? (paymentStatuses.get(approval.paidPaymentReference) ?? null)
          : null,
        approvedAt: approval.approvedAt as Date,
        approvedBy: approval.approvedBy ?? null,
        approvedByHandle: approval.approvedByHandle ?? null,
        approvedByName: approval.approvedBy
          ? (approverNames.get(approval.approvedBy) ?? null)
          : null,
        approvalComment: approval.approvalComment ?? null,
      };
    });
  }

  /**
   * Total hours minus processed payment hours, per assignment on the page. Mirrors the hours left the
   * timesheet view and the Work App's Assignees page show. Finance is read once for the whole page,
   * batched, not once per assignment; when it cannot be read the figures are left out.
   */
  private async resolveHoursLeft(
    assignments: ApprovedEntryAssignment[],
  ): Promise<Map<string, number>> {
    const hoursLeft = new Map<string, number>();
    const assignmentsWithHours = assignments.filter(
      (assignment) => assignment.totalHours && assignment.totalHours > 0,
    );

    if (!assignmentsWithHours.length) {
      return hoursLeft;
    }

    const processedHoursByAssignment =
      await this.financeService.getProcessedPaymentHoursByAssignmentIds(
        assignmentsWithHours.map((assignment) => assignment.id),
      );
    if (!processedHoursByAssignment) {
      return hoursLeft;
    }

    assignmentsWithHours.forEach((assignment) => {
      const processedHours = processedHoursByAssignment.get(
        assignment.id.trim(),
      );
      if (processedHours !== undefined) {
        hoursLeft.set(
          assignment.id,
          Math.round(
            ((assignment.totalHours as number) - processedHours) * 100,
          ) / 100,
        );
      }
    });

    return hoursLeft;
  }

  /**
   * The finance status of each paid row's payment, so the list can tell a cancelled or failed payment
   * from a paid one. Empty when finance could not be read; the rows then show as plainly paid.
   */
  private async resolvePaymentStatuses(
    assignmentIds: string[],
  ): Promise<Map<string, string>> {
    if (!assignmentIds.length) {
      return new Map();
    }

    return (
      (await this.financeService.getPaymentStatusesByAssignmentIds(
        assignmentIds,
      )) ?? new Map()
    );
  }

  private async resolveMemberNames(
    userIds: string[],
  ): Promise<Map<string, string>> {
    try {
      return await this.memberService.getMemberNamesByUserIds(userIds);
    } catch (error) {
      // A display name is not worth failing the list over; the client falls back to the handle.
      this.logger.warn(
        `Failed to resolve approver names: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return new Map();
    }
  }

  private async resolveProjectNames(
    projectIds: string[],
  ): Promise<Map<string, string>> {
    try {
      return await this.projectService.getProjectNamesByIds(projectIds);
    } catch (error) {
      this.logger.warn(
        `Failed to resolve project names: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return new Map();
    }
  }

  private toResponse(
    data: ApprovedTimesheetRowDto[],
    totalCount: number,
    page: number,
    perPage: number,
  ): ApprovedTimesheetListResponseDto {
    return {
      data,
      meta: {
        page,
        perPage,
        totalCount,
        totalPages: Math.ceil(totalCount / perPage) || 0,
      },
    };
  }
}
