import { HttpService } from "@nestjs/axios";
import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { firstValueFrom } from "rxjs";

const SITEVERIFY_URL = "https://www.google.com/recaptcha/api/siteverify";
const DEFAULT_MIN_SCORE = 0.5;
const VERIFY_TIMEOUT_MS = 5000;
const FAILED_MESSAGE =
  "reCAPTCHA verification failed. Please reload the page and try again.";

type SiteverifyResponse = {
  success?: boolean;
  score?: number | string;
  action?: string;
  hostname?: string;
  "error-codes"?: string[];
};

/**
 * Verifies Google reCAPTCHA v3 tokens sent by public forms.
 *
 * Works with v3 keys (action and score are checked) and v2 invisible keys (siteverify returns
 * no action or score, so only `success` and the hostname allowlist apply). The shared
 * topcoder.com key is currently a v2 key, so set `RECAPTCHA_ALLOWED_HOSTNAMES` in deployed
 * environments.
 *
 * Verification is on when `RECAPTCHA_SECRET` is set. Without it every token is accepted and a
 * warning is logged, so local and test environments work without Google. `RECAPTCHA_MIN_SCORE`
 * (default 0.5) sets the lowest score accepted, and the optional comma-separated
 * `RECAPTCHA_ALLOWED_HOSTNAMES` limits which site hostnames a token may come from.
 */
@Injectable()
export class RecaptchaService {
  private readonly logger = new Logger(RecaptchaService.name);
  private warnedDisabled = false;

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Checks a reCAPTCHA v3 token for one form submission.
   *
   * @param token token from `grecaptcha.execute` in the browser.
   * @param expectedAction action the form passed to `grecaptcha.execute`.
   * @throws BadRequestException when the token is missing, invalid, for another action or
   * hostname, or scored below the minimum.
   * @throws ServiceUnavailableException when Google cannot be reached.
   */
  async verify(
    token: string | undefined,
    expectedAction: string,
  ): Promise<void> {
    const secret = this.configService.get<string>("RECAPTCHA_SECRET")?.trim();
    if (!secret) {
      if (!this.warnedDisabled) {
        this.warnedDisabled = true;
        this.logger.warn(
          "RECAPTCHA_SECRET is not configured. reCAPTCHA verification is disabled.",
        );
      }
      return;
    }

    if (!token?.trim()) {
      throw new BadRequestException(FAILED_MESSAGE);
    }

    let result: SiteverifyResponse;
    try {
      const response = await firstValueFrom(
        this.httpService.post<SiteverifyResponse>(
          SITEVERIFY_URL,
          new URLSearchParams({ secret, response: token.trim() }).toString(),
          {
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            timeout: VERIFY_TIMEOUT_MS,
          },
        ),
      );
      result = response.data ?? {};
    } catch (error) {
      this.logger.error(
        `reCAPTCHA siteverify request failed: ${(error as Error)?.message}`,
      );
      throw new ServiceUnavailableException(
        "Unable to verify reCAPTCHA right now. Please try again shortly.",
      );
    }

    const reason = this.getRejectionReason(result, expectedAction);
    if (reason) {
      this.logger.warn(
        `Rejected reCAPTCHA token for ${expectedAction}: ${reason}`,
      );
      throw new BadRequestException(FAILED_MESSAGE);
    }
  }

  private getRejectionReason(
    result: SiteverifyResponse,
    expectedAction: string,
  ): string | undefined {
    if (!result.success) {
      const codes = (result["error-codes"] ?? []).join(",");
      return `invalid token (${codes || "no error code"})`;
    }
    // v3 keys return action and score. v2 (invisible) keys return neither, so for them the
    // success flag and the hostname allowlist are the checks.
    if (result.action !== undefined && result.action !== expectedAction) {
      return `action "${result.action}" does not match "${expectedAction}"`;
    }
    const minScore = this.getMinScore();
    if (result.score !== undefined && !(Number(result.score) >= minScore)) {
      return `score ${result.score} is below ${minScore}`;
    }
    const allowedHostnames = this.getAllowedHostnames();
    const hostname = (result.hostname ?? "").toLowerCase();
    if (allowedHostnames.length > 0 && !allowedHostnames.includes(hostname)) {
      return `hostname "${result.hostname}" is not allowed`;
    }
    return undefined;
  }

  private getMinScore(): number {
    const raw = this.configService.get<string>("RECAPTCHA_MIN_SCORE")?.trim();
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value >= 0 && value <= 1
      ? value
      : DEFAULT_MIN_SCORE;
  }

  private getAllowedHostnames(): string[] {
    return (this.configService.get<string>("RECAPTCHA_ALLOWED_HOSTNAMES") ?? "")
      .split(",")
      .map((hostname) => hostname.trim().toLowerCase())
      .filter(Boolean);
  }
}
