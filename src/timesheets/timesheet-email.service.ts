import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventBusService } from "../integrations/event-bus.service";
import { IdentityService } from "../integrations/identity.service";
import { MemberService } from "../integrations/member.service";
import {
  EngagementManagerSummary,
  TimesheetAccessService,
} from "./timesheet-access.service";
import {
  TIMESHEET_MAX_RANGE_DAYS,
  TIMESHEET_SYSTEM_ACTOR,
  TimesheetEventTopics,
} from "./timesheet-constants";
import {
  addWorkDays,
  countWorkDays,
  parseWorkDateFilter,
  toWorkDateString,
} from "./timesheet-dates.util";
import type { TimesheetEventPayload } from "./timesheet-events.service";

/** Who a lifecycle email goes to: the assignee, or every current manager of the engagement. */
type TimesheetEmailAudience = "member" | "managers";

interface TimesheetEmailRoute {
  templateKey: string;
  audience: TimesheetEmailAudience;
  logLabel: string;
  /**
   * Also sends the managers' email to the Flexi Talent Managers (the Identity role named by
   * `FLEXI_TALENT_MANAGER_ROLE_NAME`), who oversee every engagement's timesheets.
   */
  includeFlexiTalentManagers?: boolean;
}

const DEFAULT_FLEXI_TALENT_MANAGER_ROLE = "Flexi Talent Manager";

/**
 * The emails each lifecycle topic sends (requirements §10), usually one. Reopened and overridden share a
 * template: to the member both mean "hours you had approved were changed by an administrator", and
 * `changeType` lets the template word the two cases differently. Auto-approval sends two, worded
 * separately for the managers and the member.
 */
const TIMESHEET_EMAIL_ROUTES: Record<
  string,
  TimesheetEmailRoute | TimesheetEmailRoute[]
> = {
  [TimesheetEventTopics.Submitted]: {
    templateKey: "SENDGRID_TIMESHEET_SUBMITTED_TEMPLATE_ID",
    audience: "managers",
    logLabel: "timesheet submitted",
  },
  [TimesheetEventTopics.Unsubmitted]: {
    templateKey: "SENDGRID_TIMESHEET_RESUBMISSION_REQUIRED_TEMPLATE_ID",
    audience: "member",
    logLabel: "timesheet resubmission required",
  },
  [TimesheetEventTopics.Approved]: {
    templateKey: "SENDGRID_TIMESHEET_APPROVED_TEMPLATE_ID",
    audience: "member",
    logLabel: "timesheet approved",
  },
  [TimesheetEventTopics.AutoApproved]: [
    {
      templateKey: "SENDGRID_TIMESHEET_AUTO_APPROVED_MANAGER_TEMPLATE_ID",
      audience: "managers",
      logLabel: "timesheet auto-approved (managers)",
      includeFlexiTalentManagers: true,
    },
    {
      templateKey: "SENDGRID_TIMESHEET_AUTO_APPROVED_MEMBER_TEMPLATE_ID",
      audience: "member",
      logLabel: "timesheet auto-approved (member)",
    },
  ],
  [TimesheetEventTopics.Reopened]: {
    templateKey: "SENDGRID_TIMESHEET_ADMIN_CHANGED_TEMPLATE_ID",
    audience: "member",
    logLabel: "timesheet reopened",
  },
  [TimesheetEventTopics.ReturnedForCorrections]: {
    templateKey: "SENDGRID_TIMESHEET_RETURNED_FOR_CORRECTIONS_TEMPLATE_ID",
    audience: "member",
    logLabel: "timesheet returned for corrections",
  },
  [TimesheetEventTopics.RevertedToDraft]: {
    templateKey: "SENDGRID_TIMESHEET_REVERTED_TO_DRAFT_TEMPLATE_ID",
    audience: "member",
    logLabel: "timesheet reverted to draft",
  },
  [TimesheetEventTopics.AdminOverride]: {
    templateKey: "SENDGRID_TIMESHEET_ADMIN_CHANGED_TEMPLATE_ID",
    audience: "member",
    logLabel: "timesheet modified",
  },
};

const MANAGER_ASSIGNED_TEMPLATE_KEY =
  "SENDGRID_ENGAGEMENT_MANAGER_ASSIGNED_TEMPLATE_ID";

const APPROVAL_REMINDER_TEMPLATE_KEY =
  "SENDGRID_TIMESHEET_APPROVAL_REMINDER_TEMPLATE_ID";

/**
 * The engagements app's timesheet landing list, opened on what is waiting for the reader's approval.
 * The list scopes rows to the engagements the reader manages, so this shows "awaiting your approval".
 */
const PENDING_APPROVAL_TIMESHEETS_PATH = "timesheets?status=pending-approval";

const SUBMISSION_REMINDER_TEMPLATE_KEY =
  "SENDGRID_TIMESHEET_SUBMISSION_REMINDER_TEMPLATE_ID";

/** Loose address check, enough to tell an email apart from an employee id typed in the same field. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Pre-formatted people lines, in the same `Name (handle)` form the timesheet header shows. */
interface TimesheetPeople {
  memberDisplayName: string;
  managerDisplayNames: string;
  actorDisplayName: string;
}

interface EmailRecipient {
  userId: string;
  email: string;
  firstName: string;
  handle: string;
}

export interface SubmissionReminderEmailParams {
  engagementId: string;
  engagementTitle: string;
  assignmentId: string;
  memberUserId: string;
  memberHandle: string;
  /**
   * The assignment's Candidate Wipro ID. Admins enter either the member's Wipro email or an employee
   * id there, so it is only used as an address when it looks like one.
   */
  candidateWiproId?: string | null;
  /** YYYY-MM-DD */
  fromDate: string;
  /** YYYY-MM-DD */
  toDate: string;
}

export interface ManagerAssignedEmailParams {
  engagementId: string;
  engagementTitle: string;
  managerUserId: string;
  managerHandle: string;
  actorHandle?: string | null;
}

/**
 * One email per person: a Flexi Talent Manager who also manages the engagement is emailed once.
 * Addresses are compared case-insensitively.
 */
function withoutDuplicates(recipients: EmailRecipient[]): EmailRecipient[] {
  const seenUserIds = new Set<string>();
  const seenEmails = new Set<string>();

  return recipients.filter((recipient) => {
    const email = recipient.email.toLowerCase();
    if (seenUserIds.has(recipient.userId) || seenEmails.has(email)) {
      return false;
    }

    seenUserIds.add(recipient.userId);
    seenEmails.add(email);
    return true;
  });
}

/**
 * Timesheet workflow emails, published as `external.action.email` events the same way the assignment
 * offer emails are.
 *
 * Nothing here throws. Every send runs after the workflow mutation has committed, so a missing
 * template id, an unresolvable recipient, or a bus failure is logged and the caller carries on.
 */
@Injectable()
export class TimesheetEmailService {
  private readonly logger = new Logger(TimesheetEmailService.name);

  constructor(
    private readonly access: TimesheetAccessService,
    private readonly memberService: MemberService,
    private readonly eventBusService: EventBusService,
    private readonly configService: ConfigService,
    private readonly identityService: IdentityService,
  ) {}

  /**
   * Sends the email that belongs to a timesheet lifecycle event, if any.
   */
  async sendForEvent(
    topic: string,
    payload: TimesheetEventPayload,
  ): Promise<void> {
    const routes = TIMESHEET_EMAIL_ROUTES[topic];
    if (!routes) {
      return;
    }

    for (const route of Array.isArray(routes) ? routes : [routes]) {
      await this.sendRoute(topic, route, payload);
    }
  }

  private async sendRoute(
    topic: string,
    route: TimesheetEmailRoute,
    payload: TimesheetEventPayload,
  ): Promise<void> {
    try {
      const templateId = this.resolveTemplateId(
        route.templateKey,
        route.logLabel,
      );
      if (!templateId) {
        return;
      }

      // The managers are the recipients of a submitted email, so a failed lookup has to stop it. A
      // member email only lists them, and is still worth sending without that line.
      const managers =
        route.audience === "managers"
          ? await this.findManagers(payload.engagementId)
          : await this.findManagersForDisplay(payload);
      const audienceRecipients =
        route.audience === "managers"
          ? await this.resolveManagerRecipients(managers)
          : await this.resolveMemberRecipients(
              payload.memberId,
              payload.memberHandle,
            );
      const recipients = route.includeFlexiTalentManagers
        ? withoutDuplicates([
            ...audienceRecipients,
            ...(await this.resolveFlexiTalentManagerRecipients()),
          ])
        : audienceRecipients;

      if (!recipients.length) {
        this.logger.warn(
          `${route.logLabel} email skipped for assignment ${payload.assignmentId}: no recipient with an email address.`,
        );
        return;
      }

      const people = await this.resolvePeople(payload, managers);
      const data = this.buildTimesheetData(topic, payload, people);

      await Promise.all(
        recipients.map((recipient) =>
          this.publish(
            templateId,
            recipient,
            {
              ...data,
              recipientFirstName: recipient.firstName,
              recipientHandle: recipient.handle,
            },
            route.logLabel,
          ),
        ),
      );
    } catch (error) {
      this.logger.error(
        `Failed to send ${route.logLabel} email for assignment ${payload.assignmentId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }

  /**
   * Tells a newly assigned manager they can now review and approve the engagement's timesheets.
   */
  async sendManagerAssignedEmail(
    params: ManagerAssignedEmailParams,
  ): Promise<void> {
    const logLabel = "engagement manager assigned";

    try {
      const templateId = this.resolveTemplateId(
        MANAGER_ASSIGNED_TEMPLATE_KEY,
        logLabel,
      );
      if (!templateId) {
        return;
      }

      const [recipient] = await this.resolveMemberRecipients(
        params.managerUserId,
        params.managerHandle,
      );
      if (!recipient) {
        this.logger.warn(
          `${logLabel} email skipped: no email found for manager ${params.managerUserId}.`,
        );
        return;
      }

      await this.publish(
        templateId,
        recipient,
        {
          recipientFirstName: recipient.firstName,
          recipientHandle: recipient.handle,
          engagementId: params.engagementId,
          engagementTitle: params.engagementTitle,
          actorHandle: params.actorHandle ?? "",
          timesheetsUrl: this.buildEngagementsAppUrl("timesheets"),
        },
        logLabel,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send ${logLabel} email for manager ${params.managerUserId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }

  /** True when the approval reminder template is configured, so a reminder can be sent at all. */
  isApprovalReminderConfigured(): boolean {
    return Boolean(
      this.configService.get<string>(APPROVAL_REMINDER_TEMPLATE_KEY)?.trim(),
    );
  }

  /**
   * Reminds one engagement manager that timesheets are waiting for their approval. Sent on an
   * administrator's request from the Work App's Pending Timesheet Approvals tab.
   *
   * Unlike the lifecycle emails this reports back: true when the email was handed to the bus, false
   * when the template is missing, the manager has no email address, or publishing failed.
   */
  async sendApprovalReminderEmail(
    manager: EngagementManagerSummary,
  ): Promise<boolean> {
    const logLabel = "timesheet approval reminder";

    try {
      const templateId = this.resolveTemplateId(
        APPROVAL_REMINDER_TEMPLATE_KEY,
        logLabel,
      );
      if (!templateId) {
        return false;
      }

      const [recipient] = await this.resolveMemberRecipients(
        manager.userId,
        manager.handle,
      );
      if (!recipient) {
        this.logger.warn(
          `${logLabel} email skipped: no email found for manager ${manager.userId}.`,
        );
        return false;
      }

      return await this.publish(
        templateId,
        recipient,
        {
          recipientFirstName: recipient.firstName,
          recipientHandle: recipient.handle,
          timesheetsUrl: this.buildEngagementsAppUrl(
            PENDING_APPROVAL_TIMESHEETS_PATH,
          ),
        },
        logLabel,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send ${logLabel} email for manager ${manager.userId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return false;
    }
  }

  /** True when the submission reminder template is configured, so a reminder can be sent at all. */
  isSubmissionReminderConfigured(): boolean {
    return Boolean(
      this.configService.get<string>(SUBMISSION_REMINDER_TEMPLATE_KEY)?.trim(),
    );
  }

  /**
   * Reminds a member to submit their timesheet for a work period. Sent on an administrator's request
   * from the Work App's Pending Timesheet Submissions tab.
   *
   * Goes to the member's Topcoder email and, when the assignment holds one, their Wipro email - in one
   * email, since both addresses belong to the same person. Reports true when it was handed to the bus.
   */
  async sendSubmissionReminderEmail(
    params: SubmissionReminderEmailParams,
  ): Promise<boolean> {
    const logLabel = "timesheet submission reminder";

    try {
      const templateId = this.resolveTemplateId(
        SUBMISSION_REMINDER_TEMPLATE_KEY,
        logLabel,
      );
      if (!templateId) {
        return false;
      }

      const [member] = await this.resolveMemberRecipients(
        params.memberUserId,
        params.memberHandle,
      );
      const wiproEmail = String(params.candidateWiproId ?? "").trim();
      const emails = Array.from(
        new Set(
          [member?.email, EMAIL_PATTERN.test(wiproEmail) ? wiproEmail : ""]
            .filter((email): email is string => Boolean(email))
            .map((email) => email.toLowerCase()),
        ),
      );

      if (!emails.length) {
        this.logger.warn(
          `${logLabel} email skipped for assignment ${params.assignmentId}: no email found for member ${params.memberUserId}.`,
        );
        return false;
      }

      const fromDate = formatWorkDate(params.fromDate);
      const toDate = formatWorkDate(params.toDate);
      const query = new URLSearchParams(
        toSaveableTimesheetRange(params.fromDate, params.toDate),
      );

      return await this.publish(
        templateId,
        {
          userId: params.memberUserId,
          email: emails[0],
          firstName: member?.firstName ?? params.memberHandle,
          handle: params.memberHandle,
        },
        {
          recipientFirstName: member?.firstName ?? params.memberHandle,
          recipientHandle: params.memberHandle,
          engagementId: params.engagementId,
          engagementTitle: params.engagementTitle,
          fromDate,
          toDate,
          workPeriod:
            fromDate === toDate ? fromDate : `${fromDate} - ${toDate}`,
          timesheetUrl: this.buildEngagementsAppUrl(
            `${encodeURIComponent(params.engagementId)}/timesheets/${encodeURIComponent(
              params.assignmentId,
            )}?${query.toString()}`,
          ),
        },
        logLabel,
        emails,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send ${logLabel} email for assignment ${params.assignmentId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return false;
    }
  }

  private resolveTemplateId(
    templateKey: string,
    logLabel: string,
  ): string | null {
    const templateId = this.configService.get<string>(templateKey)?.trim();

    if (!templateId) {
      this.logger.warn(
        `SendGrid template ID not configured (${templateKey}). ${logLabel} emails are disabled.`,
      );
      return null;
    }

    return templateId;
  }

  private async findManagers(
    engagementId: string,
  ): Promise<EngagementManagerSummary[]> {
    return (
      (await this.access.findActiveManagers([engagementId])).get(
        engagementId,
      ) ?? []
    );
  }

  private async findManagersForDisplay(
    payload: TimesheetEventPayload,
  ): Promise<EngagementManagerSummary[]> {
    try {
      return await this.findManagers(payload.engagementId);
    } catch (error) {
      this.logger.warn(
        `Failed to load managers for timesheet email (assignment ${payload.assignmentId}): ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return [];
    }
  }

  /**
   * One email per manager rather than one email to all of them, so managers - who may be on the
   * client side - do not see each other's addresses.
   */
  private async resolveManagerRecipients(
    managers: EngagementManagerSummary[],
  ): Promise<EmailRecipient[]> {
    if (!managers.length) {
      return [];
    }

    const resolved = await Promise.all(
      managers.map((manager) =>
        this.resolveMemberRecipients(manager.userId, manager.handle),
      ),
    );

    return resolved.flat();
  }

  /**
   * The Flexi Talent Managers, each with their own email. A failed role lookup leaves them out rather
   * than stopping the email to the engagement's managers.
   */
  private async resolveFlexiTalentManagerRecipients(): Promise<
    EmailRecipient[]
  > {
    const roleName =
      this.configService
        .get<string>("FLEXI_TALENT_MANAGER_ROLE_NAME")
        ?.trim() || DEFAULT_FLEXI_TALENT_MANAGER_ROLE;
    const roleMembers = await this.identityService.getRoleMembers(roleName);

    const resolved = await Promise.all(
      roleMembers.map(async (roleMember) => {
        const handle =
          roleMember.handle ??
          (await this.memberService
            .getMemberHandleByUserId(roleMember.userId)
            .catch(() => null)) ??
          "";

        return this.resolveMemberRecipients(roleMember.userId, handle);
      }),
    );

    return resolved.flat();
  }

  private async resolveMemberRecipients(
    userId: string,
    handle: string,
  ): Promise<EmailRecipient[]> {
    const normalizedUserId = String(userId ?? "").trim();
    if (!normalizedUserId) {
      return [];
    }

    try {
      const member =
        await this.memberService.getMemberByUserId(normalizedUserId);
      const email = member?.email?.trim();

      if (!email) {
        return [];
      }

      return [
        {
          userId: normalizedUserId,
          email,
          firstName: member?.firstName?.trim() || handle,
          handle,
        },
      ];
    } catch (error) {
      this.logger.error(
        `Failed to fetch member details for timesheet email (userId=${normalizedUserId}): ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return [];
    }
  }

  /**
   * Names for the assignee, the managers, and whoever acted, in one batched member lookup. A manager's
   * stored name wins, as it does on the timesheet page. A failed lookup is not worth losing the email
   * over: everyone falls back to their handle.
   */
  private async resolvePeople(
    payload: TimesheetEventPayload,
    managers: EngagementManagerSummary[],
  ): Promise<TimesheetPeople> {
    const managerNames = new Map(
      managers
        .filter((manager) => manager.name?.trim())
        .map((manager) => [manager.userId, manager.name!.trim()]),
    );
    const userIdsToResolve = [
      payload.memberId,
      payload.actorUserId,
      ...managers.map((manager) => manager.userId),
    ].filter(
      (userId) =>
        userId &&
        userId !== TIMESHEET_SYSTEM_ACTOR.userId &&
        !managerNames.has(userId),
    );

    let resolvedNames = new Map<string, string>();
    try {
      resolvedNames =
        await this.memberService.getMemberNamesByUserIds(userIdsToResolve);
    } catch (error) {
      this.logger.warn(
        `Failed to resolve names for timesheet email (assignment ${payload.assignmentId}): ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }

    const nameOf = (userId: string): string | undefined =>
      managerNames.get(userId) ?? resolvedNames.get(userId)?.trim();

    return {
      memberDisplayName: withHandle(
        nameOf(payload.memberId),
        payload.memberHandle,
      ),
      managerDisplayNames: managers
        .map((manager) => withHandle(nameOf(manager.userId), manager.handle))
        .join(", "),
      actorDisplayName: payload.actorHandle
        ? withHandle(nameOf(payload.actorUserId), payload.actorHandle)
        : "",
    };
  }

  private buildTimesheetData(
    topic: string,
    payload: TimesheetEventPayload,
    people: TimesheetPeople,
  ): Record<string, unknown> {
    const workDates = [...payload.workDates].sort().map(formatWorkDate);
    const fromDate = workDates[0] ?? "";
    const toDate = workDates[workDates.length - 1] ?? "";

    return {
      engagementId: payload.engagementId,
      engagementTitle: payload.engagementTitle,
      assignmentId: payload.assignmentId,
      memberHandle: payload.memberHandle,
      actorHandle: payload.actorHandle ?? "",
      ...people,
      entryCount: workDates.length,
      totalHours: payload.totalHours,
      workDates,
      fromDate,
      toDate,
      workPeriod: fromDate === toDate ? fromDate : `${fromDate} - ${toDate}`,
      comment: payload.comment ?? "",
      ...(topic === TimesheetEventTopics.Reopened ||
      topic === TimesheetEventTopics.AdminOverride
        ? {
            changeType:
              topic === TimesheetEventTopics.Reopened ? "reopened" : "modified",
          }
        : {}),
      timesheetUrl: this.buildEngagementsAppUrl(
        `${encodeURIComponent(payload.engagementId)}/timesheets/${encodeURIComponent(
          payload.assignmentId,
        )}`,
      ),
    };
  }

  private async publish(
    templateId: string,
    recipient: EmailRecipient,
    data: Record<string, unknown>,
    logLabel: string,
    /** Every address of this one recipient; defaults to their profile email. */
    emails: string[] = [recipient.email],
  ): Promise<boolean> {
    try {
      await this.eventBusService.postEvent("external.action.email", {
        data,
        recipients: emails,
        sendgrid_template_id: templateId,
        version: "v3",
      });
      this.logger.log(
        `Published 'external.action.email' (${logLabel}) for user ${recipient.userId}.`,
      );
      return true;
    } catch (error) {
      this.logger.error(
        `Failed to publish ${logLabel} email for user ${recipient.userId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return false;
    }
  }

  /**
   * Same host derivation as the assignment-offer email: the engagements app lives at
   * `engagements.<env domain>`, derived from the API base URL.
   */
  private buildEngagementsAppUrl(path: string): string {
    const baseUrl =
      this.configService.get<string>("TOPCODER_API_URL_BASE") ??
      this.configService.get<string>("PLATFORM_UI_BASE_URL") ??
      "https://api.topcoder-dev.com";
    const normalizedBaseUrl = baseUrl.trim();
    let hostname = "";

    if (normalizedBaseUrl) {
      try {
        hostname = new URL(normalizedBaseUrl).hostname;
      } catch {
        hostname = normalizedBaseUrl.replace(/^https?:\/\//i, "").split("/")[0];
      }
    }

    const baseHost = hostname
      .replace(/^api\./, "")
      .replace(/^platform\./, "")
      .replace(/^engagements\./, "");
    return `https://engagements.${baseHost || "topcoder-dev.com"}/${path}`;
  }
}

/** `Name (handle)`, or the bare handle when there is no name - the timesheet header's format. */
function withHandle(name: string | null | undefined, handle: string): string {
  return name ? `${name} (${handle})` : handle;
}

/** `YYYY-MM-DD` to the `DD-MM-YYYY` the timesheet pages display. */
function formatWorkDate(value: string): string {
  const [year, month, day] = value.split("-");
  return year && month && day ? `${day}-${month}-${year}` : value;
}

/**
 * The range a reminder link opens the member's timesheet on. The member's timesheet page cannot
 * save more than {@link TIMESHEET_MAX_RANGE_DAYS} days, so a longer work period opens on its first
 * days; the email still names the whole period.
 */
function toSaveableTimesheetRange(
  fromDate: string,
  toDate: string,
): { fromDate: string; toDate: string } {
  const from = parseWorkDateFilter(fromDate, "fromDate");
  const to = parseWorkDateFilter(toDate, "toDate");

  if (countWorkDays(from, to) <= TIMESHEET_MAX_RANGE_DAYS) {
    return { fromDate, toDate };
  }

  return {
    fromDate,
    toDate: toWorkDateString(addWorkDays(from, TIMESHEET_MAX_RANGE_DAYS - 1)),
  };
}
