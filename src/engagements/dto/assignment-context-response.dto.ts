import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  AssignmentSource,
  AssignmentStatus,
  PaymentCycle,
} from "@prisma/client";
import { EngagementManagerResponseDto } from "../managers/dto";

export class AssignmentContextResponseDto {
  @ApiProperty({
    description: "Assignment ID",
    example: "9a9a5f4d-2a3b-4e9c-9f1c-2b3c4d5e6f7a",
  })
  assignmentId: string;

  @ApiProperty({
    description: "Engagement ID",
    example: "4c4dd8a7-2f5a-4f6d-8f7b-1d2c3b4a5e6f",
  })
  engagementId: string;

  @ApiProperty({
    description: "Project ID",
    example: "3d9b37b5-1a5d-4c48-a60f-5f73c2f7f1b6",
  })
  projectId: string;

  @ApiProperty({
    description:
      "Trusted billing account id assigned to the assignment's project, " +
      "or null when no billing account is configured",
    example: 80001063,
    nullable: true,
  })
  billingAccountId: number | null;

  @ApiPropertyOptional({
    description: "Project name",
    example: "Platform Modernization",
  })
  projectName?: string;

  @ApiProperty({
    description: "Engagement title",
    example: "Senior Frontend Engineer",
  })
  engagementTitle: string;

  @ApiProperty({
    description: "Assigned member ID",
    example: "123456",
  })
  memberId: string;

  @ApiProperty({
    description: "Assigned member handle",
    example: "jane_doe",
  })
  memberHandle: string;

  @ApiProperty({
    description: "Assignment status",
    enum: AssignmentStatus,
    example: AssignmentStatus.ASSIGNED,
  })
  status: AssignmentStatus;

  @ApiPropertyOptional({
    description: "Calculated assignment rate per week",
    example: "3020",
  })
  agreementRate?: string | null;

  @ApiPropertyOptional({
    description: "Assignment rate per hour in USD",
    example: "75.5",
  })
  ratePerHour?: string | null;

  @ApiPropertyOptional({
    description: "Assignment payment cycle",
    enum: PaymentCycle,
    example: PaymentCycle.WEEKLY,
  })
  paymentCycle?: PaymentCycle | null;

  @ApiPropertyOptional({
    description: "Assignment standard hours per day",
    example: 7.5,
  })
  standardHoursPerDay?: number | null;

  @ApiPropertyOptional({
    description: "Total hours allocated to the assignment",
    example: 480,
  })
  totalHours?: number | null;

  @ApiPropertyOptional({
    description: "Assignment duration in weeks (decimals allowed)",
    example: 12.4,
    type: Number,
    nullable: true,
  })
  durationWeeks?: number | null;

  @ApiPropertyOptional({
    description:
      "Other remarks detailing additional terms the member must agree to",
    example: "Complete onboarding within the first week.",
  })
  otherRemarks?: string | null;

  @ApiPropertyOptional({
    description: "Assignment billing start date",
    example: "2025-01-01T00:00:00.000Z",
  })
  startDate?: Date | null;

  @ApiPropertyOptional({
    description: "Actual assignment end date",
    example: "2025-03-01T00:00:00.000Z",
  })
  endDate?: Date | null;

  @ApiPropertyOptional({
    description: "Wipro ID end date",
    example: "2026-12-31T12:00:00.000Z",
  })
  wiproIdEndDate?: Date | null;

  @ApiPropertyOptional({
    description: "Candidate Wipro ID",
    example: "WIPRO-12345",
  })
  candidateWiproId?: string | null;

  @ApiPropertyOptional({
    description: "Assignment candidate source",
    enum: AssignmentSource,
    example: AssignmentSource.DIRECT,
  })
  source?: AssignmentSource | null;

  @ApiPropertyOptional({
    description:
      "Managers currently authorized to approve timesheets on this engagement. Removed managers are excluded.",
    type: EngagementManagerResponseDto,
    isArray: true,
  })
  managers?: EngagementManagerResponseDto[];
}
