/** The work period an engagement payment was made for, as YYYY-MM-DD dates. */
export interface PaymentWorkPeriod {
  start: string;
  end: string;
}

const WORK_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const MONTHS: Record<string, number> = {
  Jan: 1,
  Feb: 2,
  Mar: 3,
  Apr: 4,
  May: 5,
  Jun: 6,
  Jul: 7,
  Aug: 8,
  Sep: 9,
  Sept: 9,
  Oct: 10,
  Nov: 11,
  Dec: 12,
};

// The Work App titles a payment "<project> - <engagement> - Work Period Dec 1, 2026 - Dec 15, 2026".
const TITLE_PERIOD_PATTERN =
  /Work Period ([A-Z][a-z]{2,3}) (\d{1,2}), (\d{4}) - ([A-Z][a-z]{2,3}) (\d{1,2}), (\d{4})/;

/** A YYYY-MM-DD string for a real calendar date, or null. */
function toWorkDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date.toISOString().slice(0, 10);
}

function fromAttributes(attributes: unknown): PaymentWorkPeriod | null {
  if (!attributes || typeof attributes !== "object") {
    return null;
  }

  const { workPeriodStart, workPeriodEnd } = attributes as Record<
    string,
    unknown
  >;

  if (
    typeof workPeriodStart !== "string" ||
    typeof workPeriodEnd !== "string" ||
    !WORK_DATE_PATTERN.test(workPeriodStart) ||
    !WORK_DATE_PATTERN.test(workPeriodEnd)
  ) {
    return null;
  }

  const [startYear, startMonth, startDay] = workPeriodStart
    .split("-")
    .map(Number);
  const [endYear, endMonth, endDay] = workPeriodEnd.split("-").map(Number);
  const start = toWorkDate(startYear, startMonth, startDay);
  const end = toWorkDate(endYear, endMonth, endDay);

  return start && end ? { start, end } : null;
}

function fromText(text: unknown): PaymentWorkPeriod | null {
  if (typeof text !== "string") {
    return null;
  }

  const match = TITLE_PERIOD_PATTERN.exec(text);

  if (!match) {
    return null;
  }

  const [, startMonth, startDay, startYear, endMonth, endDay, endYear] = match;

  if (!MONTHS[startMonth] || !MONTHS[endMonth]) {
    return null;
  }

  const start = toWorkDate(
    Number(startYear),
    MONTHS[startMonth],
    Number(startDay),
  );
  const end = toWorkDate(Number(endYear), MONTHS[endMonth], Number(endDay));

  return start && end ? { start, end } : null;
}

/**
 * The work period a payment made from the Work App's Create Payment form covers. Newer payments
 * carry it in their attributes (`workPeriodStart` / `workPeriodEnd`); older ones only in their
 * title or description, as "Work Period Dec 1, 2026 - Dec 15, 2026". Null when neither has one, or
 * when the period ends before it starts.
 */
export function getPaymentWorkPeriod(payment: {
  attributes?: unknown;
  title?: unknown;
  description?: unknown;
}): PaymentWorkPeriod | null {
  const period =
    fromAttributes(payment.attributes) ??
    fromText(payment.title) ??
    fromText(payment.description);

  return period && period.start <= period.end ? period : null;
}
