import { Controller, Get, Query, Req, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Request } from "express";
import { PermissionsGuard } from "../auth/guards/permissions.guard";
import {
  PaidWorkPeriodListResponseDto,
  WorkPeriodQueryDto,
  WorkPeriodSummaryResponseDto,
} from "./dto";
import { WorkPeriodsService } from "./work-periods.service";

/**
 * The Work App's Work Periods views. Administrators see every engagement; TMs see engagements on
 * projects they are a member of.
 */
@ApiTags("Timesheets")
@Controller("timesheets/work-periods")
@UseGuards(PermissionsGuard)
@ApiBearerAuth()
export class WorkPeriodsController {
  constructor(private readonly workPeriodsService: WorkPeriodsService) {}

  @Get("summary")
  @ApiOperation({
    summary: "Summarise work periods by state",
    description:
      "For each assignment covering the work period (fromDate and toDate required, at most 45 days), \
      the period split into consecutive runs of days that are Paid, Approved, Pending Approval or Not \
      Submitted. Rows are ordered by engagement, then assignee. Weekends count only when work was \
      submitted for them.",
  })
  @ApiResponse({ status: 200, type: WorkPeriodSummaryResponseDto })
  @ApiBadRequestResponse({
    description: "Missing, invalid, inverted or too long work period.",
  })
  @ApiUnauthorizedResponse({ description: "Caller is not authenticated." })
  @ApiForbiddenResponse({
    description: "Caller is neither an administrator nor a talent manager.",
  })
  async findWorkPeriodSummary(
    @Query() query: WorkPeriodQueryDto,
    @Req() req: Request & { authUser?: Record<string, any> },
  ): Promise<WorkPeriodSummaryResponseDto> {
    return this.workPeriodsService.findWorkPeriodSummary(
      query,
      req.authUser,
      req.headers?.authorization,
    );
  }

  @Get("paid")
  @ApiOperation({
    summary: "List paid work periods",
    description:
      "Payments made for a work period, newest first. Payments made from approved timesheets cover the \
      dates of the entries they paid, and match the work period filter when those overlap it. Payments \
      made from the assignment without timesheets have no work period in finance, so their paid date \
      is shown and filtered on instead. Amounts and who paid come from finance; when it cannot be read, \
      `financeAvailable` is false and only the timesheet payments are listed, without amounts.",
  })
  @ApiResponse({ status: 200, type: PaidWorkPeriodListResponseDto })
  @ApiBadRequestResponse({
    description: "Invalid or inverted work period, or one longer than 45 days.",
  })
  @ApiUnauthorizedResponse({ description: "Caller is not authenticated." })
  @ApiForbiddenResponse({
    description: "Caller is neither an administrator nor a talent manager.",
  })
  async findPaidWorkPeriods(
    @Query() query: WorkPeriodQueryDto,
    @Req() req: Request & { authUser?: Record<string, any> },
  ): Promise<PaidWorkPeriodListResponseDto> {
    return this.workPeriodsService.findPaidWorkPeriods(
      query,
      req.authUser,
      req.headers?.authorization,
    );
  }
}
