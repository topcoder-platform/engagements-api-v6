import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { transformBoolean } from "../../common/validation.util";
import { PaginationDto } from "../../engagements/dto";

const trimOrUndefined = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() || undefined : value;

/** Filters shared by the Work Periods lists in the Work App. */
export class WorkPeriodQueryDto extends PaginationDto {
  @ApiPropertyOptional({
    description: "Filter by engagement title, case-insensitive substring match",
    example: "Frontend",
  })
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(200)
  engagement?: string;

  @ApiPropertyOptional({
    description: "Filter by assignee handle, case-insensitive substring match",
    example: "johnsmith",
  })
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(100)
  assignee?: string;

  @ApiPropertyOptional({
    description: "First day of the work period, as YYYY-MM-DD",
    example: "2026-11-01",
  })
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsISO8601(
    { strict: false },
    { message: "fromDate must be a YYYY-MM-DD date." },
  )
  fromDate?: string;

  @ApiPropertyOptional({
    description: "Last day of the work period, as YYYY-MM-DD",
    example: "2026-11-15",
  })
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsISO8601(
    { strict: false },
    { message: "toDate must be a YYYY-MM-DD date." },
  )
  toDate?: string;

  @ApiPropertyOptional({
    description:
      "When true, leave out assignments on the test projects configured in TEST_PROJECT_IDS.",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  @Transform(transformBoolean)
  excludeTestProjects?: boolean;
}

/** The Paid Work Periods filters: the work period ones, plus when the payment was made. */
export class PaidWorkPeriodQueryDto extends WorkPeriodQueryDto {
  @ApiPropertyOptional({
    description:
      "First day the payment was made, as YYYY-MM-DD. With a work period too, a row matches either range.",
    example: "2026-11-01",
  })
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsISO8601(
    { strict: false },
    { message: "paidFromDate must be a YYYY-MM-DD date." },
  )
  paidFromDate?: string;

  @ApiPropertyOptional({
    description:
      "Last day the payment was made, as YYYY-MM-DD. With a work period too, a row matches either range.",
    example: "2026-11-30",
  })
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsISO8601(
    { strict: false },
    { message: "paidToDate must be a YYYY-MM-DD date." },
  )
  paidToDate?: string;
}

export class WorkPeriodListMetaDto {
  @ApiProperty({ description: "Current page", example: 1 })
  page: number;

  @ApiProperty({ description: "Items per page", example: 20 })
  perPage: number;

  @ApiProperty({ description: "Total matching rows", example: 42 })
  totalCount: number;

  @ApiProperty({ description: "Total pages", example: 3 })
  totalPages: number;
}

/** Where a paid work period came from. */
export enum PaidWorkPeriodSource {
  /** Paid from approved timesheets: the work period is the dates of the entries it paid. */
  TIMESHEET = "TIMESHEET",
  /** Paid from the assignment directly, without timesheets: it has no work period of its own. */
  ASSIGNMENT = "ASSIGNMENT",
}

export class PaidWorkPeriodRowDto {
  @ApiProperty({ description: "Stable row id" })
  id: string;

  @ApiProperty({ enum: PaidWorkPeriodSource })
  source: PaidWorkPeriodSource;

  @ApiPropertyOptional({
    description:
      "Finance payment (winning) id. Null for a timesheet payment finance has no record of.",
    nullable: true,
    type: String,
  })
  paymentId: string | null;

  @ApiProperty({ description: "Engagement id" })
  engagementId: string;

  @ApiProperty({ description: "Engagement title" })
  engagementTitle: string;

  @ApiProperty({ description: "Project id the engagement belongs to" })
  projectId: string;

  @ApiProperty({ description: "Assignment id" })
  assignmentId: string;

  @ApiProperty({ description: "Assignee's user id" })
  assigneeId: string;

  @ApiProperty({ description: "Assignee's handle" })
  assigneeHandle: string;

  @ApiProperty({
    description:
      "First day of the work period, as YYYY-MM-DD. For a payment made without timesheets, the work period it was made for, or the paid date when it records none.",
  })
  workPeriodStart: string;

  @ApiProperty({
    description:
      "Last day of the work period, as YYYY-MM-DD. For a payment made without timesheets, the work period it was made for, or the paid date when it records none.",
  })
  workPeriodEnd: string;

  @ApiProperty({ description: "When the payment was made" })
  paidAt: Date;

  @ApiPropertyOptional({ nullable: true, type: String })
  paidBy: string | null;

  @ApiPropertyOptional({
    description: "Handle of whoever made the payment",
    nullable: true,
    type: String,
  })
  paidByHandle: string | null;

  @ApiPropertyOptional({
    description: "Paid hours",
    nullable: true,
    type: Number,
  })
  hours: number | null;

  @ApiPropertyOptional({
    description:
      "What the member is paid, without the billing-account markup. Null when finance could not be read.",
    nullable: true,
    type: Number,
  })
  memberPaymentAmount: number | null;

  @ApiPropertyOptional({
    description:
      "Billing-account challenge fee on the payment. Null when finance could not be read or recorded none.",
    nullable: true,
    type: Number,
  })
  challengeFee: number | null;
}

export class PaidWorkPeriodTotalsDto {
  @ApiProperty({ description: "Sum of the member payments", example: 1600 })
  memberPaymentAmount: number;

  @ApiProperty({ description: "Sum of the challenge fees", example: 240 })
  challengeFee: number;

  @ApiProperty({
    description: "Sum of the member payments and challenge fees",
    example: 1840,
  })
  total: number;
}

export class PaidWorkPeriodListResponseDto {
  @ApiProperty({ type: PaidWorkPeriodRowDto, isArray: true })
  data: PaidWorkPeriodRowDto[];

  @ApiProperty({ type: WorkPeriodListMetaDto })
  meta: WorkPeriodListMetaDto;

  @ApiPropertyOptional({
    description:
      "Totals over every row matching the filters, on all pages. Null when finance could not be read, as the amounts are unknown.",
    type: PaidWorkPeriodTotalsDto,
    nullable: true,
  })
  totals: PaidWorkPeriodTotalsDto | null;

  @ApiProperty({
    description:
      "False when finance could not be read: payments made without timesheets are missing and amounts are blank.",
  })
  financeAvailable: boolean;
}

/** A work period's state on the Summary view. */
export enum WorkPeriodStatus {
  NOT_SUBMITTED = "NOT_SUBMITTED",
  PENDING_APPROVAL = "PENDING_APPROVAL",
  APPROVED = "APPROVED",
  PAID = "PAID",
}

export class WorkPeriodSummaryPeriodDto {
  @ApiProperty({
    description: "First day, as YYYY-MM-DD",
    example: "2026-11-01",
  })
  start: string;

  @ApiProperty({
    description: "Last day, as YYYY-MM-DD",
    example: "2026-11-07",
  })
  end: string;

  @ApiProperty({ enum: WorkPeriodStatus })
  status: WorkPeriodStatus;
}

export class WorkPeriodSummaryRowDto {
  @ApiProperty({ description: "Stable row id; the assignment id" })
  id: string;

  @ApiProperty({ description: "Engagement id" })
  engagementId: string;

  @ApiProperty({ description: "Engagement title" })
  engagementTitle: string;

  @ApiProperty({ description: "Project id the engagement belongs to" })
  projectId: string;

  @ApiProperty({ description: "Assignment id" })
  assignmentId: string;

  @ApiProperty({ description: "Assignee's user id" })
  assigneeId: string;

  @ApiProperty({ description: "Assignee's handle" })
  assigneeHandle: string;

  @ApiProperty({
    description:
      "The requested period split into consecutive runs of days in the same state, in date order. " +
      "Only the days the assignment covers are included.",
    type: WorkPeriodSummaryPeriodDto,
    isArray: true,
  })
  periods: WorkPeriodSummaryPeriodDto[];
}

export class WorkPeriodSummaryResponseDto {
  @ApiProperty({ type: WorkPeriodSummaryRowDto, isArray: true })
  data: WorkPeriodSummaryRowDto[];

  @ApiProperty({ type: WorkPeriodListMetaDto })
  meta: WorkPeriodListMetaDto;
}
