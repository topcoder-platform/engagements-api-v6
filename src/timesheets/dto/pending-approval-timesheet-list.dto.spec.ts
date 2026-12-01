import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import {
  PENDING_APPROVAL_REMINDER_MAX_ASSIGNMENTS,
  PendingApprovalTimesheetQueryDto,
  SendPendingApprovalRemindersDto,
} from "./pending-approval-timesheet-list.dto";

describe("SendPendingApprovalRemindersDto validation", () => {
  const validateBody = (body: unknown) => {
    const dto = plainToInstance(SendPendingApprovalRemindersDto, body);
    return validate(dto).then((errors) => ({ dto, errors }));
  };

  it("trims assignment ids", async () => {
    const { dto, errors } = await validateBody({
      assignmentIds: [" asg1 ", "asg2"],
    });

    expect(errors).toHaveLength(0);
    expect(dto.assignmentIds).toEqual(["asg1", "asg2"]);
  });

  it.each([[[" "]], [["asg1", "  "]], [[""]]])(
    "rejects blank assignment ids in %p",
    async (assignmentIds) => {
      const { errors } = await validateBody({ assignmentIds });

      expect(errors).toHaveLength(1);
      expect(errors[0].property).toBe("assignmentIds");
    },
  );

  it.each([
    [{}],
    [{ assignmentIds: [] }],
    [{ assignmentIds: "asg1" }],
    [{ assignmentIds: [1] }],
    [
      {
        assignmentIds: Array.from(
          { length: PENDING_APPROVAL_REMINDER_MAX_ASSIGNMENTS + 1 },
          (_, index) => `asg${index}`,
        ),
      },
    ],
  ])("rejects %p", async (body) => {
    const { errors } = await validateBody(body);

    expect(errors).toHaveLength(1);
  });
});

describe("PendingApprovalTimesheetQueryDto sortOrder", () => {
  it.each([
    [" DESC ", "desc"],
    ["asc", "asc"],
  ])("accepts %p as %p", async (sortOrder, expected) => {
    const dto = plainToInstance(PendingApprovalTimesheetQueryDto, {
      sortOrder,
    });

    expect(await validate(dto)).toHaveLength(0);
    expect(dto.sortOrder).toBe(expected);
  });

  it("rejects an unknown order", async () => {
    const dto = plainToInstance(PendingApprovalTimesheetQueryDto, {
      sortOrder: "sideways",
    });
    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toEqual(["sortOrder"]);
  });
});
