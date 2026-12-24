import { ApiProperty, ApiPropertyOptional, PickType } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";
import {
  EngagementModel,
  ExperienceLevel,
  LeadPriority,
} from "@prisma/client";
import { IsNotWhitespace } from "../../common/validation.util";

export class CreateEngagementLeadIntakeDto {
  @ApiProperty({
    description: "Wipro work email address for the primary SPOC",
    example: "john.doe@wipro.com",
  })
  @IsEmail()
  @MaxLength(255)
  workEmail: string;

  @ApiProperty({
    description: "Account or customer name",
    example: "ABC Bank",
  })
  @IsString()
  @IsNotEmpty()
  @IsNotWhitespace()
  @MaxLength(255)
  accountName: string;

  @ApiProperty({
    description: "Strategic Market Unit (SMU)",
    example: "APMEA",
  })
  @IsString()
  @IsNotEmpty()
  @IsNotWhitespace()
  @MaxLength(255)
  smu: string;

  @ApiPropertyOptional({
    description:
      "Commercial engagement model. No longer collected on the intake form; accepted for older clients.",
    enum: EngagementModel,
    example: EngagementModel.TIME_AND_MATERIAL,
  })
  @IsOptional()
  @IsEnum(EngagementModel)
  engagementModel?: EngagementModel;

  @ApiProperty({
    description: "Role title for the engagement",
    example: "Full Stack Developer",
  })
  @IsString()
  @IsNotEmpty()
  @IsNotWhitespace()
  @MaxLength(255)
  roleTitle: string;

  @ApiProperty({
    description: "Detailed job description including responsibilities and deliverables",
    example: "Build and maintain enterprise web applications using React and Java.",
  })
  @IsString()
  @IsNotEmpty()
  @IsNotWhitespace()
  @MaxLength(10000)
  jobDescription: string;

  @ApiProperty({
    description: "Mandatory skills required for the role",
    example: ["React", "Java", "AWS"],
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((entry) => String(entry).trim()).filter(Boolean)
      : value,
  )
  requiredSkills: string[];

  @ApiPropertyOptional({
    description:
      "Required experience level. No longer collected on the intake form; accepted for older clients.",
    enum: ExperienceLevel,
    example: ExperienceLevel.SENIOR,
  })
  @IsOptional()
  @IsEnum(ExperienceLevel)
  experienceLevel?: ExperienceLevel;

  @ApiProperty({
    description: "Minimum years of relevant experience",
    example: 5,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minYearsExperience: number;

  @ApiPropertyOptional({
    description: "Industry domain experience requirement",
    example: "Banking",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  industryDomain?: string;

  @ApiProperty({
    description: "Number of resources required",
    example: 2,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  resourcesRequired: number;

  @ApiProperty({
    description: "Preferred start date for the resource(s)",
    example: "2026-04-01T00:00:00.000Z",
  })
  @IsDateString()
  preferredStartDate: string;

  @ApiProperty({
    description: "Expected engagement duration",
    example: "6 months",
  })
  @IsString()
  @IsNotEmpty()
  @IsNotWhitespace()
  @MaxLength(100)
  engagementDuration: string;

  @ApiProperty({
    description: "Expected working hours per day",
    example: 8,
  })
  @Type(() => Number)
  @IsNumber({ allowInfinity: false, allowNaN: false, maxDecimalPlaces: 2 })
  @Min(0.01)
  workingHoursPerDay: number;

  @ApiProperty({
    description: "Time zone or working-hours overlap requirement",
    example: "IST",
  })
  @IsString()
  @IsNotEmpty()
  @IsNotWhitespace()
  @MaxLength(255)
  timeZoneRequirement: string;

  @ApiProperty({
    description: "Whether a fully remote engagement is acceptable",
    example: true,
  })
  @IsBoolean()
  remoteWorkAccepted: boolean;

  @ApiPropertyOptional({
    description: "Country, region, or location constraints",
    example: "India-only",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  workLocationRestrictions?: string;

  @ApiProperty({
    description:
      "Maximum hourly rate the client will pay for the resource. Billing is based on actual hours worked.",
    example: "USD 100/hour",
  })
  @IsString()
  @IsNotEmpty()
  @IsNotWhitespace()
  @MaxLength(100)
  maximumCost: string;

  @ApiPropertyOptional({
    description:
      "Approved client bill rate currency. No longer collected on the intake form; accepted for older clients.",
    example: "USD",
  })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  billRateCurrency?: string;

  @ApiPropertyOptional({
    description:
      "Approved hourly bill rate amount. No longer collected on the intake form; accepted for older clients.",
    example: "100",
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  billRateAmount?: string;

  @ApiPropertyOptional({
    description: "Priority of the request",
    enum: LeadPriority,
    example: LeadPriority.HIGH,
  })
  @IsOptional()
  @IsEnum(LeadPriority)
  priority?: LeadPriority;

  @ApiPropertyOptional({
    description: "Additional requirements or constraints",
    example: "Prior client-facing experience required.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  additionalRequirements?: string;

  @ApiPropertyOptional({
    description:
      "Google reCAPTCHA v3 token for this submission. Required when the API has RECAPTCHA_SECRET configured.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  recaptchaToken?: string;
}

export class CreateWiproDirectEngagementLeadIntakeDto extends PickType(
  CreateEngagementLeadIntakeDto,
  [
    "workEmail",
    "accountName",
    "smu",
    "jobDescription",
    "requiredSkills",
    "resourcesRequired",
    "engagementDuration",
    "workingHoursPerDay",
    "timeZoneRequirement",
    "remoteWorkAccepted",
    "workLocationRestrictions",
    "recaptchaToken",
  ] as const,
) {
  @ApiPropertyOptional({
    description: "Preferred start date for the resource(s)",
    example: "2026-04-01T00:00:00.000Z",
  })
  @IsOptional()
  @IsDateString()
  preferredStartDate?: string;
}
