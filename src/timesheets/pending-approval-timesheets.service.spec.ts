import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma, TimesheetEntryStatus } from "@prisma/client";
import { Scopes, UserRoles } from "../app-constants";
import { PendingApprovalTimesheetsService } from "./pending-approval-timesheets.service";
import { TimesheetAccessService } from "./timesheet-access.service";

const decimal = (value: string | number) => new Prisma.Decimal(value);
const utcDate = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe("PendingApprovalTimesheetsService", () => {
  let service: PendingApprovalTimesheetsService;
  let db: any;
  let access: TimesheetAccessService;
  let emailService: {
    isApprovalReminderConfigured: jest.Mock;
    sendApprovalReminderEmail: jest.Mock;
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

  const firstSubmission = new Date("2026-10-10T09:00:00.000Z");
  const secondSubmission = new Date("2026-10-17T09:00:00.000Z");

  const assignment = (overrides: Record<string, unknown> = {}) => ({
    id: "asg1",
    engagementId: "eng1",
    memberId: "1001",
    memberHandle: "johnsmith",
    engagement: { title: "Senior Frontend Engineer", projectId: "100" },
    ...overrides,
  });

  const entry = (overrides: Record<string, unknown> = {}) => ({
    id: "entry1",
    workDate: utcDate("2026-10-05"),
    hoursWorked: decimal("8.00"),
    submittedAt: firstSubmission,
    submittedBy: "1001",
    assignment: assignment(),
    ...overrides,
  });

  const managers = new Map([
    [
      "eng1",
      [
        { userId: "2002", handle: "maryj", name: "Mary Jones" },
        { userId: "2003", handle: "petek", name: null },
      ],
    ],
    ["eng2", [{ userId: "2002", handle: "maryj", name: "Mary Jones" }]],
  ]);

  beforeEach(() => {
    db = {
      engagementTimesheetEntry: { findMany: jest.fn().mockResolvedValue([]) },
      engagementAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      engagementManager: { findMany: jest.fn() },
      engagementTimesheetReminder: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    access = new TimesheetAccessService(db);
    jest.spyOn(access, "findActiveManagers").mockResolvedValue(managers);
    emailService = {
      isApprovalReminderConfigured: jest.fn().mockReturnValue(true),
      sendApprovalReminderEmail: jest.fn().mockResolvedValue(true),
    };

    service = new PendingApprovalTimesheetsService(
      db,
      access,
      emailService as any,
    );
  });

  afterEach(() => {
    delete process.env.TEST_PROJECT_IDS;
  });

  describe("findPendingApprovals", () => {
    it("groups submitted entries into one row per submission with the engagement's managers", async () => {
      db.engagementTimesheetEntry.findMany.mockResolvedValue([
        entry({ id: "e1", workDate: utcDate("2026-10-05") }),
        entry({
          id: "e2",
          workDate: utcDate("2026-10-06"),
          hoursWorked: decimal("7.25"),
        }),
        entry({
          id: "e3",
          workDate: utcDate("2026-10-12"),
          submittedAt: secondSubmission,
        }),
      ]);

      const result = await service.findPendingApprovals(
        { page: 1, perPage: 20 },
        admin,
      );

      expect(result.meta).toEqual({
        page: 1,
        perPage: 20,
        totalCount: 2,
        totalPages: 1,
      });
      expect(result.data[0]).toEqual({
        id: `asg1:${firstSubmission.toISOString()}:1001`,
        engagementId: "eng1",
        engagementTitle: "Senior Frontend Engineer",
        projectId: "100",
        assignmentId: "asg1",
        assigneeId: "1001",
        assigneeHandle: "johnsmith",
        workPeriodStart: "2026-10-05",
        workPeriodEnd: "2026-10-06",
        submittedAt: firstSubmission,
        hours: 15.25,
        entryIds: ["e1", "e2"],
        approvers: managers.get("eng1"),
        reminderSentAt: null,
      });
      expect(result.data[1]).toMatchObject({
        workPeriodStart: "2026-10-12",
        workPeriodEnd: "2026-10-12",
        submittedAt: secondSubmission,
        entryIds: ["e3"],
      });
      expect(db.engagementTimesheetEntry.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: TimesheetEntryStatus.SUBMITTED },
        }),
      );
    });

    it("keeps entries without submission metadata as rows of their own", async () => {
      db.engagementTimesheetEntry.findMany.mockResolvedValue([
        entry({ id: "e1", submittedAt: null, submittedBy: null }),
        entry({
          id: "e2",
          workDate: utcDate("2026-10-06"),
          submittedAt: null,
          submittedBy: null,
        }),
        entry({ id: "e3", workDate: utcDate("2026-10-07") }),
      ]);

      const result = await service.findPendingApprovals(
        { page: 1, perPage: 20 },
        admin,
      );

      expect(result.data.map((row) => [row.id, row.entryIds])).toEqual([
        [`asg1:${firstSubmission.toISOString()}:1001`, ["e3"]],
        ["asg1:entry:e1", ["e1"]],
        ["asg1:entry:e2", ["e2"]],
      ]);
      expect(result.data[1].submittedAt).toBeNull();
    });

    it("returns no approvers for an engagement without managers", async () => {
      db.engagementTimesheetEntry.findMany.mockResolvedValue([
        entry({ assignment: assignment({ engagementId: "eng9" }) }),
      ]);

      const result = await service.findPendingApprovals(
        { page: 1, perPage: 20 },
        admin,
      );

      expect(result.data[0].approvers).toEqual([]);
    });

    it("filters by engagement title and work period", async () => {
      await service.findPendingApprovals(
        {
          engagement: "Frontend",
          fromDate: "2026-10-01",
          toDate: "2026-10-31",
          page: 1,
          perPage: 20,
        },
        admin,
      );

      expect(db.engagementTimesheetEntry.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: TimesheetEntryStatus.SUBMITTED,
            workDate: {
              gte: utcDate("2026-10-01"),
              lte: utcDate("2026-10-31"),
            },
            assignment: {
              engagement: {
                title: { contains: "Frontend", mode: "insensitive" },
              },
            },
          },
        }),
      );
    });

    it("leaves out test projects when asked", async () => {
      process.env.TEST_PROJECT_IDS = "999";

      await service.findPendingApprovals(
        { excludeTestProjects: true, page: 1, perPage: 20 },
        admin,
      );

      expect(db.engagementTimesheetEntry.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: TimesheetEntryStatus.SUBMITTED,
            assignment: { engagement: { projectId: { notIn: ["999"] } } },
          },
        }),
      );
    });

    it("rejects an inverted work period", async () => {
      await expect(
        service.findPendingApprovals(
          {
            fromDate: "2026-10-31",
            toDate: "2026-10-01",
            page: 1,
            perPage: 20,
          } as any,
          admin,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects a work period longer than 45 days, and accepts 45", async () => {
      await expect(
        service.findPendingApprovals(
          {
            fromDate: "2026-10-01",
            toDate: "2026-11-15",
            page: 1,
            perPage: 20,
          } as any,
          admin,
        ),
      ).rejects.toThrow("The work period cannot span more than 45 days.");
      await expect(
        service.findPendingApprovals(
          {
            fromDate: "2026-10-01",
            toDate: "2026-11-14",
            page: 1,
            perPage: 20,
          } as any,
          admin,
        ),
      ).resolves.toBeDefined();
    });

    it("shows the last reminder sent since the submission", async () => {
      const reminder = new Date("2026-10-15T08:00:00.000Z");
      db.engagementTimesheetEntry.findMany.mockResolvedValue([
        entry({ id: "e1" }),
        entry({
          id: "e2",
          workDate: utcDate("2026-10-12"),
          submittedAt: secondSubmission,
        }),
      ]);
      db.engagementTimesheetReminder.findMany.mockResolvedValue([
        { engagementAssignmentId: "asg1", sentAt: reminder },
      ]);

      const result = await service.findPendingApprovals(
        { page: 1, perPage: 20 },
        admin,
      );

      expect(db.engagementTimesheetReminder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { engagementAssignmentId: { in: ["asg1"] }, type: "APPROVAL" },
        }),
      );
      // Sent after the first submission; the second was submitted after it.
      expect(
        result.data.map((row) => [row.entryIds, row.reminderSentAt]),
      ).toEqual([
        [["e1"], reminder],
        [["e2"], null],
      ]);
    });

    it("lists the oldest submission first, then entries without a submission time", async () => {
      db.engagementTimesheetEntry.findMany.mockResolvedValue([
        entry({
          id: "newest",
          submittedAt: secondSubmission,
          assignment: assignment({
            engagement: { title: "A Engagement", projectId: "100" },
          }),
        }),
        entry({ id: "unsubmitted", submittedAt: null, submittedBy: null }),
        entry({
          id: "oldest",
          assignment: assignment({
            id: "asg2",
            engagement: { title: "Z Engagement", projectId: "100" },
          }),
        }),
      ]);

      const result = await service.findPendingApprovals(
        { page: 1, perPage: 20 },
        admin,
      );

      expect(result.data.map((row) => row.entryIds)).toEqual([
        ["oldest"],
        ["newest"],
        ["unsubmitted"],
      ]);
    });

    it("lists the newest submission first when asked, still with entries without a submission time last", async () => {
      db.engagementTimesheetEntry.findMany.mockResolvedValue([
        entry({ id: "unsubmitted", submittedAt: null, submittedBy: null }),
        entry({ id: "oldest" }),
        entry({
          id: "newest",
          workDate: utcDate("2026-10-12"),
          submittedAt: secondSubmission,
        }),
      ]);

      const result = await service.findPendingApprovals(
        { page: 1, perPage: 20, sortOrder: "desc" },
        admin,
      );

      expect(result.data.map((row) => row.entryIds)).toEqual([
        ["newest"],
        ["oldest"],
        ["unsubmitted"],
      ]);
    });

    it("paginates the grouped rows", async () => {
      db.engagementTimesheetEntry.findMany.mockResolvedValue([
        entry({ id: "e1" }),
        entry({
          id: "e2",
          workDate: utcDate("2026-10-12"),
          submittedAt: secondSubmission,
        }),
      ]);

      const result = await service.findPendingApprovals(
        { page: 2, perPage: 1 },
        admin,
      );

      expect(result.meta).toEqual({
        page: 2,
        perPage: 1,
        totalCount: 2,
        totalPages: 2,
      });
      expect(result.data.map((row) => row.entryIds)).toEqual([["e2"]]);
    });

    it("allows a machine token with the manage scope", async () => {
      await expect(
        service.findPendingApprovals({ page: 1, perPage: 20 } as any, {
          isMachine: true,
          scopes: [Scopes.ManageTimesheets],
        }),
      ).resolves.toBeDefined();
    });

    it("refuses anyone who is not an administrator", async () => {
      await expect(
        service.findPendingApprovals(
          { page: 1, perPage: 20 } as any,
          talentManager,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(db.engagementTimesheetEntry.findMany).not.toHaveBeenCalled();
    });
  });

  describe("sendReminders", () => {
    beforeEach(() => {
      db.engagementAssignment.findMany.mockResolvedValue([
        {
          id: "asg1",
          engagementId: "eng1",
          engagement: { title: "Senior Frontend Engineer" },
        },
        {
          id: "asg2",
          engagementId: "eng2",
          engagement: { title: "Data Engineer" },
        },
        {
          id: "asg3",
          engagementId: "eng3",
          engagement: { title: "Designer" },
        },
      ]);
    });

    it("emails each manager of the selected engagements once", async () => {
      emailService.sendApprovalReminderEmail.mockImplementation(
        (manager: { userId: string }) =>
          Promise.resolve(manager.userId !== "2003"),
      );

      const result = await service.sendReminders(
        { assignmentIds: ["asg1", "asg2", "asg3", "asg1", "stale"] },
        admin,
      );

      expect(db.engagementAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: { in: ["asg1", "asg2", "asg3", "stale"] },
            timesheetEntries: {
              some: { status: TimesheetEntryStatus.SUBMITTED },
            },
          },
        }),
      );
      expect(access.findActiveManagers).toHaveBeenCalledWith([
        "eng1",
        "eng2",
        "eng3",
      ]);
      expect(emailService.sendApprovalReminderEmail).toHaveBeenCalledTimes(2);
      expect(result).toEqual({
        sentCount: 1,
        recipients: [
          { userId: "2002", handle: "maryj", sent: true },
          { userId: "2003", handle: "petek", sent: false },
        ],
        engagementsWithoutManagers: [
          { engagementId: "eng3", engagementTitle: "Designer" },
        ],
        skippedAssignmentIds: ["stale"],
      });
      // eng3 has no manager, so its assignment was not reminded about.
      expect(db.engagementTimesheetReminder.createMany).toHaveBeenCalledWith({
        data: [
          {
            engagementAssignmentId: "asg1",
            type: "APPROVAL",
            sentBy: "3003",
          },
          {
            engagementAssignmentId: "asg2",
            type: "APPROVAL",
            sentBy: "3003",
          },
        ],
      });
    });

    it("fails clearly when the reminder template is not configured", async () => {
      emailService.isApprovalReminderConfigured.mockReturnValue(false);

      await expect(
        service.sendReminders({ assignmentIds: ["asg1"] }, admin),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(emailService.sendApprovalReminderEmail).not.toHaveBeenCalled();
    });

    it("refuses anyone who is not an administrator", async () => {
      await expect(
        service.sendReminders({ assignmentIds: ["asg1"] }, talentManager),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(emailService.sendApprovalReminderEmail).not.toHaveBeenCalled();
    });
  });
});
