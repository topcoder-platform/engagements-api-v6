import { getPaymentWorkPeriod } from "./payment-work-period.util";

describe("getPaymentWorkPeriod", () => {
  it("reads the work period from the payment attributes", () => {
    expect(
      getPaymentWorkPeriod({
        attributes: {
          workPeriodStart: "2026-12-01",
          workPeriodEnd: "2026-12-15",
        },
        title: "Work Period Nov 1, 2026 - Nov 5, 2026",
      }),
    ).toEqual({ start: "2026-12-01", end: "2026-12-15" });
  });

  it.each([
    [
      "Acme - Frontend Engineer - Work Period Dec 1, 2026 - Dec 15, 2026",
      { start: "2026-12-01", end: "2026-12-15" },
    ],
    [
      "Work Period Dec 29, 2026 - Jan 4, 2027",
      { start: "2026-12-29", end: "2027-01-04" },
    ],
    [
      "Work Period Sep 1, 2026 - Sep 30, 2026",
      { start: "2026-09-01", end: "2026-09-30" },
    ],
  ])("reads it from a title like %p", (title, period) => {
    expect(getPaymentWorkPeriod({ title })).toEqual(period);
  });

  it("falls back to the description", () => {
    expect(
      getPaymentWorkPeriod({
        title: "Bonus",
        description: "Work Period Nov 2, 2026 - Nov 6, 2026",
      }),
    ).toEqual({ start: "2026-11-02", end: "2026-11-06" });
  });

  it.each([
    [{}],
    [{ title: "Acme - Frontend Engineer" }],
    // Not a real date.
    [{ title: "Work Period Feb 30, 2026 - Mar 3, 2026" }],
    // Ends before it starts.
    [{ title: "Work Period Dec 15, 2026 - Dec 1, 2026" }],
    [{ attributes: { workPeriodStart: "2026-12-01", workPeriodEnd: "bad" } }],
    [
      {
        attributes: {
          workPeriodStart: "2026-12-15",
          workPeriodEnd: "2026-12-01",
        },
      },
    ],
  ])("has none for %p", (payment) => {
    expect(getPaymentWorkPeriod(payment)).toBeNull();
  });
});
