import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ValidationPipe,
} from "@nestjs/common";
import {
  EngagementLeadStatus,
  EngagementLeadStatusInitiator,
  EngagementLeadType,
  EngagementModel,
  ExperienceLevel,
  LeadPriority,
  Prisma,
} from "@prisma/client";
import { EngagementLeadsService } from "./engagement-leads.service";
import {
  CreateEngagementLeadIntakeDto,
  CreateWiproDirectEngagementLeadIntakeDto,
  EngagementLeadQueryDto,
  EngagementLeadSortField,
  EngagementLeadStatusGroup,
  EngagementLeadStatusUpdate,
  UpdateEngagementLeadStatusDto,
} from "./dto";

jest.mock("nanoid", () => ({
  nanoid: () => "test-id",
}));

describe("EngagementLeadsService", () => {
  let service: EngagementLeadsService;
  let db: {
    engagementLead: {
      findMany: jest.Mock;
      count: jest.Mock;
      create: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
    };
  };
  let skillsService: { resolveSkillFilterValues: jest.Mock };
  let leadEmailService: {
    sendLeadSubmittedEmails: jest.Mock;
    sendLeadSubmissionConfirmationEmail: jest.Mock;
  };

  beforeEach(() => {
    db = {
      engagementLead: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockImplementation(({ data }) => ({
          ...data,
          notes: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        findUnique: jest.fn(),
        update: jest.fn().mockImplementation(({ where, data }) => ({
          id: where.id,
          ...data,
          notes: [],
        })),
      },
    };
    skillsService = {
      resolveSkillFilterValues: jest.fn().mockResolvedValue({
        skillIds: [],
        skillNamesById: new Map(),
        unresolvedNames: [],
      }),
    };
    leadEmailService = {
      sendLeadSubmittedEmails: jest.fn().mockResolvedValue(undefined),
      sendLeadSubmissionConfirmationEmail: jest
        .fn()
        .mockResolvedValue(undefined),
    };
    service = new EngagementLeadsService(
      db as any,
      skillsService as any,
      leadEmailService as any,
    );
  });

  describe("findAll", () => {
    it("applies accountName filter with case-insensitive contains", async () => {
      await service.findAll({
        page: 1,
        perPage: 10,
        accountName: "XYZ",
      } as EngagementLeadQueryDto);

      expect(db.engagementLead.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            accountName: {
              contains: "XYZ",
              mode: "insensitive",
            },
          },
        }),
      );
      expect(db.engagementLead.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            accountName: {
              contains: "XYZ",
              mode: "insensitive",
            },
          },
        }),
      );
    });

    it("applies smu, engagementModel, and roleTitle filters", async () => {
      await service.findAll({
        page: 1,
        perPage: 10,
        smu: "AMERICAS",
        engagementModel: EngagementModel.TIME_AND_MATERIAL,
        roleTitle: "PM",
      } as EngagementLeadQueryDto);

      expect(db.engagementLead.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            smu: {
              contains: "AMERICAS",
              mode: "insensitive",
            },
            engagementModel: EngagementModel.TIME_AND_MATERIAL,
            roleTitle: {
              contains: "PM",
              mode: "insensitive",
            },
          },
        }),
      );
    });

    it("applies leadType filter", async () => {
      await service.findAll({
        page: 1,
        perPage: 10,
        leadType: EngagementLeadType.WIPRO_DIRECT,
      });

      expect(db.engagementLead.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { leadType: EngagementLeadType.WIPRO_DIRECT },
        }),
      );
    });

    it("applies statusGroup NEW filter to submitted leads only", async () => {
      await service.findAll({
        page: 1,
        perPage: 10,
        statusGroup: [EngagementLeadStatusGroup.NEW],
      } as EngagementLeadQueryDto);

      expect(db.engagementLead.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: EngagementLeadStatus.SUBMITTED },
        }),
      );
    });

    it.each([
      EngagementLeadStatusGroup.SOURCING,
      EngagementLeadStatusGroup.UNDER_REVIEW,
      EngagementLeadStatusGroup.IN_PROGRESS,
      EngagementLeadStatusGroup.CONVERTED,
    ])(
      "applies statusGroup %s filter to leads in Sourcing, including retired statuses",
      async (statusGroup) => {
        await service.findAll({
          page: 1,
          perPage: 10,
          statusGroup: [statusGroup],
        });

        expect(db.engagementLead.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              status: {
                in: [
                  EngagementLeadStatus.SOURCING,
                  EngagementLeadStatus.QUALIFIED,
                  EngagementLeadStatus.CONVERTED,
                ],
              },
            },
          }),
        );
      },
    );

    it.each([
      [EngagementLeadStatusGroup.SCREENING, EngagementLeadStatus.SCREENING],
      [EngagementLeadStatusGroup.FULFILLED, EngagementLeadStatus.FULFILLED],
      [
        EngagementLeadStatusGroup.PARTIALLY_FULFILLED,
        EngagementLeadStatus.PARTIALLY_FULFILLED,
      ],
      [
        EngagementLeadStatusGroup.ON_HOLD_SOURCING,
        EngagementLeadStatus.ON_HOLD_SOURCING,
      ],
      [
        EngagementLeadStatusGroup.ON_HOLD_SCREENING,
        EngagementLeadStatus.ON_HOLD_SCREENING,
      ],
      [
        EngagementLeadStatusGroup.LOST_SOURCING,
        EngagementLeadStatus.LOST_SOURCING,
      ],
      [
        EngagementLeadStatusGroup.LOST_SCREENING,
        EngagementLeadStatus.LOST_SCREENING,
      ],
    ])(
      "applies statusGroup %s filter to %s leads",
      async (statusGroup, status) => {
        await service.findAll({
          page: 1,
          perPage: 10,
          statusGroup: [statusGroup],
        });

        expect(db.engagementLead.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { status } }),
        );
      },
    );

    it.each([
      [
        EngagementLeadStatusGroup.ON_HOLD,
        [
          EngagementLeadStatus.ON_HOLD_SOURCING,
          EngagementLeadStatus.ON_HOLD_SCREENING,
        ],
      ],
      [
        EngagementLeadStatusGroup.LOST,
        [
          EngagementLeadStatus.LOST_SOURCING,
          EngagementLeadStatus.LOST_SCREENING,
        ],
      ],
      [
        EngagementLeadStatusGroup.DECLINED,
        [
          EngagementLeadStatus.LOST_SOURCING,
          EngagementLeadStatus.LOST_SCREENING,
        ],
      ],
    ])(
      "applies statusGroup %s filter to both stages",
      async (statusGroup, statuses) => {
        await service.findAll({
          page: 1,
          perPage: 10,
          statusGroup: [statusGroup],
        });

        expect(db.engagementLead.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { status: { in: statuses } } }),
        );
      },
    );

    it("ORs the statuses of several status groups", async () => {
      await service.findAll({
        page: 1,
        perPage: 10,
        statusGroup: [
          EngagementLeadStatusGroup.NEW,
          EngagementLeadStatusGroup.SOURCING,
          EngagementLeadStatusGroup.LOST_SCREENING,
        ],
      });

      expect(db.engagementLead.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: {
              in: [
                EngagementLeadStatus.SUBMITTED,
                EngagementLeadStatus.SOURCING,
                EngagementLeadStatus.QUALIFIED,
                EngagementLeadStatus.CONVERTED,
                EngagementLeadStatus.LOST_SCREENING,
              ],
            },
          },
        }),
      );
    });

    it("applies explicit status and priority filters", async () => {
      await service.findAll({
        page: 1,
        perPage: 10,
        status: EngagementLeadStatus.SUBMITTED,
        priority: LeadPriority.HIGH,
        experienceLevel: ExperienceLevel.SENIOR,
      } as EngagementLeadQueryDto);

      expect(db.engagementLead.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: EngagementLeadStatus.SUBMITTED,
            priority: LeadPriority.HIGH,
            experienceLevel: ExperienceLevel.SENIOR,
          },
        }),
      );
    });

    it("applies sortBy and sortOrder", async () => {
      await service.findAll({
        page: 1,
        perPage: 10,
        sortBy: EngagementLeadSortField.PREFERRED_START_DATE,
        sortOrder: "asc",
      } as EngagementLeadQueryDto);

      expect(db.engagementLead.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { preferredStartDate: { sort: "asc", nulls: "last" } },
        }),
      );
    });

    it("sorts leads without a priority last", async () => {
      await service.findAll({
        page: 1,
        perPage: 10,
        sortBy: EngagementLeadSortField.PRIORITY,
        sortOrder: "desc",
      });

      expect(db.engagementLead.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { priority: { sort: "desc", nulls: "last" } },
        }),
      );
    });
  });

  describe("createFromIntake", () => {
    it("stores a null priority when the intake does not provide one", async () => {
      const result = await service.createFromIntake({
        workEmail: "john.doe@wipro.com",
        accountName: "ABC Bank",
        smu: "EURP",
        roleTitle: "QA Engineer",
        jobDescription: "Test the product.",
        requiredSkills: ["Java"],
        experienceLevel: ExperienceLevel.MID,
        minYearsExperience: 3,
        resourcesRequired: 1,
        preferredStartDate: "2026-11-01T00:00:00.000Z",
        engagementDuration: "6 months",
        workingHoursPerDay: 8,
        timeZoneRequirement: "IST",
        remoteWorkAccepted: true,
        maximumCost: "USD 100/hour",
      });

      expect(db.engagementLead.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          leadType: EngagementLeadType.WIPRO_CONSUMPTION,
          priority: null,
        }),
        include: { notes: { orderBy: { createdAt: "asc" } } },
      });
      expect(result.priority).toBeNull();
      expect(leadEmailService.sendLeadSubmittedEmails).toHaveBeenCalledWith({
        id: "test-id",
        leadType: EngagementLeadType.WIPRO_CONSUMPTION,
        accountName: "ABC Bank",
        roleTitle: "QA Engineer",
      });
      expect(
        leadEmailService.sendLeadSubmissionConfirmationEmail,
      ).toHaveBeenCalledWith({
        id: "test-id",
        leadType: EngagementLeadType.WIPRO_CONSUMPTION,
        accountName: "ABC Bank",
        roleTitle: "QA Engineer",
        workEmail: "john.doe@wipro.com",
      });
    });

    it("stores a null experience level now that the form no longer asks for it", async () => {
      await service.createFromIntake({
        workEmail: "john.doe@wipro.com",
        accountName: "ABC Bank",
        smu: "EURP",
        roleTitle: "QA Engineer",
        jobDescription: "Test the product.",
        requiredSkills: ["Java"],
        minYearsExperience: 3,
        resourcesRequired: 1,
        preferredStartDate: "2026-11-01T00:00:00.000Z",
        engagementDuration: "6 months",
        workingHoursPerDay: 8,
        timeZoneRequirement: "IST",
        remoteWorkAccepted: true,
        maximumCost: "USD 100/hour",
      });

      expect(db.engagementLead.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ experienceLevel: null }),
        }),
      );
    });

    it("stores the maximum cost in place of the engagement model and bill rate", async () => {
      await service.createFromIntake({
        workEmail: "john.doe@wipro.com",
        accountName: "ABC Bank",
        smu: "EURP",
        roleTitle: "QA Engineer",
        jobDescription: "Test the product.",
        requiredSkills: ["Java", "Custom Framework"],
        minYearsExperience: 3,
        resourcesRequired: 1,
        preferredStartDate: "2026-11-01T00:00:00.000Z",
        engagementDuration: "6 months",
        workingHoursPerDay: 8,
        timeZoneRequirement: "IST",
        remoteWorkAccepted: true,
        maximumCost: "  USD 100/hour  ",
      });

      expect(db.engagementLead.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            billRateAmount: null,
            billRateCurrency: null,
            engagementModel: null,
            maximumCost: "USD 100/hour",
            requiredSkills: ["Java", "Custom Framework"],
          }),
        }),
      );
    });
  });

  describe("updateStatus", () => {
    const REASON = "Customer chose another vendor.";
    const S = EngagementLeadStatus;
    const U = EngagementLeadStatusUpdate;
    const I = EngagementLeadStatusInitiator;
    // On Hold and Lost need a reason and who initiated them.
    const ON_HOLD_OR_LOST = { reason: REASON, initiatedBy: I.ACCOUNT };

    function mockLead(status: EngagementLeadStatus) {
      db.engagementLead.findUnique.mockResolvedValue({ id: "lead-1", status });
    }

    it.each([
      [S.SUBMITTED, U.SOURCING, S.SOURCING],
      [S.SUBMITTED, U.SCREENING, S.SCREENING],
      [S.SOURCING, U.SCREENING, S.SCREENING],
      [S.SCREENING, U.SOURCING, S.SOURCING],
      [S.SCREENING, U.FULFILLED, S.FULFILLED],
      [S.FULFILLED, U.NEW, S.SUBMITTED],
      [S.LOST_SCREENING, U.PARTIALLY_FULFILLED, S.PARTIALLY_FULFILLED],
      [S.PARTIALLY_FULFILLED, U.SCREENING, S.SCREENING],
      [S.ON_HOLD_SCREENING, U.SOURCING, S.SOURCING],
      [S.CONVERTED, U.FULFILLED, S.FULFILLED],
    ])("moves a %s lead to %s as %s", async (current, requested, saved) => {
      mockLead(current);

      const result = await service.updateStatus(
        "lead-1",
        { status: requested },
        "tm-1",
      );

      expect(db.engagementLead.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "lead-1", status: current },
          data: {
            status: saved,
            rejectionReason: null,
            onHoldReason: null,
            statusInitiatedBy: null,
            updatedBy: "tm-1",
          },
        }),
      );
      expect(result.status).toBe(saved);
    });

    it.each([
      [S.SOURCING, S.ON_HOLD_SOURCING, I.TOPCODER],
      [S.SCREENING, S.ON_HOLD_SCREENING, I.ACCOUNT],
      [S.LOST_SCREENING, S.ON_HOLD_SCREENING, I.ACCOUNT],
      [S.QUALIFIED, S.ON_HOLD_SOURCING, I.TOPCODER],
    ])(
      "puts a %s lead on hold as %s with the reason and initiator %s",
      async (current, saved, initiatedBy) => {
        mockLead(current);

        await service.updateStatus(
          "lead-1",
          { status: U.ON_HOLD, reason: `  ${REASON}  `, initiatedBy },
          "tm-1",
        );

        expect(db.engagementLead.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: {
              status: saved,
              rejectionReason: null,
              onHoldReason: REASON,
              statusInitiatedBy: initiatedBy,
              updatedBy: "tm-1",
            },
          }),
        );
      },
    );

    it.each([
      [S.SOURCING, U.LOST, S.LOST_SOURCING, I.ACCOUNT],
      [S.ON_HOLD_SCREENING, U.LOST, S.LOST_SCREENING, I.TOPCODER],
      [S.SCREENING, U.REJECTED, S.LOST_SCREENING, I.ACCOUNT],
    ])(
      "marks a %s lead %s as %s with the reason and initiator %s",
      async (current, requested, saved, initiatedBy) => {
        mockLead(current);

        await service.updateStatus(
          "lead-1",
          { status: requested, reason: `  ${REASON}  `, initiatedBy },
          "tm-1",
        );

        expect(db.engagementLead.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: {
              status: saved,
              rejectionReason: REASON,
              onHoldReason: null,
              statusInitiatedBy: initiatedBy,
              updatedBy: "tm-1",
            },
          }),
        );
      },
    );

    // Sourcing for a lead not yet past it, Screening for every other lead.
    it.each([
      [S.SUBMITTED, S.ON_HOLD_SOURCING, S.LOST_SOURCING],
      [S.SOURCING, S.ON_HOLD_SOURCING, S.LOST_SOURCING],
      [S.SCREENING, S.ON_HOLD_SCREENING, S.LOST_SCREENING],
      [S.FULFILLED, S.ON_HOLD_SCREENING, S.LOST_SCREENING],
      [S.PARTIALLY_FULFILLED, S.ON_HOLD_SCREENING, S.LOST_SCREENING],
      [S.ON_HOLD_SOURCING, null, S.LOST_SOURCING],
      [S.ON_HOLD_SCREENING, null, S.LOST_SCREENING],
      [S.LOST_SOURCING, S.ON_HOLD_SOURCING, null],
      [S.LOST_SCREENING, S.ON_HOLD_SCREENING, null],
    ])(
      "puts a %s lead on hold as %s and loses it as %s",
      async (current, onHold, lost) => {
        for (const [requested, saved] of [
          [U.ON_HOLD, onHold],
          [U.LOST, lost],
        ] as const) {
          if (!saved) {
            continue;
          }

          db.engagementLead.update.mockClear();
          mockLead(current);
          await service.updateStatus("lead-1", {
            status: requested,
            ...ON_HOLD_OR_LOST,
          });

          expect(db.engagementLead.update).toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({ status: saved }),
            }),
          );
        }
      },
    );

    it("still accepts the deprecated UNDER_REVIEW as Sourcing", async () => {
      mockLead(S.SUBMITTED);

      await service.updateStatus("lead-1", { status: U.UNDER_REVIEW });

      expect(db.engagementLead.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: S.SOURCING }),
        }),
      );
    });

    it.each([
      [S.SUBMITTED, U.NEW],
      [S.SOURCING, U.SOURCING],
      [S.SCREENING, U.SCREENING],
      [S.FULFILLED, U.FULFILLED],
      [S.PARTIALLY_FULFILLED, U.PARTIALLY_FULFILLED],
      [S.ON_HOLD_SOURCING, U.ON_HOLD],
      [S.ON_HOLD_SCREENING, U.ON_HOLD],
      [S.LOST_SOURCING, U.LOST],
      [S.LOST_SCREENING, U.LOST],
    ])(
      "does not move a %s lead to %s, the status it is already in",
      async (current, requested) => {
        mockLead(current);

        await expect(
          service.updateStatus("lead-1", {
            status: requested,
            ...ON_HOLD_OR_LOST,
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(db.engagementLead.update).not.toHaveBeenCalled();
      },
    );

    it.each([
      [U.LOST, undefined],
      [U.LOST, "   "],
      [U.ON_HOLD, undefined],
      [U.ON_HOLD, "   "],
    ])("does not save %s without a reason (%p)", async (status, reason) => {
      mockLead(S.SOURCING);

      await expect(
        service.updateStatus("lead-1", {
          status,
          reason,
          initiatedBy: I.TOPCODER,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(db.engagementLead.update).not.toHaveBeenCalled();
    });

    it.each([U.LOST, U.ON_HOLD])(
      "does not save %s without who initiated it",
      async (status) => {
        mockLead(S.SOURCING);

        await expect(
          service.updateStatus("lead-1", { status, reason: REASON }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(db.engagementLead.update).not.toHaveBeenCalled();
      },
    );

    it("refuses the update when the lead's status changed since it was read", async () => {
      mockLead(S.SOURCING);
      db.engagementLead.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record not found", {
          code: "P2025",
          clientVersion: "test",
        }),
      );

      await expect(
        service.updateStatus("lead-1", {
          status: U.ON_HOLD,
          ...ON_HOLD_OR_LOST,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(db.engagementLead.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "lead-1", status: S.SOURCING },
        }),
      );
    });

    it.each([S.LOST_SOURCING, S.ON_HOLD_SCREENING])(
      "clears the reasons and initiator when a %s lead moves on",
      async (current) => {
        mockLead(current);

        await service.updateStatus("lead-1", {
          status: U.FULFILLED,
          reason: "ignored",
          initiatedBy: I.ACCOUNT,
        });

        expect(db.engagementLead.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: S.FULFILLED,
              rejectionReason: null,
              onHoldReason: null,
              statusInitiatedBy: null,
            }),
          }),
        );
      },
    );
  });

  describe("markConverted", () => {
    it.each([
      [EngagementLeadStatus.SUBMITTED, EngagementLeadStatus.SOURCING],
      [EngagementLeadStatus.SOURCING, EngagementLeadStatus.SOURCING],
      [EngagementLeadStatus.SCREENING, EngagementLeadStatus.SCREENING],
      // A lost lead is not lost anymore, so its reason is cleared too.
      [EngagementLeadStatus.LOST_SOURCING, EngagementLeadStatus.SOURCING],
    ])(
      "links the engagement and moves a %s lead to %s",
      async (current, saved) => {
        db.engagementLead.findUnique.mockResolvedValue({
          id: "lead-1",
          status: current,
          convertedEngagementId: null,
        });

        const result = await service.markConverted("lead-1", "eng-1", "tm-1");

        expect(db.engagementLead.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: "lead-1",
              status: current,
              convertedEngagementId: null,
            },
            data: {
              status: saved,
              convertedEngagementId: "eng-1",
              rejectionReason: null,
              onHoldReason: null,
              statusInitiatedBy: null,
              updatedBy: "tm-1",
            },
          }),
        );
        expect(result.status).toBe(saved);
      },
    );

    it("rejects a lead that already has an engagement", async () => {
      db.engagementLead.findUnique.mockResolvedValue({
        id: "lead-1",
        status: EngagementLeadStatus.SOURCING,
        convertedEngagementId: "eng-1",
      });

      await expect(
        service.markConverted("lead-1", "eng-2"),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(db.engagementLead.update).not.toHaveBeenCalled();
    });
  });

  describe("addNote", () => {
    it("adds a trimmed note with who wrote it and returns the notes oldest first", async () => {
      const earlier = {
        id: "note-1",
        content: "First call done.",
        createdAt: new Date("2026-10-30T10:00:00.000Z"),
        createdBy: "other-tm",
      };
      const added = {
        id: "note-2",
        content: "Call back next week.",
        createdAt: new Date("2026-11-02T10:00:00.000Z"),
        createdBy: "tm-handle",
      };
      db.engagementLead.findUnique.mockResolvedValue({
        id: "lead-1",
        status: EngagementLeadStatus.SOURCING,
      });
      db.engagementLead.update.mockResolvedValue({
        id: "lead-1",
        status: EngagementLeadStatus.SOURCING,
        notes: [earlier, added],
      });

      const result = await service.addNote(
        "lead-1",
        "  Call back next week.  ",
        "tm-handle",
      );

      expect(db.engagementLead.update).toHaveBeenCalledWith({
        where: { id: "lead-1" },
        data: {
          updatedAt: expect.any(Date),
          updatedBy: "tm-handle",
          notes: {
            create: {
              content: "Call back next week.",
              createdBy: "tm-handle",
            },
          },
        },
        include: { notes: { orderBy: { createdAt: "asc" } } },
      });
      expect(result.notes).toEqual([earlier, added]);
    });

    it("rejects a note that is only whitespace", async () => {
      db.engagementLead.findUnique.mockResolvedValue({
        id: "lead-1",
        status: EngagementLeadStatus.SUBMITTED,
      });

      await expect(service.addNote("lead-1", "   ")).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(db.engagementLead.update).not.toHaveBeenCalled();
    });

    it.each([
      EngagementLeadStatus.CONVERTED,
      EngagementLeadStatus.LOST_SOURCING,
    ])("adds notes to a %s lead", async (status) => {
      db.engagementLead.findUnique.mockResolvedValue({
        id: "lead-1",
        status,
      });

      await service.addNote("lead-1", "Follow up with the account.", "tm");

      expect(db.engagementLead.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            updatedAt: expect.any(Date),
            updatedBy: "tm",
            notes: {
              create: {
                content: "Follow up with the account.",
                createdBy: "tm",
              },
            },
          },
        }),
      );
    });

    it("throws when the lead does not exist", async () => {
      db.engagementLead.findUnique.mockResolvedValue(null);

      await expect(service.addNote("missing", "Note")).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe("createFromWiproDirectIntake", () => {
    const directIntake = {
      workEmail: " Jane.Doe@Customer.com ",
      accountName: "ABC Bank",
      smu: "AMR1",
      jobDescription: "Build the product.",
      requiredSkills: ["React"],
      resourcesRequired: 2,
      engagementDuration: "3 months",
      workingHoursPerDay: 8,
      timeZoneRequirement: "EST",
      remoteWorkAccepted: true,
    };

    it("stores a Wipro Direct lead without the consumption-only fields", async () => {
      const result = await service.createFromWiproDirectIntake(directIntake);

      const data = db.engagementLead.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        leadType: EngagementLeadType.WIPRO_DIRECT,
        workEmail: "jane.doe@customer.com",
        smu: "AMR1",
        preferredStartDate: null,
        workLocationRestrictions: null,
        status: EngagementLeadStatus.SUBMITTED,
      });
      expect(data).not.toHaveProperty("roleTitle");
      expect(data).not.toHaveProperty("billRateAmount");
      expect(result.leadType).toBe(EngagementLeadType.WIPRO_DIRECT);
      expect(leadEmailService.sendLeadSubmittedEmails).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "test-id",
          leadType: EngagementLeadType.WIPRO_DIRECT,
        }),
      );
      // Sent to the submitter at the work email they entered, as stored.
      expect(
        leadEmailService.sendLeadSubmissionConfirmationEmail,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "test-id",
          workEmail: "jane.doe@customer.com",
        }),
      );
    });

    it("does not wait on the lead submitted emails", async () => {
      leadEmailService.sendLeadSubmittedEmails.mockReturnValue(
        new Promise(() => undefined),
      );
      leadEmailService.sendLeadSubmissionConfirmationEmail.mockReturnValue(
        new Promise(() => undefined),
      );

      await expect(
        service.createFromWiproDirectIntake(directIntake),
      ).resolves.toMatchObject({ leadType: EngagementLeadType.WIPRO_DIRECT });
    });

    it("stores the preferred start date when provided", async () => {
      await service.createFromWiproDirectIntake({
        ...directIntake,
        preferredStartDate: "2026-11-01T00:00:00.000Z",
      });

      expect(db.engagementLead.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          preferredStartDate: new Date("2026-11-01T00:00:00.000Z"),
        }),
        include: { notes: { orderBy: { createdAt: "asc" } } },
      });
    });
  });

  describe("getEngagementPrefill", () => {
    const directLead = {
      id: "lead-1",
      leadType: EngagementLeadType.WIPRO_DIRECT,
      workEmail: "jane.doe@customer.com",
      accountName: "ABC Bank",
      smu: "AMR1",
      engagementModel: null,
      roleTitle: null,
      jobDescription: "Build the product.",
      requiredSkills: ["React"],
      experienceLevel: null,
      minYearsExperience: null,
      industryDomain: null,
      resourcesRequired: 2,
      preferredStartDate: null,
      engagementDuration: "3 months",
      workingHoursPerDay: 8,
      timeZoneRequirement: "EST",
      remoteWorkAccepted: true,
      workLocationRestrictions: null,
      billRateCurrency: null,
      billRateAmount: null,
      maximumCost: null,
      priority: null,
      additionalRequirements: null,
      status: EngagementLeadStatus.QUALIFIED,
      convertedEngagementId: null,
      createdAt: new Date("2026-10-28T00:00:00.000Z"),
      updatedAt: new Date("2026-10-28T00:00:00.000Z"),
      notes: [],
    };

    it("maps a Wipro Direct lead without the consumption-only fields", async () => {
      db.engagementLead.findUnique.mockResolvedValue(directLead);

      const prefill = await service.getEngagementPrefill("lead-1");

      expect(prefill).toMatchObject({
        account: "ABC Bank",
        smu: "AMR1",
        spoc: "jane.doe@customer.com",
        title: "",
        description: "Build the product.",
        requiredSkillNames: ["React"],
        roleLevel: null,
        requiredMemberCount: 2,
        durationStartDate: null,
        durationMonths: 3,
        compensationRange: null,
        timeZones: ["EST"],
        countries: ["ANY"],
      });
    });

    it("uses the maximum cost as the compensation range", async () => {
      db.engagementLead.findUnique.mockResolvedValue({
        ...directLead,
        leadType: EngagementLeadType.WIPRO_CONSUMPTION,
        maximumCost: "USD 100/hour",
      });

      const prefill = await service.getEngagementPrefill("lead-1");

      expect(prefill.compensationRange).toBe("USD 100/hour");
    });

    it("falls back to the bill rate for leads submitted before the maximum cost field", async () => {
      db.engagementLead.findUnique.mockResolvedValue({
        ...directLead,
        leadType: EngagementLeadType.WIPRO_CONSUMPTION,
        billRateCurrency: "USD",
        billRateAmount: "90",
      });

      const prefill = await service.getEngagementPrefill("lead-1");

      expect(prefill.compensationRange).toBe("USD 90/hour");
    });

    it("matches the intake skill names to standardized skills", async () => {
      db.engagementLead.findUnique.mockResolvedValue({
        ...directLead,
        requiredSkills: ["React", "Node.js", "Legacy Skill"],
      });
      skillsService.resolveSkillFilterValues.mockResolvedValue({
        skillIds: ["skill-react", "skill-node"],
        skillNamesById: new Map([
          ["skill-react", "React"],
          ["skill-node", "Node.js"],
        ]),
        unresolvedNames: ["Legacy Skill"],
      });

      const prefill = await service.getEngagementPrefill("lead-1");

      expect(skillsService.resolveSkillFilterValues).toHaveBeenCalledWith([
        "React",
        "Node.js",
        "Legacy Skill",
      ]);
      expect(prefill.requiredSkills).toEqual([
        { id: "skill-react", name: "React" },
        { id: "skill-node", name: "Node.js" },
      ]);
      expect(prefill.unresolvedSkillNames).toEqual(["Legacy Skill"]);
      expect(prefill.requiredSkillNames).toEqual([
        "React",
        "Node.js",
        "Legacy Skill",
      ]);
    });
  });
});

describe("EngagementLeadQueryDto validation", () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true });

  it("preserves filter query params after validation", async () => {
    const query = await pipe.transform(
      {
        page: "1",
        perPage: "10",
        accountName: "XYZ",
        smu: "AMERICAS",
        engagementModel: "TIME_AND_MATERIAL",
        roleTitle: "PM",
        sortBy: "createdAt",
        sortOrder: "desc",
      },
      { type: "query", metatype: EngagementLeadQueryDto },
    );

    expect(query).toMatchObject({
      page: 1,
      perPage: 10,
      accountName: "XYZ",
      smu: "AMERICAS",
      engagementModel: EngagementModel.TIME_AND_MATERIAL,
      roleTitle: "PM",
      sortBy: EngagementLeadSortField.CREATED_AT,
      sortOrder: "desc",
    });
  });
  it("parses a comma-separated statusGroup list", async () => {
    const query = await pipe.transform(
      { statusGroup: "NEW,SCREENING" },
      { type: "query", metatype: EngagementLeadQueryDto },
    );

    expect(query.statusGroup).toEqual([
      EngagementLeadStatusGroup.NEW,
      EngagementLeadStatusGroup.SCREENING,
    ]);
  });

  it("rejects an unknown statusGroup", async () => {
    await expect(
      pipe.transform(
        { statusGroup: "NEW,UNKNOWN" },
        { type: "query", metatype: EngagementLeadQueryDto },
      ),
    ).rejects.toBeDefined();
  });
});

describe("UpdateEngagementLeadStatusDto validation", () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true });
  const validate = (body: Record<string, unknown>) =>
    pipe.transform(body, {
      type: "body",
      metatype: UpdateEngagementLeadStatusDto,
    });

  it.each([
    "SUBMITTED",
    "SOURCING",
    "SCREENING",
    "FULFILLED",
    "PARTIALLY_FULFILLED",
    "UNDER_REVIEW",
  ])("accepts %s", async (status) => {
    await expect(validate({ status })).resolves.toMatchObject({ status });
  });

  it.each([
    "QUALIFIED",
    "CONVERTED",
    "ON_HOLD_SOURCING",
    "ON_HOLD_SCREENING",
    "LOST_SOURCING",
    "LOST_SCREENING",
  ])("rejects the %s status, which the API sets itself", async (status) => {
    await expect(validate({ status })).rejects.toBeDefined();
  });

  it.each(["LOST", "REJECTED", "ON_HOLD"])(
    "requires a reason and who initiated it to mark a lead %s",
    async (status) => {
      const initiatedBy = "ACCOUNT";
      await expect(validate({ status, initiatedBy })).rejects.toBeDefined();
      await expect(
        validate({ status, initiatedBy, reason: "  " }),
      ).rejects.toBeDefined();
      await expect(
        validate({ status, reason: "Budget cut." }),
      ).rejects.toBeDefined();
      await expect(
        validate({ status, reason: "Budget cut.", initiatedBy: "SOMEONE" }),
      ).rejects.toBeDefined();
      await expect(
        validate({ status, reason: "Budget cut.", initiatedBy }),
      ).resolves.toMatchObject({ status, reason: "Budget cut.", initiatedBy });
    },
  );

  it("needs neither for other statuses", async () => {
    await expect(validate({ status: "SCREENING" })).resolves.toMatchObject({
      status: "SCREENING",
    });
  });
});

describe("CreateEngagementLeadIntakeDto validation", () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true });

  const intake = {
    workEmail: "john.doe@wipro.com",
    accountName: "ABC Bank",
    smu: "EURP",
    roleTitle: "QA Engineer",
    jobDescription: "Test the product.",
    requiredSkills: ["Java"],
    minYearsExperience: 3,
    resourcesRequired: 1,
    preferredStartDate: "2026-11-01T00:00:00.000Z",
    engagementDuration: "6 months",
    workingHoursPerDay: 8,
    timeZoneRequirement: "IST",
    remoteWorkAccepted: true,
    maximumCost: "USD 100/hour",
  };

  it("accepts an intake without an experience level, engagement model, or bill rate", async () => {
    await expect(
      pipe.transform(intake, {
        type: "body",
        metatype: CreateEngagementLeadIntakeDto,
      }),
    ).resolves.toMatchObject(intake);
  });

  it("rejects an intake without a maximum cost", async () => {
    await expect(
      pipe.transform(
        { ...intake, maximumCost: " " },
        { type: "body", metatype: CreateEngagementLeadIntakeDto },
      ),
    ).rejects.toThrow();
  });
});

describe("CreateWiproDirectEngagementLeadIntakeDto validation", () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true });
  const validIntake = {
    workEmail: "jane.doe@customer.com",
    accountName: "ABC Bank",
    smu: "AMR1",
    jobDescription: "Build the product.",
    requiredSkills: ["React"],
    resourcesRequired: 2,
    engagementDuration: "3 months",
    workingHoursPerDay: 8,
    timeZoneRequirement: "EST",
    remoteWorkAccepted: true,
  };

  it("accepts an intake without a preferred start date", async () => {
    await expect(
      pipe.transform(validIntake, {
        type: "body",
        metatype: CreateWiproDirectEngagementLeadIntakeDto,
      }),
    ).resolves.toMatchObject(validIntake);
  });

  it("rejects an intake missing a mandatory field", async () => {
    await expect(
      pipe.transform(
        { ...validIntake, jobDescription: undefined },
        {
          type: "body",
          metatype: CreateWiproDirectEngagementLeadIntakeDto,
        },
      ),
    ).rejects.toThrow();
  });
});
