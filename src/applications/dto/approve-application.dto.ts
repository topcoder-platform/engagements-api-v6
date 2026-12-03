import { ApiPropertyOptional } from "@nestjs/swagger";
import { AssignmentSource, PaymentCycle } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import {
  IsEnum,
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";

const POSITIVE_DECIMAL_PATTERN = /^(?:\d+|\d*\.\d+)$/;

export class ApproveApplicationDto {
  @ApiPropertyOptional({
    description: "Assignment billing start date",
    example: "2026-01-30T12:00:00.000Z",
  })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description:
      "Assignment duration in weeks. Decimals are allowed (up to 2 decimal places).",
    example: 12.4,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { allowInfinity: false, allowNaN: false, maxDecimalPlaces: 2 },
    {
      message:
        "durationWeeks must be a positive number of weeks with up to 2 decimal places",
    },
  )
  @Min(0.01, {
    message:
      "durationWeeks must be a positive number of weeks with up to 2 decimal places",
  })
  @Max(520, {
    message: "durationWeeks must not exceed 520 weeks",
  })
  durationWeeks?: number;

  @ApiPropertyOptional({
    description: "Assignment rate per hour in USD",
    example: "75.5",
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null) {
      return undefined;
    }
    const normalized = String(value).trim();
    return normalized.length > 0 ? normalized : undefined;
  })
  @IsString()
  @Matches(POSITIVE_DECIMAL_PATTERN, {
    message: "ratePerHour must be a positive number",
  })
  ratePerHour?: string;

  @ApiPropertyOptional({
    description: "Assignment payment cycle",
    enum: PaymentCycle,
    example: PaymentCycle.WEEKLY,
  })
  @IsOptional()
  @IsEnum(PaymentCycle)
  paymentCycle?: PaymentCycle;

  @ApiPropertyOptional({
    description: "Assignment standard hours per day",
    example: 7.5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { allowInfinity: false, allowNaN: false, maxDecimalPlaces: 2 },
    {
      message:
        "standardHoursPerDay must be a positive number with up to 2 decimal places",
    },
  )
  @Min(0.01, {
    message:
      "standardHoursPerDay must be a positive number with up to 2 decimal places",
  })
  standardHoursPerDay?: number;

  @ApiPropertyOptional({
    description:
      "Total hours allocated to the assignment. Optional; when set, hours left is this minus the hours already paid.",
    example: 480,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { allowInfinity: false, allowNaN: false, maxDecimalPlaces: 2 },
    {
      message:
        "totalHours must be a positive number with up to 2 decimal places",
    },
  )
  @Min(0.01, {
    message: "totalHours must be a positive number with up to 2 decimal places",
  })
  totalHours?: number;

  @ApiPropertyOptional({
    description:
      "Calculated assignment rate per week. When omitted, the API computes it from ratePerHour multiplied by standardHoursPerDay * 5.",
    example: "3020",
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null) {
      return undefined;
    }
    const normalized = String(value).trim();
    return normalized.length > 0 ? normalized : undefined;
  })
  @IsString()
  @Matches(POSITIVE_DECIMAL_PATTERN, {
    message: "agreementRate must be a positive number",
  })
  agreementRate?: string;

  @ApiPropertyOptional({
    description:
      "Other remarks detailing additional terms the member must agree to",
    example: "Complete onboarding within the first week.",
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null) {
      return undefined;
    }
    const normalized = String(value).trim();
    return normalized.length > 0 ? normalized : undefined;
  })
  @IsString()
  @MaxLength(2000)
  otherRemarks?: string;

  @ApiPropertyOptional({
    description: "Wipro ID end date",
    example: "2026-12-31T12:00:00.000Z",
  })
  @IsOptional()
  @IsDateString()
  wiproIdEndDate?: string;

  @ApiPropertyOptional({
    description: "Candidate Wipro ID",
    example: "WIPRO-12345",
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null) {
      return undefined;
    }
    const normalized = String(value).trim();
    return normalized.length > 0 ? normalized : undefined;
  })
  @IsString()
  @MaxLength(255)
  candidateWiproId?: string;

  @ApiPropertyOptional({
    description: "Assignment candidate source",
    enum: AssignmentSource,
    example: AssignmentSource.DIRECT,
  })
  @IsOptional()
  @IsEnum(AssignmentSource)
  source?: AssignmentSource;
}
