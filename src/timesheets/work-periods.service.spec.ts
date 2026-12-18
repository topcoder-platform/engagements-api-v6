import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { UserRoles } from "../app-constants";
import { PaidWorkPeriodSource } from "./dto";
import { TimesheetAccessService } from "./timesheet-access.service";
import { WorkPeriodsService } from "./work-periods.service";

const utcDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const decimal = (value: string) => new Prisma.Decimal(value);

describe("WorkPeriodsService", () => {
  let service: WorkPeriodsService;
  let db: any;
  let access: TimesheetAccessService;
  let financeService: { getProcessedPaymentsByAssignmentIds: jest.Mock };
  let memberService: { getMemberHandlesByUserIds: jest.Mock };
  let projectService: { getMemberProjectIdsForUser: jest.Mock };

  const admin = { userId: "3003", handle: "admin", roles: [UserRoles.Admin] };
  const talentManager = {
    userId: "4004",
    handle: "tm",
    roles: [UserRoles.TalentManager],
  };

  const assignment = (overrides: Record<string, unknown> = {}) => ({
    id: "asg1",
    engagementId: "eng1",
    memberId: "1001",
    memberHandle: "johnsmith",
    engagement: { title: "Frontend Engineer", projectId: "100" },
    ...overrides,
  });

  const payment = (overrides: Record<string, unknown> = {}) => ({
    id: "win-1",
    assignmentId: "asg1",
    createdAt: new Date("2026-11-10T09:00:00.000Z"),
    createdBy: "2002",
    hoursWorked: 16,
    memberAmount: 800,
    challengeFee: 120,
    timesheetEntryIds: [],
    workPeriodStart: null,
    workPeriodEnd: null,
    ...overrides,
  });

  beforeEach(() => {
    db = {
      engagementAssignment: {
        findMany: jest.fn().mockResolvedValue([assignment()]),
      },
      engagementTimesheetEntry: { findMany: jest.fn().mockResolvedValue([]) },
      engagementManager: { findMany: jest.fn() },
    };
    access = new TimesheetAccessService(db);
    financeService = {
      getProcessedPaymentsByAssignmentIds: jest.fn().mockResolvedValue([]),
    };
    memberService = {
      getMemberHandlesByUserIds: jest
        .fn()
        .mockResolvedValue(new Map([["2002", "maryj"]])),
    };
    projectService = {
      getMemberProjectIdsForUser: jest.fn().mockResolvedValue(["100"]),
    };

    service = new WorkPeriodsService(
      db,
      access,
      financeService as any,
      memberService as any,
      projectService as any,
    );
  });

  describe("findPaidWorkPeriods", () => {
    it("lists a timesheet payment over all the entries it paid, with finance amounts and who paid", async () => {
      db.engagementTimesheetEntry.findMany
        // Payments with an entry inside the period.
        .mockResolvedValueOnce([{ paidPaymentReference: "win-1" }])
        // Every entry of those payments, including the one before the period.
        .mockResolvedValueOnce([
          {
            engagementAssignmentId: "asg1",
            paidPaymentReference: "win-1",
            paidAt: new Date("2026-11-10T09:00:05.000Z"),
            workDate: utcDate("2026-10-30"),
            hoursWorked: decimal("8.00"),
          },
          {
            engagementAssignmentId: "asg1",
            paidPaymentReference: "win-1",
            paidAt: new Date("2026-11-10T09:00:05.000Z"),
            workDate: utcDate("2026-11-02"),
            hoursWorked: decimal("7.50"),
          },
        ])
        // Every reference on these assignments.
        .mockResolvedValueOnce([{ paidPaymentReference: "win-1" }]);
      financeService.getProcessedPaymentsByAssignmentIds.mockResolvedValue([
        payment({ timesheetEntryIds: ["e1", "e2"] }),
      ]);

      const result = await service.findPaidWorkPeriods(
        { page: 1, perPage: 20, fromDate: "2026-11-01", toDate: "2026-11-15" },
        admin,
      );

      expect(
        db.engagementTimesheetEntry.findMany.mock.calls[0][0].where,
      ).toEqual({
        engagementAssignmentId: { in: ["asg1"] },
        paidPaymentReference: { not: null },
        workDate: { gte: utcDate("2026-11-01"), lte: utcDate("2026-11-15") },
      });
      expect(result.financeAvailable).toBe(true);
      expect(result.data).toEqual([
        {
          id: "timesheet:asg1:win-1",
          source: PaidWorkPeriodSource.TIMESHEET,
          paymentId: "win-1",
          engagementId: "eng1",
          engagementTitle: "Frontend Engineer",
          projectId: "100",
          assignmentId: "asg1",
          assigneeId: "1001",
          assigneeHandle: "johnsmith",
          workPeriodStart: "2026-10-30",
          workPeriodEnd: "2026-11-02",
          paidAt: new Date("2026-11-10T09:00:05.000Z"),
          paidBy: "2002",
          paidByHandle: "maryj",
          hours: 15.5,
          memberPaymentAmount: 800,
          challengeFee: 120,
        },
      ]);
    });

    it("lists a payment made without timesheets on its paid date, when that falls in the period", async () => {
      financeService.getProcessedPaymentsByAssignmentIds.mockResolvedValue([
        payment({ id: "win-in" }),
        payment({
          id: "win-last-day",
          createdAt: new Date("2026-11-15T23:59:00.000Z"),
        }),
        payment({
          id: "win-after",
          createdAt: new Date("2026-11-16T00:00:00.000Z"),
        }),
      ]);

      const result = await service.findPaidWorkPeriods(
        { page: 1, perPage: 20, fromDate: "2026-11-01", toDate: "2026-11-15" },
        admin,
      );

      expect(
        result.data.map((row) => [
          row.paymentId,
          row.workPeriodStart,
          row.workPeriodEnd,
          row.source,
        ]),
      ).toEqual([
        [
          "win-last-day",
          "2026-11-15",
          "2026-11-15",
          PaidWorkPeriodSource.ASSIGNMENT,
        ],
        ["win-in", "2026-11-10", "2026-11-10", PaidWorkPeriodSource.ASSIGNMENT],
      ]);
    });

    it("shows the work period a payment made without timesheets was made for, and filters on it", async () => {
      financeService.getProcessedPaymentsByAssignmentIds.mockResolvedValue([
        // Paid after the filter, for a period that overlaps it.
        payment({
          id: "win-period",
          createdAt: new Date("2026-12-20T09:00:00.000Z"),
          workPeriodStart: "2026-12-10",
          workPeriodEnd: "2026-12-16",
        }),
        // Paid inside the filter, for a period before it.
        payment({
          id: "win-before",
          createdAt: new Date("2026-12-05T09:00:00.000Z"),
          workPeriodStart: "2026-11-20",
          workPeriodEnd: "2026-11-30",
        }),
        // Records no period: its paid date still stands in.
        payment({
          id: "win-no-period",
          createdAt: new Date("2026-12-03T09:00:00.000Z"),
        }),
      ]);

      const result = await service.findPaidWorkPeriods(
        { page: 1, perPage: 20, fromDate: "2026-12-01", toDate: "2026-12-15" },
        admin,
      );

      expect(
        result.data.map((row) => [
          row.paymentId,
          row.workPeriodStart,
          row.workPeriodEnd,
        ]),
      ).toEqual([
        ["win-period", "2026-12-10", "2026-12-16"],
        ["win-no-period", "2026-12-03", "2026-12-03"],
      ]);
    });

    it("never lists a timesheet payment again as one made without timesheets", async () => {
      db.engagementTimesheetEntry.findMany
        .mockResolvedValueOnce([]) // nothing paid inside the period
        .mockResolvedValueOnce([{ paidPaymentReference: "win-old" }]); // but it is a timesheet payment
      financeService.getProcessedPaymentsByAssignmentIds.mockResolvedValue([
        payment({ id: "win-old" }),
        payment({ id: "win-flagged", timesheetEntryIds: ["e9"] }),
      ]);

      const result = await service.findPaidWorkPeriods(
        { page: 1, perPage: 20 },
        admin,
      );

      expect(result.data).toEqual([]);
    });

    it("still lists timesheet payments, without amounts, when finance cannot be read", async () => {
      db.engagementTimesheetEntry.findMany
        .mockResolvedValueOnce([{ paidPaymentReference: "win-1" }])
        .mockResolvedValueOnce([
          {
            engagementAssignmentId: "asg1",
            paidPaymentReference: "win-1",
            paidAt: new Date("2026-11-10T09:00:05.000Z"),
            workDate: utcDate("2026-11-02"),
            hoursWorked: decimal("8.00"),
          },
        ])
        .mockResolvedValueOnce([{ paidPaymentReference: "win-1" }]);
      financeService.getProcessedPaymentsByAssignmentIds.mockResolvedValue(
        null,
      );

      const result = await service.findPaidWorkPeriods(
        { page: 1, perPage: 20 },
        admin,
      );

      expect(result.financeAvailable).toBe(false);
      expect(result.data[0]).toMatchObject({
        paymentId: null,
        paidByHandle: null,
        memberPaymentAmount: null,
        challengeFee: null,
        hours: 8,
      });
    });

    it("filters assignments by engagement, assignee and test projects", async () => {
      process.env.TEST_PROJECT_IDS = "999";

      await service.findPaidWorkPeriods(
        {
          page: 1,
          perPage: 20,
          engagement: "Frontend",
          assignee: "john",
          excludeTestProjects: true,
        },
        admin,
      );

      expect(db.engagementAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            memberHandle: { contains: "john", mode: "insensitive" },
            engagement: {
              title: { contains: "Frontend", mode: "insensitive" },
              projectId: { notIn: ["999"] },
            },
          },
        }),
      );
      delete process.env.TEST_PROJECT_IDS;
    });

    it("scopes a TM to their projects and shows nothing when those cannot be read", async () => {
      await service.findPaidWorkPeriods(
        { page: 1, perPage: 20 },
        talentManager,
      );

      expect(db.engagementAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { engagement: { projectId: { in: ["100"] } } },
        }),
      );

      projectService.getMemberProjectIdsForUser.mockResolvedValue([]);
      db.engagementAssignment.findMany.mockClear();

      const result = await service.findPaidWorkPeriods(
        { page: 1, perPage: 20 },
        talentManager,
      );

      expect(result.data).toEqual([]);
      expect(db.engagementAssignment.findMany).not.toHaveBeenCalled();
    });

    it("refuses callers who are neither administrators nor TMs", async () => {
      await expect(
        service.findPaidWorkPeriods(
          { page: 1, perPage: 20 },
          { userId: "1", roles: ["Topcoder User"] },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("rejects an inverted work period", async () => {
      await expect(
        service.findPaidWorkPeriods(
          {
            page: 1,
            perPage: 20,
            fromDate: "2026-11-15",
            toDate: "2026-11-01",
          },
          admin,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects a work period longer than 45 days", async () => {
      await expect(
        service.findPaidWorkPeriods(
          {
            page: 1,
            perPage: 20,
            fromDate: "2026-10-01",
            toDate: "2026-11-15",
          },
          admin,
        ),
      ).rejects.toThrow("The work period cannot span more than 45 days.");
    });
  });

  describe("findPaidWorkPeriods paid date filter and totals", () => {
    const entry = (reference: string, workDate: string, paidAt: string) => ({
      engagementAssignmentId: "asg1",
      paidPaymentReference: reference,
      paidAt: new Date(paidAt),
      workDate: utcDate(workDate),
      hoursWorked: decimal("8.00"),
    });

    it("lists the payments made inside the paid date range", async () => {
      db.engagementTimesheetEntry.findMany
        // Payments with an entry paid inside the range.
        .mockResolvedValueOnce([{ paidPaymentReference: "win-ts" }])
        .mockResolvedValueOnce([
          entry("win-ts", "2026-10-20", "2026-11-05T10:00:00.000Z"),
        ])
        .mockResolvedValueOnce([{ paidPaymentReference: "win-ts" }]);
      financeService.getProcessedPaymentsByAssignmentIds.mockResolvedValue([
        payment({ id: "win-ts", timesheetEntryIds: ["e1"] }),
        payment({
          id: "win-in",
          createdAt: new Date("2026-11-30T23:59:00.000Z"),
        }),
        payment({
          id: "win-out",
          createdAt: new Date("2026-12-01T00:00:00.000Z"),
        }),
      ]);

      const result = await service.findPaidWorkPeriods(
        {
          page: 1,
          perPage: 20,
          paidFromDate: "2026-11-01",
          paidToDate: "2026-11-30",
        },
        admin,
      );

      expect(
        db.engagementTimesheetEntry.findMany.mock.calls[0][0].where,
      ).toEqual({
        engagementAssignmentId: { in: ["asg1"] },
        paidPaymentReference: { not: null },
        paidAt: { gte: utcDate("2026-11-01"), lt: utcDate("2026-12-01") },
      });
      expect(result.data.map((row) => row.id)).toEqual([
        "payment:win-in",
        "timesheet:asg1:win-ts",
      ]);
    });

    it("lists rows matching either the work period or the paid date range", async () => {
      db.engagementTimesheetEntry.findMany
        // Payments with an entry in the work period.
        .mockResolvedValueOnce([{ paidPaymentReference: "win-work" }])
        // Payments with an entry paid inside the paid date range.
        .mockResolvedValueOnce([{ paidPaymentReference: "win-paid" }])
        .mockResolvedValueOnce([
          entry("win-paid", "2026-10-20", "2026-11-05T10:00:00.000Z"),
          entry("win-work", "2026-12-02", "2026-12-16T10:00:00.000Z"),
        ])
        .mockResolvedValueOnce([
          { paidPaymentReference: "win-work" },
          { paidPaymentReference: "win-paid" },
        ]);
      financeService.getProcessedPaymentsByAssignmentIds.mockResolvedValue([
        payment({ id: "win-work", timesheetEntryIds: ["e1"] }),
        payment({ id: "win-paid", timesheetEntryIds: ["e2"] }),
        // Paid on a day in the work period, or in the paid date range: both listed.
        payment({
          id: "win-dec",
          createdAt: new Date("2026-12-10T09:00:00.000Z"),
        }),
        payment({
          id: "win-nov",
          createdAt: new Date("2026-11-20T09:00:00.000Z"),
        }),
        // In neither range.
        payment({
          id: "win-oct",
          createdAt: new Date("2026-10-20T09:00:00.000Z"),
        }),
      ]);

      const result = await service.findPaidWorkPeriods(
        {
          page: 1,
          perPage: 20,
          fromDate: "2026-12-01",
          toDate: "2026-12-15",
          paidFromDate: "2026-11-01",
          paidToDate: "2026-11-30",
        },
        admin,
      );

      expect(result.data.map((row) => row.id)).toEqual([
        "timesheet:asg1:win-work",
        "payment:win-dec",
        "payment:win-nov",
        "timesheet:asg1:win-paid",
      ]);
    });

    it("adds up the amounts of every matching row, not just the page", async () => {
      financeService.getProcessedPaymentsByAssignmentIds.mockResolvedValue([
        payment({ id: "win-1", memberAmount: 800.1, challengeFee: 120.2 }),
        payment({
          id: "win-2",
          createdAt: new Date("2026-11-11T09:00:00.000Z"),
          memberAmount: 400.2,
          challengeFee: null,
        }),
      ]);

      const result = await service.findPaidWorkPeriods(
        { page: 1, perPage: 1 },
        admin,
      );

      expect(result.data).toHaveLength(1);
      expect(result.totals).toEqual({
        memberPaymentAmount: 1200.3,
        challengeFee: 120.2,
        total: 1320.5,
      });
    });

    it("has no totals when finance cannot be read", async () => {
      financeService.getProcessedPaymentsByAssignmentIds.mockResolvedValue(
        null,
      );

      const result = await service.findPaidWorkPeriods(
        { page: 1, perPage: 20 },
        admin,
      );

      expect(result.totals).toBeNull();
    });

    it("rejects an inverted paid date range", async () => {
      await expect(
        service.findPaidWorkPeriods(
          {
            page: 1,
            perPage: 20,
            paidFromDate: "2026-11-15",
            paidToDate: "2026-11-01",
          },
          admin,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects a paid date range longer than 45 days", async () => {
      await expect(
        service.findPaidWorkPeriods(
          {
            page: 1,
            perPage: 20,
            paidFromDate: "2026-10-01",
            paidToDate: "2026-11-15",
          },
          admin,
        ),
      ).rejects.toThrow("The paid date range cannot span more than 45 days.");
    });
  });

  describe("findWorkPeriodSummary", () => {
    const entry = (
      assignmentId: string,
      day: string,
      status: string,
      paidPaymentReference: string | null = null,
    ) => ({
      engagementAssignmentId: assignmentId,
      workDate: utcDate(day),
      status,
      paidPaymentReference,
    });

    it("splits each assignment's period into runs of the same state, grouped by engagement", async () => {
      db.engagementAssignment.findMany.mockResolvedValue([
        assignment({
          id: "asg-b",
          engagementId: "eng-b",
          memberHandle: "janedoe",
          startDate: new Date("2026-11-05T00:00:00.000Z"),
          endDate: null,
          engagement: { title: "Beta", projectId: "100" },
        }),
        assignment({
          id: "asg-a",
          engagementId: "eng-a",
          startDate: null,
          endDate: null,
          engagement: { title: "Alpha", projectId: "100" },
        }),
      ]);
      db.engagementTimesheetEntry.findMany.mockResolvedValue([
        ...["02", "03", "04", "05", "06"].map((day) =>
          entry("asg-a", `2026-11-${day}`, "APPROVED", "win-1"),
        ),
        ...["09", "10", "11"].map((day) =>
          entry("asg-a", `2026-11-${day}`, "SUBMITTED"),
        ),
        entry("asg-b", "2026-11-05", "APPROVED"),
        entry("asg-b", "2026-11-06", "APPROVED"),
        // Saturday with submitted work shows; weekends without work do not split a run.
        entry("asg-b", "2026-11-07", "SUBMITTED"),
        entry("asg-b", "2026-11-09", "DRAFT"),
      ]);

      const result = await service.findWorkPeriodSummary(
        { page: 1, perPage: 20, fromDate: "2026-11-02", toDate: "2026-11-13" },
        admin,
      );

      expect(
        result.data.map((row) => [row.engagementTitle, row.periods]),
      ).toEqual([
        [
          "Alpha",
          [
            { start: "2026-11-02", end: "2026-11-06", status: "PAID" },
            {
              start: "2026-11-09",
              end: "2026-11-11",
              status: "PENDING_APPROVAL",
            },
            { start: "2026-11-12", end: "2026-11-13", status: "NOT_SUBMITTED" },
          ],
        ],
        [
          "Beta",
          [
            { start: "2026-11-05", end: "2026-11-06", status: "APPROVED" },
            {
              start: "2026-11-07",
              end: "2026-11-07",
              status: "PENDING_APPROVAL",
            },
            { start: "2026-11-09", end: "2026-11-13", status: "NOT_SUBMITTED" },
          ],
        ],
      ]);
      expect(result.meta.totalCount).toBe(2);
      expect(db.engagementAssignment.findMany.mock.calls[0][0].where).toEqual({
        status: { in: ["ASSIGNED", "COMPLETED", "TERMINATED"] },
        AND: [
          {
            OR: [
              { startDate: null },
              { startDate: { lt: utcDate("2026-11-14") } },
            ],
          },
          {
            OR: [
              { endDate: null },
              { endDate: { gte: utcDate("2026-11-02") } },
            ],
          },
        ],
      });
    });

    it("leaves out an assignment that covers only a weekend of the period", async () => {
      db.engagementAssignment.findMany.mockResolvedValue([
        assignment({
          startDate: new Date("2026-11-07T00:00:00.000Z"),
          endDate: new Date("2026-11-08T00:00:00.000Z"),
        }),
      ]);

      const result = await service.findWorkPeriodSummary(
        { page: 1, perPage: 20, fromDate: "2026-11-02", toDate: "2026-11-13" },
        admin,
      );

      expect(result.data).toEqual([]);
    });

    it.each([
      [{}],
      [{ fromDate: "2026-11-02" }],
      [{ fromDate: "2026-11-01", toDate: "2026-12-16" }],
    ])("rejects the work period %p", async (range) => {
      await expect(
        service.findWorkPeriodSummary(
          { page: 1, perPage: 20, ...range },
          admin,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
