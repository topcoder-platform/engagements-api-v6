import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { of, throwError } from "rxjs";
import { RecaptchaService } from "./recaptcha.service";

describe("RecaptchaService", () => {
  const action = "engagement_lead_intake";
  let httpService: { post: jest.Mock };
  let config: Record<string, string | undefined>;
  let service: RecaptchaService;

  const respond = (data: Record<string, unknown>) =>
    httpService.post.mockReturnValue(of({ data }));

  beforeEach(() => {
    httpService = { post: jest.fn() };
    config = { RECAPTCHA_SECRET: "test-secret" };
    service = new RecaptchaService(
      httpService as any,
      { get: jest.fn((key: string) => config[key]) } as any,
    );
  });

  it("accepts every request without calling Google when no secret is configured", async () => {
    config.RECAPTCHA_SECRET = "  ";

    await expect(service.verify(undefined, action)).resolves.toBeUndefined();
    expect(httpService.post).not.toHaveBeenCalled();
  });

  it("rejects a missing token when verification is on", async () => {
    await expect(service.verify(undefined, action)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.verify(" ", action)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(httpService.post).not.toHaveBeenCalled();
  });

  it("accepts a valid token for the expected action and posts the secret and token", async () => {
    respond({
      success: true,
      action,
      score: 0.9,
      hostname: "engagements.topcoder.com",
    });

    await expect(service.verify("tok", action)).resolves.toBeUndefined();

    const [url, body, options] = httpService.post.mock.calls[0];
    expect(url).toBe("https://www.google.com/recaptcha/api/siteverify");
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({
      secret: "test-secret",
      response: "tok",
    });
    expect(options.timeout).toBeGreaterThan(0);
  });

  it.each([
    [
      "an invalid token",
      { success: false, "error-codes": ["invalid-input-response"] },
    ],
    ["another action", { success: true, action: "website_form", score: 0.9 }],
    ["a low score", { success: true, action, score: 0.3 }],
    ["a non-numeric score", { success: true, action, score: "high" }],
  ])("rejects %s", async (_label, data) => {
    respond(data);

    await expect(service.verify("tok", action)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("accepts a v2 invisible key response, which has no action or score", async () => {
    config.RECAPTCHA_ALLOWED_HOSTNAMES = "engagements.topcoder.com";
    respond({ success: true, hostname: "engagements.topcoder.com" });
    await expect(service.verify("tok", action)).resolves.toBeUndefined();

    respond({ success: true, hostname: "evil.example.com" });
    await expect(service.verify("tok", action)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("uses RECAPTCHA_MIN_SCORE when it is a valid score", async () => {
    config.RECAPTCHA_MIN_SCORE = "0.2";
    respond({ success: true, action, score: 0.3 });
    await expect(service.verify("tok", action)).resolves.toBeUndefined();

    config.RECAPTCHA_MIN_SCORE = "not-a-number";
    await expect(service.verify("tok", action)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("enforces RECAPTCHA_ALLOWED_HOSTNAMES when set", async () => {
    config.RECAPTCHA_ALLOWED_HOSTNAMES =
      "engagements.topcoder.com, Engagements.Topcoder-Dev.com";

    respond({
      success: true,
      action,
      score: 0.9,
      hostname: "engagements.topcoder-dev.com",
    });
    await expect(service.verify("tok", action)).resolves.toBeUndefined();

    respond({
      success: true,
      action,
      score: 0.9,
      hostname: "www.topcoder.com",
    });
    await expect(service.verify("tok", action)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("fails closed with 503 when Google cannot be reached", async () => {
    httpService.post.mockReturnValue(throwError(() => new Error("timeout")));

    await expect(service.verify("tok", action)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
