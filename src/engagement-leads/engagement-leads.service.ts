import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import {
  EngagementLead,
  EngagementLeadNote,
  EngagementLeadStatus,
  EngagementLeadType,
  ExperienceLevel,
  Prisma,
} from "@prisma/client";
import { nanoid } from "nanoid";
import { DbService } from "../db/db.service";
import { SkillsService } from "../integrations/skills.service";
import { PaginatedResponse } from "../engagements/dto";
import { EngagementLeadEmailService } from "./engagement-lead-email.service";
import {
  CreateEngagementLeadIntakeDto,
  CreateWiproDirectEngagementLeadIntakeDto,
  EngagementLeadPrefillDto,
  EngagementLeadQueryDto,
  EngagementLeadResponseDto,
  EngagementLeadSortField,
  EngagementLeadStatusGroup,
  EngagementLeadStatusUpdate,
  isLostStatusUpdate,
  isOnHoldStatusUpdate,
  UpdateEngagementLeadStatusDto,
} from "./dto";

/** Every lead response carries its notes, oldest first, so they read as a timeline. */
const LEAD_INCLUDE = {
  notes: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.EngagementLeadInclude;

// Leads that were qualified or converted before those statuses were retired count as in Sourcing.
const SOURCING_STATUSES: EngagementLeadStatus[] = [
  EngagementLeadStatus.SOURCING,
  EngagementLeadStatus.QUALIFIED,
  EngagementLeadStatus.CONVERTED,
];

const ON_HOLD_STATUSES: EngagementLeadStatus[] = [
  EngagementLeadStatus.ON_HOLD_SOURCING,
  EngagementLeadStatus.ON_HOLD_SCREENING,
];

const LOST_STATUSES: EngagementLeadStatus[] = [
  EngagementLeadStatus.LOST_SOURCING,
  EngagementLeadStatus.LOST_SCREENING,
];

/** Lead statuses each status group of the Leads page filter covers. */
const STATUS_GROUP_STATUSES: Record<
  EngagementLeadStatusGroup,
  EngagementLeadStatus[]
> = {
  [EngagementLeadStatusGroup.NEW]: [EngagementLeadStatus.SUBMITTED],
  [EngagementLeadStatusGroup.SOURCING]: SOURCING_STATUSES,
  [EngagementLeadStatusGroup.SCREENING]: [EngagementLeadStatus.SCREENING],
  [EngagementLeadStatusGroup.FULFILLED]: [EngagementLeadStatus.FULFILLED],
  [EngagementLeadStatusGroup.PARTIALLY_FULFILLED]: [
    EngagementLeadStatus.PARTIALLY_FULFILLED,
  ],
  [EngagementLeadStatusGroup.ON_HOLD_SOURCING]: [
    EngagementLeadStatus.ON_HOLD_SOURCING,
  ],
  [EngagementLeadStatusGroup.ON_HOLD_SCREENING]: [
    EngagementLeadStatus.ON_HOLD_SCREENING,
  ],
  [EngagementLeadStatusGroup.LOST_SOURCING]: [
    EngagementLeadStatus.LOST_SOURCING,
  ],
  [EngagementLeadStatusGroup.LOST_SCREENING]: [
    EngagementLeadStatus.LOST_SCREENING,
  ],
  [EngagementLeadStatusGroup.ON_HOLD]: ON_HOLD_STATUSES,
  [EngagementLeadStatusGroup.LOST]: LOST_STATUSES,
  [EngagementLeadStatusGroup.UNDER_REVIEW]: SOURCING_STATUSES,
  [EngagementLeadStatusGroup.IN_PROGRESS]: SOURCING_STATUSES,
  [EngagementLeadStatusGroup.CONVERTED]: SOURCING_STATUSES,
  [EngagementLeadStatusGroup.DECLINED]: LOST_STATUSES,
};

// A lead in any of these is still in the Sourcing stage, so putting it on hold or losing it saves
// the Sourcing status. Every other lead (Screening, Fulfilled, Partially Fulfilled, and On Hold or
// Lost Screening) is past Sourcing and gets the Screening status. Retired qualified and converted
// leads count as Sourcing.
const SOURCING_STAGE_STATUSES: EngagementLeadStatus[] = [
  EngagementLeadStatus.SUBMITTED,
  ...SOURCING_STATUSES,
  EngagementLeadStatus.ON_HOLD_SOURCING,
  EngagementLeadStatus.LOST_SOURCING,
];

/**
 * The status a requested update saves on the lead. On Hold and Lost take the lead's stage: Sourcing
 * for a new lead or one in a Sourcing status, Screening for any other lead.
 */
function resolveLeadStatus(
  current: EngagementLeadStatus,
  requested: EngagementLeadStatusUpdate,
): EngagementLeadStatus {
  const isScreening = !SOURCING_STAGE_STATUSES.includes(current);

  switch (requested) {
    case EngagementLeadStatusUpdate.NEW:
      return EngagementLeadStatus.SUBMITTED;
    case EngagementLeadStatusUpdate.SOURCING:
    case EngagementLeadStatusUpdate.UNDER_REVIEW:
      return EngagementLeadStatus.SOURCING;
    case EngagementLeadStatusUpdate.SCREENING:
      return EngagementLeadStatus.SCREENING;
    case EngagementLeadStatusUpdate.FULFILLED:
      return EngagementLeadStatus.FULFILLED;
    case EngagementLeadStatusUpdate.PARTIALLY_FULFILLED:
      return EngagementLeadStatus.PARTIALLY_FULFILLED;
    case EngagementLeadStatusUpdate.ON_HOLD:
      return isScreening
        ? EngagementLeadStatus.ON_HOLD_SCREENING
        : EngagementLeadStatus.ON_HOLD_SOURCING;
    case EngagementLeadStatusUpdate.LOST:
    case EngagementLeadStatusUpdate.REJECTED:
      return isScreening
        ? EngagementLeadStatus.LOST_SCREENING
        : EngagementLeadStatus.LOST_SOURCING;
    default:
      throw new BadRequestException(
        `Unknown engagement lead status ${String(requested)}.`,
      );
  }
}

type EngagementLeadWithNotes = EngagementLead & {
  notes: EngagementLeadNote[];
};

@Injectable()
export class EngagementLeadsService {
  private readonly logger = new Logger(EngagementLeadsService.name);

  constructor(
    private readonly db: DbService,
    private readonly skillsService: SkillsService,
    private readonly leadEmailService: EngagementLeadEmailService,
  ) {}

  private transformToResponseDto(
    lead: EngagementLeadWithNotes,
  ): EngagementLeadResponseDto {
    return {
      id: lead.id,
      leadType: lead.leadType,
      workEmail: lead.workEmail,
      accountName: lead.accountName,
      smu: lead.smu,
      engagementModel: lead.engagementModel,
      roleTitle: lead.roleTitle,
      jobDescription: lead.jobDescription,
      requiredSkills: lead.requiredSkills,
      experienceLevel: lead.experienceLevel,
      minYearsExperience: lead.minYearsExperience,
      industryDomain: lead.industryDomain,
      resourcesRequired: lead.resourcesRequired,
      preferredStartDate: lead.preferredStartDate,
      engagementDuration: lead.engagementDuration,
      workingHoursPerDay: lead.workingHoursPerDay,
      timeZoneRequirement: lead.timeZoneRequirement,
      remoteWorkAccepted: lead.remoteWorkAccepted,
      workLocationRestrictions: lead.workLocationRestrictions,
      billRateCurrency: lead.billRateCurrency,
      billRateAmount: lead.billRateAmount,
      maximumCost: lead.maximumCost,
      priority: lead.priority,
      additionalRequirements: lead.additionalRequirements,
      notes: lead.notes.map((note) => ({
        id: note.id,
        content: note.content,
        createdAt: note.createdAt,
        createdBy: note.createdBy,
      })),
      status: lead.status,
      rejectionReason: lead.rejectionReason,
      onHoldReason: lead.onHoldReason,
      statusInitiatedBy: lead.statusInitiatedBy,
      convertedEngagementId: lead.convertedEngagementId,
      createdAt: lead.createdAt,
      updatedAt: lead.updatedAt,
    };
  }

  async createFromIntake(
    intakeDto: CreateEngagementLeadIntakeDto,
  ): Promise<EngagementLeadResponseDto> {
    this.logger.debug("Creating engagement lead from intake", {
      workEmail: intakeDto.workEmail,
      accountName: intakeDto.accountName,
    });

    const lead = await this.db.engagementLead.create({
      data: {
        ...this.buildCommonLeadData(intakeDto),
        leadType: EngagementLeadType.WIPRO_CONSUMPTION,
        engagementModel: intakeDto.engagementModel ?? null,
        roleTitle: intakeDto.roleTitle.trim(),
        experienceLevel: intakeDto.experienceLevel ?? null,
        minYearsExperience: intakeDto.minYearsExperience,
        industryDomain: intakeDto.industryDomain?.trim() || null,
        preferredStartDate: new Date(intakeDto.preferredStartDate),
        billRateCurrency:
          intakeDto.billRateCurrency?.trim().toUpperCase() || null,
        billRateAmount: intakeDto.billRateAmount?.trim() || null,
        maximumCost: intakeDto.maximumCost.trim(),
        priority: intakeDto.priority ?? null,
        additionalRequirements:
          intakeDto.additionalRequirements?.trim() || null,
      },
      include: LEAD_INCLUDE,
    });

    this.notifyLeadSubmitted(lead);
    return this.transformToResponseDto(lead);
  }

  async createFromWiproDirectIntake(
    intakeDto: CreateWiproDirectEngagementLeadIntakeDto,
  ): Promise<EngagementLeadResponseDto> {
    this.logger.debug("Creating engagement lead from Wipro Direct intake", {
      workEmail: intakeDto.workEmail,
      accountName: intakeDto.accountName,
    });

    const lead = await this.db.engagementLead.create({
      data: {
        ...this.buildCommonLeadData(intakeDto),
        leadType: EngagementLeadType.WIPRO_DIRECT,
        preferredStartDate: intakeDto.preferredStartDate
          ? new Date(intakeDto.preferredStartDate)
          : null,
      },
      include: LEAD_INCLUDE,
    });

    this.notifyLeadSubmitted(lead);
    return this.transformToResponseDto(lead);
  }

  /**
   * Emails go out in the background so the intake response does not wait on them: the Flexi Talent
   * Managers hear about the new lead, and the submitter gets a confirmation.
   */
  private notifyLeadSubmitted(lead: EngagementLead): void {
    const submittedLead = {
      id: lead.id,
      leadType: lead.leadType,
      accountName: lead.accountName,
      roleTitle: lead.roleTitle,
    };

    void this.leadEmailService.sendLeadSubmittedEmails(submittedLead);
    void this.leadEmailService.sendLeadSubmissionConfirmationEmail({
      ...submittedLead,
      workEmail: lead.workEmail,
    });
  }

  private buildCommonLeadData(
    intakeDto: CreateWiproDirectEngagementLeadIntakeDto,
  ) {
    return {
      id: nanoid(),
      workEmail: intakeDto.workEmail.trim().toLowerCase(),
      accountName: intakeDto.accountName.trim(),
      smu: intakeDto.smu.trim(),
      jobDescription: intakeDto.jobDescription.trim(),
      requiredSkills: intakeDto.requiredSkills,
      resourcesRequired: intakeDto.resourcesRequired,
      engagementDuration: intakeDto.engagementDuration.trim(),
      workingHoursPerDay: intakeDto.workingHoursPerDay,
      timeZoneRequirement: intakeDto.timeZoneRequirement.trim(),
      remoteWorkAccepted: intakeDto.remoteWorkAccepted,
      workLocationRestrictions:
        intakeDto.workLocationRestrictions?.trim() || null,
      status: EngagementLeadStatus.SUBMITTED,
    };
  }

  async findAll(
    query: EngagementLeadQueryDto,
  ): Promise<PaginatedResponse<EngagementLeadResponseDto>> {
    const page = query.page ?? 1;
    const perPage = query.perPage ?? 20;
    const skip = (page - 1) * perPage;

    const where: Prisma.EngagementLeadWhereInput = {};

    if (query.leadType) {
      where.leadType = query.leadType;
    }

    if (query.accountName?.trim()) {
      where.accountName = {
        contains: query.accountName.trim(),
        mode: "insensitive",
      };
    }

    if (query.smu?.trim()) {
      where.smu = {
        contains: query.smu.trim(),
        mode: "insensitive",
      };
    }

    if (query.engagementModel) {
      where.engagementModel = query.engagementModel;
    }

    if (query.roleTitle?.trim()) {
      where.roleTitle = {
        contains: query.roleTitle.trim(),
        mode: "insensitive",
      };
    }

    if (query.experienceLevel) {
      where.experienceLevel = query.experienceLevel;
    }

    if (query.statusGroup?.length) {
      const statuses = Array.from(
        new Set(
          query.statusGroup.flatMap(
            (group) => STATUS_GROUP_STATUSES[group] ?? [],
          ),
        ),
      );
      where.status = statuses.length === 1 ? statuses[0] : { in: statuses };
    } else if (query.status) {
      where.status = query.status;
    }

    if (query.priority) {
      where.priority = query.priority;
    }

    const sortBy = query.sortBy ?? EngagementLeadSortField.CREATED_AT;
    const sortOrder = query.sortOrder ?? "desc";
    const orderBy: Prisma.EngagementLeadOrderByWithRelationInput =
      sortBy === EngagementLeadSortField.PRIORITY
        ? { priority: { sort: sortOrder, nulls: "last" } }
        : sortBy === EngagementLeadSortField.PREFERRED_START_DATE
          ? { preferredStartDate: { sort: sortOrder, nulls: "last" } }
          : { createdAt: sortOrder };

    const [leads, totalCount] = await Promise.all([
      this.db.engagementLead.findMany({
        where,
        orderBy,
        skip,
        take: perPage,
        include: LEAD_INCLUDE,
      }),
      this.db.engagementLead.count({ where }),
    ]);

    return {
      data: leads.map((lead) => this.transformToResponseDto(lead)),
      meta: {
        page,
        perPage,
        totalCount,
        totalPages: Math.ceil(totalCount / perPage) || 1,
      },
    };
  }

  async findOne(id: string): Promise<EngagementLeadResponseDto> {
    const lead = await this.db.engagementLead.findUnique({
      where: { id },
      include: LEAD_INCLUDE,
    });

    if (!lead) {
      throw new NotFoundException("Engagement lead not found.");
    }

    return this.transformToResponseDto(lead);
  }

  async updateStatus(
    id: string,
    updateDto: UpdateEngagementLeadStatusDto,
    updatedBy?: string,
  ): Promise<EngagementLeadResponseDto> {
    const lead = await this.db.engagementLead.findUnique({
      where: { id },
    });

    if (!lead) {
      throw new NotFoundException("Engagement lead not found.");
    }

    // A lead can move from any status to any other, but not to the one it is already in.
    const nextStatus = resolveLeadStatus(lead.status, updateDto.status);

    if (nextStatus === lead.status) {
      throw new BadRequestException(
        `The engagement lead is already ${lead.status}.`,
      );
    }

    // Losing a lead or putting it on hold needs a reason and who initiated it. Both are kept only
    // while the lead stays lost or on hold.
    const isLost = isLostStatusUpdate(updateDto.status);
    const isOnHold = isOnHoldStatusUpdate(updateDto.status);
    const reason = updateDto.reason?.trim() ?? "";

    if ((isLost || isOnHold) && !reason) {
      throw new BadRequestException(
        `A reason is required to ${isLost ? "mark an engagement lead as lost" : "put an engagement lead on hold"}.`,
      );
    }

    if ((isLost || isOnHold) && !updateDto.initiatedBy) {
      throw new BadRequestException(
        `Select who initiated ${isLost ? "losing" : "putting on hold"} the engagement lead.`,
      );
    }

    const updated = await this.updateLeadInStatus(
      { id, status: lead.status },
      {
        status: nextStatus,
        rejectionReason: isLost ? reason : null,
        onHoldReason: isOnHold ? reason : null,
        statusInitiatedBy: isLost || isOnHold ? updateDto.initiatedBy : null,
        updatedBy: updatedBy ?? null,
      },
    );

    return this.transformToResponseDto(updated);
  }

  /**
   * Updates a lead only while it is still in the status the update was worked out from. The new
   * status (and the stage of On Hold and Lost) depends on that status, so a lead another request
   * moved in the meantime is refused instead of saved with a stale stage.
   */
  private async updateLeadInStatus(
    where: Prisma.EngagementLeadWhereUniqueInput & {
      status: EngagementLeadStatus;
    },
    data: Prisma.EngagementLeadUpdateInput,
  ): Promise<EngagementLeadWithNotes> {
    try {
      return await this.db.engagementLead.update({
        where,
        data,
        include: LEAD_INCLUDE,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2025"
      ) {
        throw new ConflictException(
          "The engagement lead was changed by someone else. Reload it and try again.",
        );
      }

      throw error;
    }
  }

  async addNote(
    id: string,
    content: string,
    createdBy?: string,
  ): Promise<EngagementLeadResponseDto> {
    const lead = await this.db.engagementLead.findUnique({
      where: { id },
    });

    if (!lead) {
      throw new NotFoundException("Engagement lead not found.");
    }

    // Notes can be added whatever the lead's status, including lost and completed leads.
    const trimmed = content.trim();
    if (!trimmed) {
      throw new BadRequestException("Note content cannot be empty.");
    }

    // A note counts as an update to the lead (the leads list shows it as Last Updated on). Only the
    // notes are written here, so the lead's own timestamp is set explicitly.
    const updated = await this.db.engagementLead.update({
      where: { id },
      data: {
        updatedAt: new Date(),
        updatedBy: createdBy ?? null,
        notes: {
          create: {
            content: trimmed,
            createdBy: createdBy ?? null,
          },
        },
      },
      include: LEAD_INCLUDE,
    });

    return this.transformToResponseDto(updated);
  }

  async markConverted(
    id: string,
    engagementId: string,
    updatedBy?: string,
  ): Promise<EngagementLeadResponseDto> {
    const lead = await this.db.engagementLead.findUnique({
      where: { id },
    });

    if (!lead) {
      throw new NotFoundException("Engagement lead not found.");
    }

    if (lead.convertedEngagementId) {
      throw new BadRequestException(
        "An engagement has already been created from this lead.",
      );
    }

    // A new lead moves to Sourcing while the engagement is being filled, and one already in
    // Screening stays there; it is marked fulfilled by hand once it is.
    // A lead that was lost or on hold is not anymore, so its reason and initiator go.
    const updated = await this.updateLeadInStatus(
      { id, status: lead.status, convertedEngagementId: null },
      {
        status:
          lead.status === EngagementLeadStatus.SCREENING
            ? EngagementLeadStatus.SCREENING
            : EngagementLeadStatus.SOURCING,
        convertedEngagementId: engagementId,
        rejectionReason: null,
        onHoldReason: null,
        statusInitiatedBy: null,
        updatedBy: updatedBy ?? null,
      },
    );

    return this.transformToResponseDto(updated);
  }

  async getEngagementPrefill(id: string): Promise<EngagementLeadPrefillDto> {
    const lead = await this.findOne(id);
    // Leads keep the skill names picked on the intake form, while engagements need standardized
    // skill ids, so the names are matched here and only the misses are left for the TM.
    const skillResolution = await this.skillsService.resolveSkillFilterValues(
      lead.requiredSkills,
    );

    return {
      ...this.mapLeadToPrefill(lead),
      requiredSkills: skillResolution.skillIds.map((skillId) => ({
        id: skillId,
        name: skillResolution.skillNamesById.get(skillId) ?? skillId,
      })),
      unresolvedSkillNames: skillResolution.unresolvedNames,
    };
  }

  private mapLeadToPrefill(
    lead: EngagementLeadResponseDto,
  ): Omit<EngagementLeadPrefillDto, "requiredSkills" | "unresolvedSkillNames"> {
    const descriptionParts = [lead.jobDescription];

    if (lead.industryDomain) {
      descriptionParts.push(
        `\n\nIndustry Domain Experience: ${lead.industryDomain}`,
      );
    }

    if (lead.engagementModel) {
      const modelLabel =
        lead.engagementModel === "TIME_AND_MATERIAL"
          ? "Time & Material (T&M)"
          : "Fixed Price Project (FPP)";
      descriptionParts.push(`\n\nEngagement Model: ${modelLabel}`);
    }

    if (lead.minYearsExperience) {
      descriptionParts.push(
        `\n\nMinimum Years of Experience: ${lead.minYearsExperience}`,
      );
    }

    if (!lead.remoteWorkAccepted) {
      descriptionParts.push(
        "\n\nRemote Work: Fully remote engagement is NOT acceptable.",
      );
    }

    if (lead.workLocationRestrictions) {
      descriptionParts.push(
        `\n\nWork Location Restrictions: ${lead.workLocationRestrictions}`,
      );
    }

    if (lead.additionalRequirements) {
      descriptionParts.push(
        `\n\nAdditional Requirements: ${lead.additionalRequirements}`,
      );
    }

    return {
      account: lead.accountName,
      smu: lead.smu,
      spoc: lead.workEmail,
      title: lead.roleTitle ?? "",
      description: descriptionParts.join(""),
      requiredSkillNames: lead.requiredSkills,
      roleLevel: this.mapExperienceLevelToRoleLevel(lead.experienceLevel),
      requiredMemberCount: lead.resourcesRequired,
      durationStartDate: lead.preferredStartDate?.toISOString() ?? null,
      durationMonths: this.parseDurationMonths(lead.engagementDuration),
      compensationRange: this.getCompensationRange(lead),
      timeZones: this.parseTimeZones(lead.timeZoneRequirement),
      countries: this.parseCountries(lead.workLocationRestrictions),
      receivedDateFromAccount: lead.createdAt.toISOString(),
      additionalRequirements: lead.additionalRequirements ?? null,
    };
  }

  // Leads submitted before the maximum cost field only carry the bill rate currency and amount.
  private getCompensationRange(lead: EngagementLeadResponseDto): string | null {
    if (lead.maximumCost) {
      return lead.maximumCost;
    }

    return lead.billRateCurrency && lead.billRateAmount
      ? `${lead.billRateCurrency} ${lead.billRateAmount}/hour`
      : null;
  }

  private mapExperienceLevelToRoleLevel(
    experienceLevel?: string | null,
  ): string | null {
    switch (experienceLevel as ExperienceLevel) {
      case ExperienceLevel.JUNIOR:
        return "JUNIOR";
      case ExperienceLevel.MID:
        return "MID";
      case ExperienceLevel.SENIOR:
      case ExperienceLevel.LEAD_ARCHITECT:
        return "SENIOR";
      default:
        return null;
    }
  }

  private parseDurationMonths(duration: string): number | null {
    const normalized = duration.trim().toLowerCase();

    if (normalized === "ongoing") {
      return null;
    }

    const match = normalized.match(/(\d+)\s*month/);
    if (match) {
      return Number.parseInt(match[1], 10);
    }

    const weekMatch = normalized.match(/(\d+)\s*week/);
    if (weekMatch) {
      return Math.max(1, Math.ceil(Number.parseInt(weekMatch[1], 10) / 4));
    }

    return null;
  }

  private parseTimeZones(timeZoneRequirement: string): string[] {
    const normalized = timeZoneRequirement.trim();

    if (!normalized || normalized.toUpperCase() === "ANY") {
      return ["ANY"];
    }

    return normalized
      .split(/[,;/]/)
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  private parseCountries(workLocationRestrictions?: string | null): string[] {
    if (!workLocationRestrictions?.trim()) {
      return ["ANY"];
    }

    const normalized = workLocationRestrictions.trim();

    if (normalized.toUpperCase() === "ANY") {
      return ["ANY"];
    }

    return [normalized];
  }
}
