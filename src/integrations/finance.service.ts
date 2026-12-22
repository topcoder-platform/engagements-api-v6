import { HttpService } from "@nestjs/axios";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { firstValueFrom } from "rxjs";
import * as core from "tc-core-library-js";
import { getPaymentWorkPeriod } from "./payment-work-period.util";

/** The parts of a finance winning this service reads. */
type FinancePayment = {
  id?: string | null;
  createdAt?: string | null;
  createdBy?: string | null;
  externalId?: string | null;
  hoursWorked?: number | string | null;
  status?: string | null;
  title?: string | null;
  description?: string | null;
  attributes?: {
    timesheetEntryIds?: unknown;
    workPeriodStart?: unknown;
    workPeriodEnd?: unknown;
  } | null;
  details?: Array<{
    status?: string | null;
    grossAmount?: number | string | null;
    totalAmount?: number | string | null;
    challengeFee?: number | string | null;
  }> | null;
};

/** A processed engagement payment, as the paid work period list needs it. */
export interface ProcessedAssignmentPayment {
  /** Finance winning id; the reference timesheet entries store when a payment consumes them. */
  id: string;
  assignmentId: string;
  createdAt: Date;
  /** User id of whoever created the payment. */
  createdBy: string | null;
  hoursWorked: number | null;
  /** What the member is paid, without the billing-account markup. */
  memberAmount: number | null;
  challengeFee: number | null;
  /** Timesheet entries the payment consumed, when it was made from approved timesheets. */
  timesheetEntryIds: string[];
  /**
   * First and last day of the work period the payment was made for, as YYYY-MM-DD, when it records
   * one: in its attributes, or the "Work Period ..." part of its title. Null otherwise.
   */
  workPeriodStart: string | null;
  workPeriodEnd: string | null;
}

function toAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
}

/**
 * Finance statuses of payments that did not go through: cancelled, credited, or failed or returned
 * and waiting for a retry. Every other status is a payment that was created and is paid out or on
 * its way to the member: paid, or still in flight (processing, owed, on hold). Used for the last
 * paid date and the paid work periods; hours left uses {@link HOURS_RELEASING_PAYMENT_STATUSES}.
 */
const UNPROCESSED_PAYMENT_STATUSES = new Set([
  "CANCELLED",
  "CREDITED",
  "FAILED",
  "RETURNED",
]);

/**
 * Finance statuses that give a payment's hours back to the assignment. A failed or returned payment
 * keeps its hours: finance retries it until it completes, so the hours stay paid.
 */
const HOURS_RELEASING_PAYMENT_STATUSES = new Set(["CANCELLED", "CREDITED"]);

function getPaymentStatus(payment: FinancePayment): string {
  // Finance reports status per installment; an engagement payment has exactly one.
  return String(payment.details?.[0]?.status ?? payment.status ?? "")
    .trim()
    .toUpperCase();
}

function isProcessedPayment(payment: FinancePayment): boolean {
  return !UNPROCESSED_PAYMENT_STATUSES.has(getPaymentStatus(payment));
}

/** Whether a payment's hours count as paid when working out an assignment's hours left. */
function countsTowardPaidHours(payment: FinancePayment): boolean {
  return !HOURS_RELEASING_PAYMENT_STATUSES.has(getPaymentStatus(payment));
}

/** External ids sent per finance search, which keeps each request body small. */
const LAST_PAID_LOOKUP_BATCH_SIZE = 100;

/** Winnings read per finance search page. */
const LAST_PAID_LOOKUP_PAGE_SIZE = 500;

/**
 * Reads engagement payments from the finance API.
 *
 * Calls go out with this service's own machine token: the people who need these numbers - engagement
 * managers - usually hold no role the finance API accepts, and their token must not be forwarded anyway.
 */
@Injectable()
export class FinanceService {
  private readonly logger = new Logger(FinanceService.name);
  private readonly m2m;

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {
    this.m2m = core.createM2MClient({
      AUTH0_URL: this.configService.get<string>(
        "AUTH0_URL",
        "https://topcoder-dev.auth0.com/oauth/token",
      ),
      AUTH0_AUDIENCE: this.configService.get<string>(
        "AUTH0_AUDIENCE",
        "https://api.topcoder-dev.com",
      ),
    });
  }

  /**
   * Hours on an assignment's processed payments: every payment except cancelled and credited ones.
   * Failed and returned payments keep their hours, because finance retries them until they complete.
   *
   * @param assignmentId engagement assignment id, which finance stores as the winning's external id.
   * @returns processed hours rounded to 2 decimals, or `null` when finance could not be read - the
   *   caller should show the figure as unavailable rather than guess.
   */
  async getProcessedPaymentHours(assignmentId: string): Promise<number | null> {
    try {
      const token = await this.getM2MToken();
      const response = await firstValueFrom(
        this.httpService.get<{ data?: FinancePayment[] } | FinancePayment[]>(
          `${this.getFinanceApiUrl()}/winnings/by-external-id/${encodeURIComponent(assignmentId)}`,
          { headers: { Authorization: `Bearer ${token}` } },
        ),
      );
      const payments = Array.isArray(response.data)
        ? response.data
        : (response.data?.data ?? []);

      return this.sumProcessedHours(payments);
    } catch (error) {
      this.logger.warn(
        `Failed to read finance payments for assignment ${assignmentId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return null;
    }
  }

  /**
   * {@link getProcessedPaymentHours} for many assignments at once, read through the batched winnings
   * search instead of one finance call per assignment. Like the per-assignment endpoint, it counts
   * winnings of every type, not only payments.
   *
   * @param assignmentIds engagement assignment ids, which finance stores as winning external ids.
   * @returns processed hours rounded to 2 decimals for every requested assignment (0 when it has no
   *   payments), or `null` when finance could not be read, so the caller can show the figures as
   *   unavailable rather than guess.
   */
  async getProcessedPaymentHoursByAssignmentIds(
    assignmentIds: string[],
  ): Promise<Map<string, number> | null> {
    const uniqueAssignmentIds = Array.from(
      new Set(assignmentIds.map((id) => id.trim()).filter(Boolean)),
    );
    const hoursByAssignmentId = new Map<string, number>();

    if (!uniqueAssignmentIds.length) {
      return hoursByAssignmentId;
    }

    try {
      const token = await this.getM2MToken();
      const paymentsByAssignmentId = new Map<string, FinancePayment[]>(
        uniqueAssignmentIds.map((id) => [id, []]),
      );
      const seenPaymentIds = new Set<string>();

      for (
        let batchStart = 0;
        batchStart < uniqueAssignmentIds.length;
        batchStart += LAST_PAID_LOOKUP_BATCH_SIZE
      ) {
        const payments = await this.searchPaymentsByExternalIds(
          uniqueAssignmentIds.slice(
            batchStart,
            batchStart + LAST_PAID_LOOKUP_BATCH_SIZE,
          ),
          token,
          null,
        );

        payments.forEach((payment) => {
          const assignmentPayments = paymentsByAssignmentId.get(
            String(payment.externalId ?? "").trim(),
          );
          if (!assignmentPayments) {
            return;
          }

          // Offset paging over rows that share a creation time can repeat a row; count it once.
          const paymentId = String(payment.id ?? "").trim();
          if (paymentId) {
            if (seenPaymentIds.has(paymentId)) {
              return;
            }
            seenPaymentIds.add(paymentId);
          }

          assignmentPayments.push(payment);
        });
      }

      paymentsByAssignmentId.forEach((payments, assignmentId) => {
        hoursByAssignmentId.set(assignmentId, this.sumProcessedHours(payments));
      });

      return hoursByAssignmentId;
    } catch (error) {
      this.logger.warn(
        `Failed to read finance payment hours for ${uniqueAssignmentIds.length} assignments: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return null;
    }
  }

  /**
   * When each assignment was last paid: the creation date of its latest processed payment, under
   * the same status rule as {@link getProcessedPaymentHours}.
   *
   * @param assignmentIds engagement assignment ids, which finance stores as winning external ids.
   * @returns last paid dates keyed by assignment id; assignments never paid are left out. `null` when
   *   finance could not be read, so the caller can show the dates as unavailable rather than as
   *   never paid.
   */
  async getLastPaidAtByAssignmentIds(
    assignmentIds: string[],
  ): Promise<Map<string, Date> | null> {
    const uniqueAssignmentIds = Array.from(
      new Set(assignmentIds.map((id) => id.trim()).filter(Boolean)),
    );
    const lastPaidAt = new Map<string, Date>();

    if (!uniqueAssignmentIds.length) {
      return lastPaidAt;
    }

    try {
      const token = await this.getM2MToken();

      for (
        let batchStart = 0;
        batchStart < uniqueAssignmentIds.length;
        batchStart += LAST_PAID_LOOKUP_BATCH_SIZE
      ) {
        const payments = await this.searchPaymentsByExternalIds(
          uniqueAssignmentIds.slice(
            batchStart,
            batchStart + LAST_PAID_LOOKUP_BATCH_SIZE,
          ),
          token,
        );

        payments.filter(isProcessedPayment).forEach((payment) => {
          const assignmentId = String(payment.externalId ?? "").trim();
          const createdAt = new Date(String(payment.createdAt ?? ""));

          if (!assignmentId || Number.isNaN(createdAt.getTime())) {
            return;
          }

          const current = lastPaidAt.get(assignmentId);
          if (!current || createdAt > current) {
            lastPaidAt.set(assignmentId, createdAt);
          }
        });
      }

      return lastPaidAt;
    } catch (error) {
      this.logger.warn(
        `Failed to read finance payments for ${uniqueAssignmentIds.length} assignments: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return null;
    }
  }

  /**
   * Every processed payment on the given assignments, under the same status rule as
   * {@link getProcessedPaymentHours}.
   *
   * @returns the payments, or `null` when finance could not be read, so the caller can say the list
   *   is incomplete instead of silently leaving payments out.
   */
  async getProcessedPaymentsByAssignmentIds(
    assignmentIds: string[],
  ): Promise<ProcessedAssignmentPayment[] | null> {
    const uniqueAssignmentIds = Array.from(
      new Set(assignmentIds.map((id) => id.trim()).filter(Boolean)),
    );

    if (!uniqueAssignmentIds.length) {
      return [];
    }

    try {
      const token = await this.getM2MToken();
      const payments: ProcessedAssignmentPayment[] = [];

      for (
        let batchStart = 0;
        batchStart < uniqueAssignmentIds.length;
        batchStart += LAST_PAID_LOOKUP_BATCH_SIZE
      ) {
        const batch = await this.searchPaymentsByExternalIds(
          uniqueAssignmentIds.slice(
            batchStart,
            batchStart + LAST_PAID_LOOKUP_BATCH_SIZE,
          ),
          token,
        );

        batch.filter(isProcessedPayment).forEach((payment) => {
          const id = String(payment.id ?? "").trim();
          const assignmentId = String(payment.externalId ?? "").trim();
          const createdAt = new Date(String(payment.createdAt ?? ""));
          if (!id || !assignmentId || Number.isNaN(createdAt.getTime())) {
            return;
          }

          // An engagement payment has exactly one installment.
          const detail = payment.details?.[0];
          const grossAmount = toAmount(detail?.grossAmount);
          const totalAmount = toAmount(detail?.totalAmount);
          const persistedFee = toAmount(detail?.challengeFee);
          const challengeFee =
            persistedFee !== null && persistedFee >= 0
              ? persistedFee
              : grossAmount !== null &&
                  totalAmount !== null &&
                  totalAmount > grossAmount
                ? Math.round((totalAmount - grossAmount) * 100) / 100
                : null;
          const entryIds = payment.attributes?.timesheetEntryIds;
          const workPeriod = getPaymentWorkPeriod(payment);

          payments.push({
            id,
            assignmentId,
            createdAt,
            createdBy: String(payment.createdBy ?? "").trim() || null,
            hoursWorked: toAmount(payment.hoursWorked),
            memberAmount: grossAmount ?? totalAmount,
            challengeFee,
            timesheetEntryIds: Array.isArray(entryIds)
              ? entryIds.map(String).filter(Boolean)
              : [],
            workPeriodStart: workPeriod?.start ?? null,
            workPeriodEnd: workPeriod?.end ?? null,
          });
        });
      }

      return payments;
    } catch (error) {
      this.logger.warn(
        `Failed to read finance payments for ${uniqueAssignmentIds.length} assignments: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return null;
    }
  }

  /**
   * The finance status of every payment on the given assignments, e.g. `PAID`, `OWED`, `CANCELLED` or
   * `FAILED`, whatever it is.
   *
   * @param assignmentIds engagement assignment ids, which finance stores as winning external ids.
   * @returns statuses keyed by finance payment (winning) id, or `null` when finance could not be read.
   */
  async getPaymentStatusesByAssignmentIds(
    assignmentIds: string[],
  ): Promise<Map<string, string> | null> {
    const uniqueAssignmentIds = Array.from(
      new Set(assignmentIds.map((id) => id.trim()).filter(Boolean)),
    );
    const statuses = new Map<string, string>();

    if (!uniqueAssignmentIds.length) {
      return statuses;
    }

    try {
      const token = await this.getM2MToken();

      for (
        let batchStart = 0;
        batchStart < uniqueAssignmentIds.length;
        batchStart += LAST_PAID_LOOKUP_BATCH_SIZE
      ) {
        const payments = await this.searchPaymentsByExternalIds(
          uniqueAssignmentIds.slice(
            batchStart,
            batchStart + LAST_PAID_LOOKUP_BATCH_SIZE,
          ),
          token,
        );

        payments.forEach((payment) => {
          const id = String(payment.id ?? "").trim();
          const status = getPaymentStatus(payment);
          if (id && status) {
            statuses.set(id, status);
          }
        });
      }

      return statuses;
    } catch (error) {
      this.logger.warn(
        `Failed to read finance payment statuses for ${uniqueAssignmentIds.length} assignments: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      return null;
    }
  }

  /**
   * Every winning on the given external ids, paging through `POST /winnings/list`.
   *
   * @param type winning type to filter on; `null` reads every type, as `GET /winnings/by-external-id`
   *   does.
   */
  private async searchPaymentsByExternalIds(
    externalIds: string[],
    token: string,
    type: "PAYMENT" | null = "PAYMENT",
  ): Promise<FinancePayment[]> {
    const payments: FinancePayment[] = [];

    for (let offset = 0; ; offset += LAST_PAID_LOOKUP_PAGE_SIZE) {
      const response = await firstValueFrom(
        this.httpService.post<{ data?: FinancePayment[] }>(
          `${this.getFinanceApiUrl()}/winnings/list`,
          {
            externalIds,
            ...(type ? { type } : {}),
            limit: LAST_PAID_LOOKUP_PAGE_SIZE,
            offset,
          },
          { headers: { Authorization: `Bearer ${token}` } },
        ),
      );
      const page = response.data?.data ?? [];

      payments.push(...page);

      if (page.length < LAST_PAID_LOOKUP_PAGE_SIZE) {
        return payments;
      }
    }
  }

  private sumProcessedHours(payments: FinancePayment[]): number {
    // Summed in hundredths so 0.1 + 0.2 style float drift cannot leak into an hours figure.
    const totalHundredths = payments
      .filter(countsTowardPaidHours)
      .reduce((total, payment) => {
        const hours = Number(payment.hoursWorked);

        return Number.isFinite(hours) && hours > 0
          ? total + Math.round(hours * 100)
          : total;
      }, 0);

    return totalHundredths / 100;
  }

  private getFinanceApiUrl(): string {
    const explicitUrl = this.configService.get<string>("FINANCE_API_URL");
    if (explicitUrl) {
      return explicitUrl.replace(/\/$/, "");
    }

    const apiBaseUrl = this.configService.get<string>(
      "TOPCODER_API_URL_BASE",
      "https://api.topcoder-dev.com",
    );
    return `${apiBaseUrl.replace(/\/$/, "")}/v6/finance`;
  }

  private async getM2MToken(): Promise<string> {
    const clientId = this.configService.get<string>("M2M_CLIENT_ID");
    const clientSecret = this.configService.get<string>("M2M_CLIENT_SECRET");

    if (!clientId || !clientSecret) {
      throw new Error("M2M credentials are not configured.");
    }

    return (await this.m2m.getMachineToken(clientId, clientSecret)) as string;
  }
}
