import { ForbiddenException } from "@nestjs/common";
import { Prisma, TimesheetEntryStatus } from "@prisma/client";
import { UserRoles } from "../app-constants";
import { FinanceService } from "../integrations/finance.service";
import { MemberService } from "../integrations/member.service";
import { ProjectService } from "../integrations/project.service";
import { ApprovedTimesheetsService } from "./approved-timesheets.service";
import { TimesheetAccessService } from "./timesheet-access.service";

const decimal = (value: string | number) => new Prisma.Decimal(value);
const utcDate = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe("ApprovedTimesheetsService", () => {
  let service: ApprovedTimesheetsService;
  let db: any;
  let memberService: { getMemberNamesByUserIds: jest.Mock };
  let financeService: {
    getProcessedPaymentHoursByAssignmentIds: jest.Mock;
    getPaymentStatusesByAssignmentIds: jest.Mock;
  };
  let projectService: {
    getMemberProjectIdsForUser: jest.Mock;
    getProjectNamesByIds: jest.Mock;
  };

  const admin = {
    userId: "3003",
    handle: "adminuser",
    roles: [UserRoles.Admin],
  };
  const talentManager = {
    userId: "4004",
    handle: "tmuser",
    roles: [UserRoles.TalentManager],
  };
  const member = { userId: "1001", handle: "johnsmith", roles: [] };

  const firstApproval = utcDate("2026-10-10");
  const secondApproval = utcDate("2026-10-17");

  const assignment = (overrides: Record<string, unknown> = {}) => ({
    id: "asg1",
    engagementId: "eng1",
    memberId: "1001",
    memberHandle: "johnsmith",
    agreementRate: "50",
    ratePerHour: "50",
    paymentCycle: "WEEKLY",
    standardHoursPerDay: 8,
    standardHoursPerWeek: null,
    totalHours: 200,
    engagement: { title: "Senior Frontend Engineer", projectId: "100" },
    ...overrides,
  });

  const entry = (overrides: Record<string, unknown> = {}) => ({
    id: "entry1",
    workDate: utcDate("2026-10-05"),
    hoursWorked: decimal("8.00"),
    approvedAt: firstApproval,
    approvedBy: "2002",
    approvedByHandle: "maryj",
    approvalComment: "Looks good",
    assignment: assignment(),
    ...overrides,
  });

  type Entry = ReturnType<typeof entry>;
  const keyOf = (item: Record<string, any>) =>
    [
      item.engagementAssignmentId,
      item.approvedAt?.toISOString(),
      item.approvedBy ?? null,
      item.paidPaymentReference ?? null,
    ].join("|");
  const asStored = (item: Entry) => ({
    ...item,
    engagementAssignmentId: item.assignment.id,
    paidPaymentReference: (item as any).paidPaymentReference ?? null,
  });

  /** Stands in for the database: aggregates, assignments and page entries all come from `entries`. */
  const useEntries = (entries: Entry[]) => {
    const stored = entries.map(asStored);

    db.engagementTimesheetEntry.groupBy.mockImplementation(() => {
      const aggregates = new Map<string, any>();
      stored.forEach((item) => {
        const aggregate = aggregates.get(keyOf(item)) ?? {
          engagementAssignmentId: item.engagementAssignmentId,
          approvedAt: item.approvedAt,
          approvedBy: item.approvedBy,
          paidPaymentReference: item.paidPaymentReference,
          _sum: { hoursWorked: decimal(0) },
          _min: { workDate: item.workDate },
        };
        aggregate._sum.hoursWorked = aggregate._sum.hoursWorked.plus(
          item.hoursWorked,
        );
        if (item.workDate < aggregate._min.workDate) {
          aggregate._min.workDate = item.workDate;
        }
        aggregates.set(keyOf(item), aggregate);
      });
      return Promise.resolve(Array.from(aggregates.values()));
    });
    db.engagementAssignment.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(
        Array.from(
          new Map(
            stored.map((item) => [item.assignment.id, item.assignment]),
          ).values(),
        ).filter((item) => where.id.in.includes(item.id)),
      ),
    );
    db.engagementTimesheetEntry.findMany.mockImplementation(
      ({ where }: any) => {
        const keys = new Set(where.OR.map(keyOf));
        return Promise.resolve(
          stored
            .filter((item) => keys.has(keyOf(item)))
            .sort(
              (left, right) =>
                left.workDate.getTime() - right.workDate.getTime(),
            ),
        );
      },
    );
  };

  beforeEach(() => {
    db = {
      engagementTimesheetEntry: {
        groupBy: jest.fn().mockResolvedValue([]),
        findMany: jest.fn().mockResolvedValue([]),
      },
      engagementAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      engagementManager: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    memberService = {
      getMemberNamesByUserIds: jest
        .fn()
        .mockResolvedValue(new Map([["2002", "Mary Jones"]])),
    };
    financeService = {
      getProcessedPaymentHoursByAssignmentIds: jest.fn((ids: string[]) =>
        Promise.resolve(new Map(ids.map((id) => [id, 40]))),
      ),
      getPaymentStatusesByAssignmentIds: jest.fn().mockResolvedValue(new Map()),
    };
    projectService = {
      getMemberProjectIdsForUser: jest.fn().mockResolvedValue(["100"]),
      getProjectNamesByIds: jest
        .fn()
        .mockResolvedValue(new Map([["100", "Acme Portal"]])),
    };

    service = new ApprovedTimesheetsService(
      db,
      new TimesheetAccessService(db),
      memberService as unknown as MemberService,
      financeService as unknown as FinanceService,
      projectService as unknown as ProjectService,
    );
  });

  it("refuses callers who are neither administrators nor TMs", async () => {
    await expect(
      service.findApprovedTimesheets({ page: 1, perPage: 20 }, member),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.engagementTimesheetEntry.groupBy).not.toHaveBeenCalled();
  });

  it("lists only approved, unpaid entries and does not scope an administrator", async () => {
    await service.findApprovedTimesheets({ page: 1, perPage: 20 }, admin);

    const { where } = db.engagementTimesheetEntry.groupBy.mock.calls[0][0];
    expect(where).toEqual({
      status: TimesheetEntryStatus.APPROVED,
      paidPaymentReference: null,
    });
    expect(projectService.getMemberProjectIdsForUser).not.toHaveBeenCalled();
  });

  it("also reads paid entries when asked to include them", async () => {
    await service.findApprovedTimesheets(
      { page: 1, perPage: 20, includePaid: true },
      admin,
    );

    const { where } = db.engagementTimesheetEntry.groupBy.mock.calls[0][0];
    expect(where).toEqual({ status: TimesheetEntryStatus.APPROVED });
  });

  it("lists paid entries as their own rows, one per payment, flagged as paid", async () => {
    const paidAt = new Date("2026-10-20T10:00:00.000Z");
    useEntries([
      entry({ paidPaymentReference: "win-1", paidAt }),
      entry({
        id: "entry2",
        workDate: utcDate("2026-10-06"),
        paidPaymentReference: "win-1",
        paidAt,
      }),
      // Same approval, not paid yet.
      entry({
        id: "entry3",
        workDate: utcDate("2026-10-07"),
        paidPaymentReference: null,
        paidAt: null,
      }),
    ]);

    const result = await service.findApprovedTimesheets(
      { page: 1, perPage: 20, includePaid: true },
      admin,
    );

    expect(result.meta.totalCount).toBe(2);
    const paidRow = result.data.find((row) => row.paid);
    const unpaidRow = result.data.find((row) => !row.paid);
    expect(paidRow).toEqual(
      expect.objectContaining({
        entryIds: ["entry1", "entry2"],
        hours: 16,
        paid: true,
        paidAt,
        paymentReference: "win-1",
      }),
    );
    expect(paidRow?.id).toBe(
      `asg1:${firstApproval.toISOString()}:2002:paid:win-1`,
    );
    expect(unpaidRow).toEqual(
      expect.objectContaining({
        id: `asg1:${firstApproval.toISOString()}:2002`,
        entryIds: ["entry3"],
        paid: false,
        paidAt: null,
        paymentReference: null,
        paymentStatus: null,
      }),
    );
  });

  it("reports the finance status of each paid row's payment, cancelled and failed ones included", async () => {
    const paidAt = new Date("2026-10-20T10:00:00.000Z");
    financeService.getPaymentStatusesByAssignmentIds.mockResolvedValue(
      new Map([
        ["win-1", "CANCELLED"],
        ["win-2", "FAILED"],
      ]),
    );
    useEntries([
      entry({ paidPaymentReference: "win-1", paidAt }),
      entry({
        id: "entry2",
        approvedAt: secondApproval,
        paidPaymentReference: "win-2",
        paidAt,
      }),
      entry({
        id: "entry3",
        workDate: utcDate("2026-10-12"),
        approvedAt: secondApproval,
        paidPaymentReference: null,
        paidAt: null,
      }),
    ]);

    const result = await service.findApprovedTimesheets(
      { page: 1, perPage: 20, includePaid: true },
      admin,
    );

    expect(
      result.data.map((row) => [row.entryIds, row.paid, row.paymentStatus]),
    ).toEqual([
      [["entry1"], true, "CANCELLED"],
      [["entry2"], true, "FAILED"],
      [["entry3"], false, null],
    ]);
    expect(
      financeService.getPaymentStatusesByAssignmentIds,
    ).toHaveBeenCalledWith(["asg1"]);
  });

  it("still lists paid rows, without a status, when finance cannot be read", async () => {
    financeService.getPaymentStatusesByAssignmentIds.mockResolvedValue(null);
    useEntries([entry({ paidPaymentReference: "win-1", paidAt: new Date() })]);

    const result = await service.findApprovedTimesheets(
      { page: 1, perPage: 20, includePaid: true },
      admin,
    );

    expect(result.data[0]).toEqual(
      expect.objectContaining({ paid: true, paymentStatus: null }),
    );
  });

  it("does not ask finance for payment statuses when no row is paid", async () => {
    useEntries([entry()]);

    await service.findApprovedTimesheets({ page: 1, perPage: 20 }, admin);

    expect(
      financeService.getPaymentStatusesByAssignmentIds,
    ).not.toHaveBeenCalled();
  });

  it("scopes a TM to the projects they are a member of", async () => {
    await service.findApprovedTimesheets(
      { page: 1, perPage: 20, engagement: "Frontend", assignee: "john" },
      talentManager,
      "Bearer tm-token",
    );

    expect(projectService.getMemberProjectIdsForUser).toHaveBeenCalledWith(
      "Bearer tm-token",
    );
    const { where } = db.engagementTimesheetEntry.groupBy.mock.calls[0][0];
    expect(where.assignment).toEqual({
      memberHandle: { contains: "john", mode: "insensitive" },
      engagement: {
        title: { contains: "Frontend", mode: "insensitive" },
        projectId: { in: ["100"] },
      },
    });
  });

  describe("excludeTestProjects", () => {
    const originalTestProjectIds = process.env.TEST_PROJECT_IDS;

    beforeEach(() => {
      process.env.TEST_PROJECT_IDS = "900, 901";
    });

    afterEach(() => {
      if (originalTestProjectIds === undefined) {
        delete process.env.TEST_PROJECT_IDS;
      } else {
        process.env.TEST_PROJECT_IDS = originalTestProjectIds;
      }
    });

    it("leaves out the configured test projects when asked", async () => {
      await service.findApprovedTimesheets(
        { page: 1, perPage: 20, excludeTestProjects: true },
        admin,
      );

      const { where } = db.engagementTimesheetEntry.groupBy.mock.calls[0][0];
      expect(where.assignment).toEqual({
        engagement: { projectId: { notIn: ["900", "901"] } },
      });
    });

    it("keeps a TM's project scope alongside the exclusion", async () => {
      await service.findApprovedTimesheets(
        { page: 1, perPage: 20, excludeTestProjects: true },
        talentManager,
        "Bearer tm-token",
      );

      const { where } = db.engagementTimesheetEntry.groupBy.mock.calls[0][0];
      expect(where.assignment.engagement.projectId).toEqual({
        in: ["100"],
        notIn: ["900", "901"],
      });
    });

    it("lists test projects unless asked to hide them", async () => {
      await service.findApprovedTimesheets({ page: 1, perPage: 20 }, admin);

      const { where } = db.engagementTimesheetEntry.groupBy.mock.calls[0][0];
      expect(where.assignment).toBeUndefined();
    });
  });

  it("returns nothing for a TM whose projects cannot be resolved", async () => {
    projectService.getMemberProjectIdsForUser.mockResolvedValue([]);

    const result = await service.findApprovedTimesheets(
      { page: 1, perPage: 20 },
      talentManager,
      "Bearer tm-token",
    );

    expect(result.data).toEqual([]);
    expect(result.meta.totalCount).toBe(0);
    expect(db.engagementTimesheetEntry.groupBy).not.toHaveBeenCalled();
  });

  it("groups entries into one row per approval with the period, hours, and approver", async () => {
    useEntries([
      entry(),
      entry({
        id: "entry2",
        workDate: utcDate("2026-10-09"),
        hoursWorked: decimal("7.25"),
      }),
      entry({
        id: "entry3",
        workDate: utcDate("2026-10-12"),
        approvedAt: secondApproval,
        approvalComment: "Second week",
      }),
    ]);

    const result = await service.findApprovedTimesheets(
      { page: 1, perPage: 20 },
      admin,
    );

    expect(result.meta).toEqual({
      page: 1,
      perPage: 20,
      totalCount: 2,
      totalPages: 1,
    });
    expect(result.data[0]).toEqual(
      expect.objectContaining({
        engagementTitle: "Senior Frontend Engineer",
        projectId: "100",
        projectName: "Acme Portal",
        assignmentId: "asg1",
        assigneeHandle: "johnsmith",
        hoursLeft: 160,
        workPeriodStart: "2026-10-05",
        workPeriodEnd: "2026-10-09",
        hours: 15.25,
        entryIds: ["entry1", "entry2"],
        approvedByHandle: "maryj",
        approvedByName: "Mary Jones",
        approvalComment: "Looks good",
      }),
    );
    expect(result.data[1]).toEqual(
      expect.objectContaining({
        workPeriodStart: "2026-10-12",
        workPeriodEnd: "2026-10-12",
        entryIds: ["entry3"],
        approvalComment: "Second week",
      }),
    );
    // Hours left is per assignment, so finance is asked once even with two rows.
    expect(
      financeService.getProcessedPaymentHoursByAssignmentIds,
    ).toHaveBeenCalledTimes(1);
    expect(
      financeService.getProcessedPaymentHoursByAssignmentIds,
    ).toHaveBeenCalledWith(["asg1"]);
  });

  it("sorts by engagement and assignee and paginates the grouped rows", async () => {
    useEntries([
      entry({
        id: "z",
        assignment: assignment({
          id: "asg2",
          engagement: { title: "Zeta", projectId: "100" },
        }),
      }),
      entry({ id: "a" }),
    ]);

    const result = await service.findApprovedTimesheets(
      { page: 2, perPage: 1 },
      admin,
    );

    expect(result.meta.totalPages).toBe(2);
    expect(result.data.map((row) => row.engagementTitle)).toEqual(["Zeta"]);
  });

  it("loads the entries of the page's approvals only", async () => {
    useEntries([
      entry({
        id: "z",
        assignment: assignment({
          id: "asg2",
          engagement: { title: "Zeta", projectId: "100" },
        }),
      }),
      entry({ id: "a" }),
    ]);

    await service.findApprovedTimesheets({ page: 1, perPage: 1 }, admin);

    const { where } = db.engagementTimesheetEntry.findMany.mock.calls[0][0];
    expect(where).toEqual({
      status: TimesheetEntryStatus.APPROVED,
      OR: [
        {
          engagementAssignmentId: "asg1",
          approvedAt: firstApproval,
          approvedBy: "2002",
          paidPaymentReference: null,
        },
      ],
    });
  });

  it("leaves out an approval whose hours add up to zero, from the rows and the count", async () => {
    useEntries([
      entry({ id: "worked" }),
      entry({
        id: "day-off-1",
        hoursWorked: decimal("0.00"),
        approvedAt: secondApproval,
      }),
      entry({
        id: "day-off-2",
        workDate: utcDate("2026-10-06"),
        hoursWorked: decimal("0.00"),
        approvedAt: secondApproval,
      }),
    ]);

    const result = await service.findApprovedTimesheets(
      { page: 1, perPage: 20 },
      admin,
    );

    expect(result.data.map((row) => row.entryIds)).toEqual([["worked"]]);
    expect(result.meta.totalCount).toBe(1);
  });

  it("leaves hours left empty without a total or when finance is unavailable", async () => {
    financeService.getProcessedPaymentHoursByAssignmentIds.mockResolvedValue(
      null,
    );
    useEntries([
      entry(),
      entry({
        id: "entry2",
        assignment: assignment({ id: "asg2", totalHours: null }),
      }),
    ]);

    const result = await service.findApprovedTimesheets(
      { page: 1, perPage: 20 },
      admin,
    );

    expect(result.data.map((row) => row.hoursLeft)).toEqual([null, null]);
    // Only the assignment with a total is looked up.
    expect(
      financeService.getProcessedPaymentHoursByAssignmentIds,
    ).toHaveBeenCalledWith(["asg1"]);
  });

  it("reads hours left for every assignment on the page in one finance call", async () => {
    financeService.getProcessedPaymentHoursByAssignmentIds.mockResolvedValue(
      new Map([
        ["asg1", 40],
        ["asg2", 12.5],
      ]),
    );
    useEntries([
      entry(),
      entry({
        id: "entry2",
        assignment: assignment({
          id: "asg2",
          memberHandle: "kate",
          totalHours: 100,
        }),
      }),
      entry({
        id: "entry3",
        assignment: assignment({
          id: "asg3",
          memberHandle: "zed",
          totalHours: 80,
        }),
      }),
    ]);

    const result = await service.findApprovedTimesheets(
      { page: 1, perPage: 20 },
      admin,
    );

    expect(result.data.map((row) => [row.assignmentId, row.hoursLeft])).toEqual(
      [
        ["asg1", 160],
        ["asg2", 87.5],
        // Finance returned nothing for this one, so it is shown as unavailable.
        ["asg3", null],
      ],
    );
    expect(
      financeService.getProcessedPaymentHoursByAssignmentIds,
    ).toHaveBeenCalledTimes(1);
    expect(
      financeService.getProcessedPaymentHoursByAssignmentIds.mock.calls[0][0],
    ).toEqual(expect.arrayContaining(["asg1", "asg2", "asg3"]));
  });

  it("falls back to the handle when approver names cannot be read", async () => {
    memberService.getMemberNamesByUserIds.mockRejectedValue(new Error("down"));
    useEntries([entry()]);

    const result = await service.findApprovedTimesheets(
      { page: 1, perPage: 20 },
      admin,
    );

    expect(result.data[0].approvedByName).toBeNull();
    expect(result.data[0].approvedByHandle).toBe("maryj");
  });
});
