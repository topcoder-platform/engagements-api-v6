import { of, throwError } from "rxjs";
import { FinanceService } from "./finance.service";

jest.mock("tc-core-library-js", () => ({
  createM2MClient: () => ({
    getMachineToken: jest.fn().mockResolvedValue("m2m-token"),
  }),
}));

describe("FinanceService", () => {
  const config: Record<string, string> = {
    M2M_CLIENT_ID: "client",
    M2M_CLIENT_SECRET: "secret",
    TOPCODER_API_URL_BASE: "https://api.example.com",
  };
  const configService = {
    get: jest.fn((key: string, fallback?: string) => config[key] ?? fallback),
  };
  let httpService: { get: jest.Mock; post: jest.Mock };
  let service: FinanceService;

  const payment = (hoursWorked: number, status: string) => ({
    hoursWorked,
    details: [{ status }],
  });

  beforeEach(() => {
    httpService = { get: jest.fn(), post: jest.fn() };
    service = new FinanceService(httpService as never, configService as never);
  });

  it("sums hours on processed payments with the service's own token", async () => {
    httpService.get.mockReturnValue(
      of({
        data: {
          data: [
            payment(40, "PAID"),
            payment(8.5, "PROCESSING"),
            payment(10, "OWED"),
            payment(2, "ON_HOLD_ADMIN"),
          ],
        },
      }),
    );

    await expect(service.getProcessedPaymentHours("asg-1")).resolves.toBe(60.5);
    expect(httpService.get).toHaveBeenCalledWith(
      "https://api.example.com/v6/finance/winnings/by-external-id/asg-1",
      { headers: { Authorization: "Bearer m2m-token" } },
    );
  });

  it("leaves out cancelled and credited payments", async () => {
    httpService.get.mockReturnValue(
      of({
        data: {
          data: [
            payment(40, "PAID"),
            payment(8, "CANCELLED"),
            payment(8, "CREDITED"),
          ],
        },
      }),
    );

    await expect(service.getProcessedPaymentHours("asg-1")).resolves.toBe(40);
  });

  it("keeps the hours of failed and returned payments, which finance retries", async () => {
    httpService.get.mockReturnValue(
      of({
        data: {
          data: [
            payment(40, "PAID"),
            payment(8, "FAILED"),
            payment(4.5, "RETURNED"),
            payment(8, "CANCELLED"),
          ],
        },
      }),
    );

    await expect(service.getProcessedPaymentHours("asg-1")).resolves.toBe(52.5);
  });

  it("returns null instead of a guess when finance cannot be read", async () => {
    httpService.get.mockReturnValue(throwError(() => new Error("503")));

    await expect(service.getProcessedPaymentHours("asg-1")).resolves.toBeNull();
  });

  describe("getProcessedPaymentHoursByAssignmentIds", () => {
    const winning = (
      id: string,
      externalId: string,
      hoursWorked: number,
      status = "PAID",
    ) => ({ id, externalId, hoursWorked, details: [{ status }] });

    it("sums each assignment's processed hours in one search, every winning type included", async () => {
      httpService.post.mockReturnValue(
        of({
          data: {
            data: [
              winning("w1", "asg-1", 40),
              winning("w2", "asg-1", 8.5, "PROCESSING"),
              winning("w3", "asg-1", 10, "CANCELLED"),
              winning("w4", "asg-1", 2, "FAILED"),
              winning("w5", "asg-2", 0.1),
              winning("w6", "asg-2", 0.2, "CREDITED"),
              winning("w7", "asg-2", 0.2),
              winning("w8", "other", 99),
            ],
          },
        }),
      );

      const result = await service.getProcessedPaymentHoursByAssignmentIds([
        "asg-1",
        " asg-2 ",
        "asg-3",
        "asg-1",
      ]);

      // Same rule as getProcessedPaymentHours; an assignment without payments has 0 hours.
      expect(result).toEqual(
        new Map([
          ["asg-1", 50.5],
          ["asg-2", 0.3],
          ["asg-3", 0],
        ]),
      );
      expect(httpService.get).not.toHaveBeenCalled();
      expect(httpService.post).toHaveBeenCalledTimes(1);
      // No type filter: the per-assignment endpoint this replaces reads every winning type.
      expect(httpService.post).toHaveBeenCalledWith(
        "https://api.example.com/v6/finance/winnings/list",
        {
          externalIds: ["asg-1", "asg-2", "asg-3"],
          limit: 500,
          offset: 0,
        },
        { headers: { Authorization: "Bearer m2m-token" } },
      );
    });

    it("matches getProcessedPaymentHours for the same payments", async () => {
      const payments = [
        winning("w1", "asg-1", 40),
        winning("w2", "asg-1", 8.5, "PROCESSING"),
        winning("w3", "asg-1", 10, "OWED"),
        winning("w4", "asg-1", 2, "ON_HOLD_ADMIN"),
        winning("w5", "asg-1", 7, "RETURNED"),
        winning("w6", "asg-1", 3, "CANCELLED"),
      ];
      httpService.get.mockReturnValue(of({ data: { data: payments } }));
      httpService.post.mockReturnValue(of({ data: { data: payments } }));

      const single = await service.getProcessedPaymentHours("asg-1");
      const batched = await service.getProcessedPaymentHoursByAssignmentIds([
        "asg-1",
      ]);

      expect(batched?.get("asg-1")).toBe(single);
    });

    it("chunks ids into batches of 100 and reads every page", async () => {
      const ids = Array.from({ length: 150 }, (_, index) => `asg-${index}`);
      const fullPage = Array.from({ length: 500 }, (_, index) =>
        winning(`p${index}`, "asg-0", 1),
      );
      httpService.post
        .mockReturnValueOnce(of({ data: { data: fullPage } }))
        .mockReturnValueOnce(
          of({
            // A row repeated across pages is counted once.
            data: {
              data: [winning("p0", "asg-0", 1), winning("q", "asg-0", 2)],
            },
          }),
        )
        .mockReturnValueOnce(
          of({ data: { data: [winning("r", "asg-120", 4)] } }),
        );

      const result = await service.getProcessedPaymentHoursByAssignmentIds(ids);

      expect(httpService.post).toHaveBeenCalledTimes(3);
      expect(httpService.post.mock.calls[0][1]).toEqual(
        expect.objectContaining({ externalIds: ids.slice(0, 100), offset: 0 }),
      );
      expect(httpService.post.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          externalIds: ids.slice(0, 100),
          offset: 500,
        }),
      );
      expect(httpService.post.mock.calls[2][1]).toEqual(
        expect.objectContaining({ externalIds: ids.slice(100), offset: 0 }),
      );
      expect(result?.size).toBe(150);
      expect(result?.get("asg-0")).toBe(502);
      expect(result?.get("asg-120")).toBe(4);
      expect(result?.get("asg-1")).toBe(0);
    });

    it("does not call finance without assignments", async () => {
      await expect(
        service.getProcessedPaymentHoursByAssignmentIds([" "]),
      ).resolves.toEqual(new Map());
      expect(httpService.post).not.toHaveBeenCalled();
    });

    it("returns null when finance cannot be read", async () => {
      httpService.post.mockReturnValue(throwError(() => new Error("503")));

      await expect(
        service.getProcessedPaymentHoursByAssignmentIds(["asg-1"]),
      ).resolves.toBeNull();
    });
  });

  describe("getLastPaidAtByAssignmentIds", () => {
    const winning = (
      externalId: string,
      createdAt: string,
      status = "PAID",
    ) => ({ externalId, createdAt, details: [{ status }] });

    it("returns each assignment's latest processed payment date", async () => {
      httpService.post.mockReturnValue(
        of({
          data: {
            data: [
              winning("asg-1", "2026-09-01T10:00:00.000Z"),
              winning("asg-1", "2026-10-01T10:00:00.000Z", "ON_HOLD_ADMIN"),
              winning("asg-1", "2026-10-20T10:00:00.000Z", "CANCELLED"),
              winning("asg-2", "2026-08-15T10:00:00.000Z"),
            ],
          },
        }),
      );

      const result = await service.getLastPaidAtByAssignmentIds([
        "asg-1",
        "asg-2",
        "asg-3",
        "asg-1",
      ]);

      expect(result).toEqual(
        new Map([
          ["asg-1", new Date("2026-10-01T10:00:00.000Z")],
          ["asg-2", new Date("2026-08-15T10:00:00.000Z")],
        ]),
      );
      expect(httpService.post).toHaveBeenCalledWith(
        "https://api.example.com/v6/finance/winnings/list",
        {
          externalIds: ["asg-1", "asg-2", "asg-3"],
          type: "PAYMENT",
          limit: 500,
          offset: 0,
        },
        { headers: { Authorization: "Bearer m2m-token" } },
      );
    });

    it("reads every page of a batch", async () => {
      const fullPage = Array.from({ length: 500 }, () =>
        winning("asg-1", "2026-09-01T10:00:00.000Z"),
      );
      httpService.post
        .mockReturnValueOnce(of({ data: { data: fullPage } }))
        .mockReturnValueOnce(
          of({
            data: { data: [winning("asg-1", "2026-10-05T10:00:00.000Z")] },
          }),
        );

      const result = await service.getLastPaidAtByAssignmentIds(["asg-1"]);

      expect(httpService.post).toHaveBeenCalledTimes(2);
      expect(httpService.post.mock.calls[1][1]).toEqual(
        expect.objectContaining({ offset: 500 }),
      );
      expect(result?.get("asg-1")).toEqual(
        new Date("2026-10-05T10:00:00.000Z"),
      );
    });

    it("does not call finance without assignments", async () => {
      await expect(service.getLastPaidAtByAssignmentIds([])).resolves.toEqual(
        new Map(),
      );
      expect(httpService.post).not.toHaveBeenCalled();
    });

    it("returns null when finance cannot be read", async () => {
      httpService.post.mockReturnValue(throwError(() => new Error("503")));

      await expect(
        service.getLastPaidAtByAssignmentIds(["asg-1"]),
      ).resolves.toBeNull();
    });
  });

  describe("getPaymentStatusesByAssignmentIds", () => {
    it("returns every payment's status by payment id, cancelled and failed ones included", async () => {
      httpService.post.mockReturnValue(
        of({
          data: {
            data: [
              {
                id: "win-1",
                externalId: "asg-1",
                details: [{ status: "PAID" }],
              },
              {
                id: "win-2",
                externalId: "asg-1",
                details: [{ status: "cancelled" }],
              },
              { id: "win-3", externalId: "asg-2", status: "FAILED" },
              { externalId: "asg-2", details: [{ status: "OWED" }] },
            ],
          },
        }),
      );

      const result = await service.getPaymentStatusesByAssignmentIds([
        "asg-1",
        "asg-2",
      ]);

      expect(result).toEqual(
        new Map([
          ["win-1", "PAID"],
          ["win-2", "CANCELLED"],
          ["win-3", "FAILED"],
        ]),
      );
    });

    it("does not call finance without assignments", async () => {
      await expect(
        service.getPaymentStatusesByAssignmentIds([]),
      ).resolves.toEqual(new Map());
      expect(httpService.post).not.toHaveBeenCalled();
    });

    it("returns null when finance cannot be read", async () => {
      httpService.post.mockReturnValue(throwError(() => new Error("503")));

      await expect(
        service.getPaymentStatusesByAssignmentIds(["asg-1"]),
      ).resolves.toBeNull();
    });
  });

  describe("getProcessedPaymentsByAssignmentIds", () => {
    it("returns processed payments with the member amount, challenge fee and paid entries", async () => {
      httpService.post.mockReturnValue(
        of({
          data: {
            data: [
              {
                id: "win-1",
                externalId: "asg-1",
                createdAt: "2026-11-10T09:00:00.000Z",
                createdBy: "2002",
                hoursWorked: "16",
                title:
                  "Project - Engagement - Work Period Nov 2, 2026 - Nov 6, 2026",
                attributes: { timesheetEntryIds: ["e1", "e2"] },
                details: [
                  {
                    status: "ON_HOLD_ADMIN",
                    grossAmount: 800,
                    totalAmount: 920,
                    challengeFee: "120.5",
                  },
                ],
              },
              {
                id: "win-2",
                externalId: "asg-1",
                createdAt: "2026-11-12T09:00:00.000Z",
                attributes: {
                  workPeriodStart: "2026-11-01",
                  workPeriodEnd: "2026-11-07",
                },
                details: [
                  { status: "PAID", grossAmount: 400, totalAmount: 460 },
                ],
              },
              {
                id: "win-3",
                externalId: "asg-1",
                createdAt: "2026-11-13T09:00:00.000Z",
                details: [{ status: "CANCELLED", grossAmount: 100 }],
              },
            ],
          },
        }),
      );

      const result = await service.getProcessedPaymentsByAssignmentIds([
        "asg-1",
      ]);

      expect(result).toEqual([
        {
          id: "win-1",
          assignmentId: "asg-1",
          createdAt: new Date("2026-11-10T09:00:00.000Z"),
          createdBy: "2002",
          hoursWorked: 16,
          memberAmount: 800,
          challengeFee: 120.5,
          timesheetEntryIds: ["e1", "e2"],
          // Read from the title.
          workPeriodStart: "2026-11-02",
          workPeriodEnd: "2026-11-06",
        },
        {
          id: "win-2",
          assignmentId: "asg-1",
          createdAt: new Date("2026-11-12T09:00:00.000Z"),
          createdBy: null,
          hoursWorked: null,
          memberAmount: 400,
          // No stored fee: the markup is total minus gross.
          challengeFee: 60,
          timesheetEntryIds: [],
          workPeriodStart: "2026-11-01",
          workPeriodEnd: "2026-11-07",
        },
      ]);
    });

    it("returns null when finance cannot be read", async () => {
      httpService.post.mockReturnValue(throwError(() => new Error("503")));

      await expect(
        service.getProcessedPaymentsByAssignmentIds(["asg-1"]),
      ).resolves.toBeNull();
    });
  });
});
