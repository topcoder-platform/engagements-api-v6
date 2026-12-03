import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { PaymentCycle } from "@prisma/client";

import { ApproveApplicationDto } from "../../applications/dto/approve-application.dto";
import { AssignmentDetailsDto } from "./create-engagement.dto";

describe("AssignmentDetailsDto validation", () => {
  it("accepts valid paymentCycle and standardHoursPerDay", async () => {
    const dto = plainToInstance(AssignmentDetailsDto, {
      memberHandle: "copilot",
      paymentCycle: PaymentCycle.FORTNIGHTLY,
      ratePerHour: "10.5",
      standardHoursPerDay: 7.5,
    });

    const errors = await validate(dto);

    expect(errors).toHaveLength(0);
  });

  it("rejects invalid paymentCycle", async () => {
    const dto = plainToInstance(AssignmentDetailsDto, {
      memberHandle: "copilot",
      paymentCycle: "YEARLY",
      ratePerHour: "10.5",
      standardHoursPerDay: 7.5,
    });

    const errors = await validate(dto);

    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe("paymentCycle");
  });

  it("rejects standardHoursPerDay with more than two decimals", async () => {
    const dto = plainToInstance(AssignmentDetailsDto, {
      memberHandle: "copilot",
      paymentCycle: PaymentCycle.WEEKLY,
      ratePerHour: "10.5",
      standardHoursPerDay: 7.555,
    });

    const errors = await validate(dto);

    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe("standardHoursPerDay");
    expect(errors[0].constraints).toMatchObject({
      isNumber:
        "standardHoursPerDay must be a positive number with up to 2 decimal places",
    });
  });
});

const DURATION_WEEKS_MESSAGE =
  "durationWeeks must be a positive number of weeks with up to 2 decimal places";

describe.each([
  ["AssignmentDetailsDto", AssignmentDetailsDto],
  ["ApproveApplicationDto", ApproveApplicationDto],
] as const)("%s durationWeeks validation", (_name, DtoClass) => {
  const validateDurationWeeks = async (durationWeeks: unknown) => {
    const dto = plainToInstance(DtoClass as any, { durationWeeks });
    const errors = await validate(dto as object);
    return errors.filter((error) => error.property === "durationWeeks");
  };

  it.each([12.4, 1, 0.5, "26.25", 520])(
    "accepts %p weeks",
    async (durationWeeks) => {
      expect(await validateDurationWeeks(durationWeeks)).toHaveLength(0);
    },
  );

  it("coerces numeric strings to numbers", () => {
    const dto = plainToInstance(DtoClass as any, { durationWeeks: "12.4" });
    expect((dto as { durationWeeks?: number }).durationWeeks).toBe(12.4);
  });

  it.each([0, -1, -0.5])(
    "rejects non-positive %p weeks",
    async (durationWeeks) => {
      const errors = await validateDurationWeeks(durationWeeks);
      expect(errors).toHaveLength(1);
      expect(errors[0].constraints).toMatchObject({
        min: DURATION_WEEKS_MESSAGE,
      });
    },
  );

  it("rejects more than two decimal places", async () => {
    const errors = await validateDurationWeeks(12.345);
    expect(errors).toHaveLength(1);
    expect(errors[0].constraints).toMatchObject({
      isNumber: DURATION_WEEKS_MESSAGE,
    });
  });

  it("rejects non-numeric values", async () => {
    const errors = await validateDurationWeeks("twelve");
    expect(errors).toHaveLength(1);
    expect(errors[0].constraints).toMatchObject({
      isNumber: DURATION_WEEKS_MESSAGE,
    });
  });

  it("rejects durations above 520 weeks", async () => {
    const errors = await validateDurationWeeks(520.5);
    expect(errors).toHaveLength(1);
    expect(errors[0].constraints).toMatchObject({
      max: "durationWeeks must not exceed 520 weeks",
    });
  });
});
