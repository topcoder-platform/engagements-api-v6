import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsArray,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from "class-validator";
import {
  EngagementLeadStatus,
  EngagementLeadStatusInitiator,
  EngagementLeadType,
  EngagementModel,
  ExperienceLevel,
  LeadPriority,
} from "@prisma/client";
import { PaginationDto } from "../../engagements/dto";
import { IsNotWhitespace, transformArray } from "../../common/validation.util";

export enum EngagementLeadStatusGroup {
  NEW = "NEW",
  SOURCING = "SOURCING",
  SCREENING = "SCREENING",
  FULFILLED = "FULFILLED",
  PARTIALLY_FULFILLED = "PARTIALLY_FULFILLED",
  ON_HOLD_SOURCING = "ON_HOLD_SOURCING",
  ON_HOLD_SCREENING = "ON_HOLD_SCREENING",
  LOST_SOURCING = "LOST_SOURCING",
  LOST_SCREENING = "LOST_SCREENING",
  /** Both On Hold statuses. */
  ON_HOLD = "ON_HOLD",
  /** Both Lost statuses. */
  LOST = "LOST",
  /** @deprecated Under Review is now Sourcing. Use SOURCING. */
  UNDER_REVIEW = "UNDER_REVIEW",
  /** @deprecated Use SOURCING. Kept so clients built before the rename keep working. */
  IN_PROGRESS = "IN_PROGRESS",
  /** @deprecated Converted leads are now in Sourcing. Use SOURCING. */
  CONVERTED = "CONVERTED",
  /** @deprecated Use LOST. */
  DECLINED = "DECLINED",
}

/**
 * Statuses a Talent Manager can pick on the lead view page. ON_HOLD and LOST are saved as the
 * On Hold or Lost status of the lead's stage: Sourcing for a new lead or one in a Sourcing status,
 * Screening for any other lead.
 */
export enum EngagementLeadStatusUpdate {
  NEW = "SUBMITTED",
  SOURCING = "SOURCING",
  SCREENING = "SCREENING",
  FULFILLED = "FULFILLED",
  PARTIALLY_FULFILLED = "PARTIALLY_FULFILLED",
  ON_HOLD = "ON_HOLD",
  LOST = "LOST",
  /** @deprecated Under Review is now Sourcing. Use SOURCING. */
  UNDER_REVIEW = "UNDER_REVIEW",
  /** @deprecated Use LOST. */
  REJECTED = "REJECTED",
}

/** Whether an update marks the lead lost, which needs a reason. */
export function isLostStatusUpdate(
  status: EngagementLeadStatusUpdate | string | undefined,
): boolean {
  return (
    status === EngagementLeadStatusUpdate.LOST ||
    status === EngagementLeadStatusUpdate.REJECTED
  );
}

/** Whether an update puts the lead on hold. */
export function isOnHoldStatusUpdate(
  status: EngagementLeadStatusUpdate | string | undefined,
): boolean {
  return status === EngagementLeadStatusUpdate.ON_HOLD;
}

/** Whether an update puts the lead on hold or loses it, which needs a reason and an initiator. */
export function needsStatusReason(
  status: EngagementLeadStatusUpdate | string | undefined,
): boolean {
  return isLostStatusUpdate(status) || isOnHoldStatusUpdate(status);
}

export enum EngagementLeadSortField {
  PREFERRED_START_DATE = "preferredStartDate",
  PRIORITY = "priority",
  CREATED_AT = "createdAt",
}

export class EngagementLeadQueryDto extends PaginationDto {
  @ApiPropertyOptional({
    description: "Filter by the intake form the lead was submitted through",
    enum: EngagementLeadType,
  })
  @IsOptional()
  @IsEnum(EngagementLeadType)
  leadType?: EngagementLeadType;

  @ApiPropertyOptional({
    description: "Filter by account or customer name",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  accountName?: string;

  @ApiPropertyOptional({
    description: "Filter by strategic market unit",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  smu?: string;

  @ApiPropertyOptional({
    description: "Filter by engagement model",
    enum: EngagementModel,
  })
  @IsOptional()
  @IsEnum(EngagementModel)
  engagementModel?: EngagementModel;

  @ApiPropertyOptional({
    description: "Filter by role title",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  roleTitle?: string;

  @ApiPropertyOptional({
    description: "Filter by experience level",
    enum: ExperienceLevel,
  })
  @IsOptional()
  @IsEnum(ExperienceLevel)
  experienceLevel?: ExperienceLevel;

  @ApiPropertyOptional({
    description: "Filter by lead status",
    enum: EngagementLeadStatus,
  })
  @IsOptional()
  @IsEnum(EngagementLeadStatus)
  status?: EngagementLeadStatus;

  @ApiPropertyOptional({
    description:
      "Filter by one or more simplified status groups, as a comma-separated list or repeated param. Groups are ORed.",
    enum: EngagementLeadStatusGroup,
    isArray: true,
    example: [
      EngagementLeadStatusGroup.NEW,
      EngagementLeadStatusGroup.SOURCING,
    ],
  })
  @IsOptional()
  @IsArray()
  @IsEnum(EngagementLeadStatusGroup, { each: true })
  @Transform(transformArray)
  statusGroup?: EngagementLeadStatusGroup[];

  @ApiPropertyOptional({
    description: "Filter by priority",
    enum: LeadPriority,
  })
  @IsOptional()
  @IsEnum(LeadPriority)
  priority?: LeadPriority;

  @ApiPropertyOptional({
    description: "Sort field",
    enum: EngagementLeadSortField,
  })
  @IsOptional()
  @IsEnum(EngagementLeadSortField)
  sortBy?: EngagementLeadSortField;

  @ApiPropertyOptional({
    description: "Sort order",
    enum: ["asc", "desc"],
  })
  @IsOptional()
  @IsIn(["asc", "desc"])
  sortOrder?: "asc" | "desc";
}

export class UpdateEngagementLeadStatusDto {
  @ApiProperty({
    description:
      "Status to move the lead to; a lead can move from any status to any other. SUBMITTED is shown as New. ON_HOLD and LOST are saved as ON_HOLD_SOURCING or LOST_SOURCING for a lead in SUBMITTED, SOURCING, ON_HOLD_SOURCING or LOST_SOURCING, and as ON_HOLD_SCREENING or LOST_SCREENING for any other lead. UNDER_REVIEW (now SOURCING) and REJECTED (now LOST) are deprecated aliases.",
    enum: EngagementLeadStatusUpdate,
    example: EngagementLeadStatusUpdate.SOURCING,
  })
  @IsEnum(EngagementLeadStatusUpdate)
  status: EngagementLeadStatusUpdate;

  @ApiPropertyOptional({
    description:
      "Why the lead is lost or put on hold. Required when status is LOST (or its deprecated alias REJECTED) or ON_HOLD.",
    example: "The customer chose another vendor.",
  })
  @ValidateIf((dto: UpdateEngagementLeadStatusDto) =>
    needsStatusReason(dto.status),
  )
  @IsString()
  @IsNotEmpty()
  @IsNotWhitespace()
  @MaxLength(2000)
  reason?: string;

  @ApiPropertyOptional({
    description:
      "Who initiated losing the lead or putting it on hold. Required when status is LOST (or its deprecated alias REJECTED) or ON_HOLD.",
    enum: EngagementLeadStatusInitiator,
    example: EngagementLeadStatusInitiator.ACCOUNT,
  })
  @ValidateIf((dto: UpdateEngagementLeadStatusDto) =>
    needsStatusReason(dto.status),
  )
  @IsEnum(EngagementLeadStatusInitiator)
  initiatedBy?: EngagementLeadStatusInitiator;
}

export class CreateEngagementLeadNoteDto {
  @ApiProperty({
    description: "Talent Manager note to add to the lead.",
    example: "Customer prefers candidates with banking experience.",
  })
  @IsString()
  @IsNotEmpty()
  @IsNotWhitespace()
  @MaxLength(5000)
  content: string;
}

export class EngagementLeadNoteResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  content: string;

  @ApiProperty()
  createdAt: Date;

  @ApiPropertyOptional()
  createdBy?: string | null;
}

export class MarkEngagementLeadConvertedDto {
  @ApiProperty({
    description: "ID of the engagement created from this lead",
    example: "3d9b37b5-1a5d-4c48-a60f-5f73c2f7f1b6",
  })
  @IsString()
  @IsNotEmpty()
  engagementId: string;
}

export class EngagementLeadResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: EngagementLeadType })
  leadType: string;

  @ApiProperty()
  workEmail: string;

  @ApiProperty()
  accountName: string;

  @ApiProperty()
  smu: string;

  @ApiPropertyOptional()
  engagementModel?: string | null;

  @ApiPropertyOptional()
  roleTitle?: string | null;

  @ApiProperty()
  jobDescription: string;

  @ApiProperty({ type: [String] })
  requiredSkills: string[];

  @ApiPropertyOptional()
  experienceLevel?: string | null;

  @ApiPropertyOptional()
  minYearsExperience?: number | null;

  @ApiPropertyOptional()
  industryDomain?: string | null;

  @ApiProperty()
  resourcesRequired: number;

  @ApiPropertyOptional()
  preferredStartDate?: Date | null;

  @ApiProperty()
  engagementDuration: string;

  @ApiProperty()
  workingHoursPerDay: number;

  @ApiProperty()
  timeZoneRequirement: string;

  @ApiProperty()
  remoteWorkAccepted: boolean;

  @ApiPropertyOptional()
  workLocationRestrictions?: string | null;

  @ApiPropertyOptional()
  billRateCurrency?: string | null;

  @ApiPropertyOptional()
  billRateAmount?: string | null;

  @ApiPropertyOptional()
  maximumCost?: string | null;

  @ApiPropertyOptional()
  priority?: string | null;

  @ApiPropertyOptional()
  additionalRequirements?: string | null;

  @ApiProperty({
    type: [EngagementLeadNoteResponseDto],
    description: "Notes on the lead, oldest first.",
  })
  notes: EngagementLeadNoteResponseDto[];

  @ApiProperty()
  status: string;

  @ApiPropertyOptional({
    description: "Why the lead was lost; set only while it is lost.",
  })
  rejectionReason?: string | null;

  @ApiPropertyOptional({
    description: "Why the lead was put on hold; set only while it is on hold.",
  })
  onHoldReason?: string | null;

  @ApiPropertyOptional({
    description:
      "Who put the lead on hold or lost it; set only while it is on hold or lost. Leads put on hold or lost before this was recorded have none.",
    enum: EngagementLeadStatusInitiator,
  })
  statusInitiatedBy?: EngagementLeadStatusInitiator | null;

  @ApiPropertyOptional()
  convertedEngagementId?: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({
    description:
      "When the lead last changed: a status change or a note. Cost calculations do not count.",
  })
  updatedAt: Date;
}

export class EngagementLeadIntakeResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  message: string;
}

export class EngagementLeadPrefillSkillDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;
}

export class EngagementLeadPrefillDto {
  @ApiProperty()
  account: string;

  @ApiProperty()
  smu: string;

  @ApiProperty()
  spoc: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ type: [String] })
  requiredSkillNames: string[];

  @ApiProperty({
    description:
      "Standardized skills matched to the intake form's skill names, ready to use as engagement skills.",
    type: [EngagementLeadPrefillSkillDto],
  })
  requiredSkills: EngagementLeadPrefillSkillDto[];

  @ApiProperty({
    description:
      "Intake form skill names that did not match a standardized skill and must be added by hand.",
    type: [String],
  })
  unresolvedSkillNames: string[];

  @ApiPropertyOptional()
  roleLevel?: string | null;

  @ApiPropertyOptional()
  requiredMemberCount?: number | null;

  @ApiPropertyOptional()
  durationStartDate?: string | null;

  @ApiPropertyOptional()
  durationMonths?: number | null;

  @ApiPropertyOptional()
  compensationRange?: string | null;

  @ApiProperty({ type: [String] })
  timeZones: string[];

  @ApiProperty({ type: [String] })
  countries: string[];

  @ApiPropertyOptional()
  receivedDateFromAccount?: string | null;

  @ApiPropertyOptional()
  additionalRequirements?: string | null;
}
