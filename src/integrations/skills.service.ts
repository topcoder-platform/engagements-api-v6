import { HttpService } from "@nestjs/axios";
import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { firstValueFrom } from "rxjs";
import { isAxiosError } from "axios";
import * as core from "tc-core-library-js";

type SkillResponse = {
  id?: string | number | null;
  skillId?: string | number | null;
  name?: string | null;
};

export type SkillFilterResolution = {
  skillIds: string[];
  skillNamesById: Map<string, string>;
  unresolvedNames: string[];
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long a resolved skill name is reused, unless `SKILL_NAME_CACHE_TTL_MS` says otherwise. */
export const DEFAULT_SKILL_NAME_CACHE_TTL_MS = 60 * 60 * 1000;

/** Most skill names kept at once, unless `SKILL_NAME_CACHE_MAX_ENTRIES` says otherwise. */
export const DEFAULT_SKILL_NAME_CACHE_MAX_ENTRIES = 5000;

type CachedSkillName = {
  expiresAt: number;
  name: string;
};

/**
 * Reads a non-negative integer setting, falling back to the default when it is missing or
 * unreadable so a typo cannot switch the cache off or make it unbounded.
 */
function readNonNegativeInteger(
  value: string | number | undefined,
  fallback: number,
): number {
  if (value === undefined || value === null || String(value).trim() === "") {
    return fallback;
  }

  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

@Injectable()
export class SkillsService {
  private readonly logger = new Logger(SkillsService.name);
  private readonly m2m;
  /** Resolved names by skill id, oldest first so the first key is the one to evict. */
  private readonly skillNameCache = new Map<string, CachedSkillName>();
  /** Lookups still on the wire, so concurrent requests for the same id share one call. */
  private readonly inFlightSkillNames = new Map<
    string,
    Promise<string | undefined>
  >();
  private readonly skillNameCacheTtlMs: number;
  private readonly skillNameCacheMaxEntries: number;

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {
    this.skillNameCacheTtlMs = readNonNegativeInteger(
      this.configService.get<string>("SKILL_NAME_CACHE_TTL_MS"),
      DEFAULT_SKILL_NAME_CACHE_TTL_MS,
    );
    this.skillNameCacheMaxEntries = readNonNegativeInteger(
      this.configService.get<string>("SKILL_NAME_CACHE_MAX_ENTRIES"),
      DEFAULT_SKILL_NAME_CACHE_MAX_ENTRIES,
    );

    const authUrl = this.configService.get<string>(
      "AUTH0_URL",
      "https://topcoder-dev.auth0.com/oauth/token",
    );
    const audience = this.configService.get<string>(
      "AUTH0_AUDIENCE",
      "https://api.topcoder-dev.com",
    );

    this.m2m = core.createM2MClient({
      AUTH0_URL: authUrl,
      AUTH0_AUDIENCE: audience,
    });
  }

  async validateSkillsExist(skillIds: string[]): Promise<{
    valid: string[];
    invalid: string[];
  }> {
    if (!skillIds?.length) {
      return { valid: [], invalid: [] };
    }

    const apiBaseUrl = this.configService.get<string>(
      "TOPCODER_API_URL_BASE",
      "https://api.topcoder-dev.com",
    );
    const token = await this.getM2MToken();
    const normalizedBaseUrl = apiBaseUrl.replace(/\/$/, "");
    const skillsBaseUrl = `${normalizedBaseUrl}/v5/standardized-skills`;

    const results = await Promise.all(
      skillIds.map(async (skillId) => {
        const url = `${skillsBaseUrl}/skills/${skillId}`;

        try {
          const response = await firstValueFrom(
            this.httpService.get(url, {
              headers: { Authorization: `Bearer ${token}` },
            }),
          );
          return response.status === 200;
        } catch (error) {
          if (isAxiosError(error)) {
            if (error.response?.status === 404) {
              return false;
            }

            this.logger.error("Skills validation failed.", {
              status: error.response?.status,
              data: error.response?.data,
              skillId,
            });
            throw error;
          }

          this.logger.error("Skills validation failed.", error);
          throw error;
        }
      }),
    );

    const valid: string[] = [];
    const invalid: string[] = [];
    results.forEach((exists, index) => {
      if (exists) {
        valid.push(skillIds[index]);
      } else {
        invalid.push(skillIds[index]);
      }
    });

    return { valid, invalid };
  }

  /**
   * Creates a standardized skill so a skill typed on a lead intake form can be
   * stored on an engagement, which only keeps standardized skill ids.
   *
   * New skills go under the category set in
   * `STANDARDIZED_SKILLS_NEW_SKILL_CATEGORY_ID`, with no description. The
   * request uses this service's M2M credentials.
   *
   * @param name Skill name to create; surrounding whitespace is trimmed.
   * @returns The created skill id, or `undefined` when standardized-skills
   * reports that a skill with this name already exists (HTTP 409), so the
   * caller can look the existing skill up instead.
   * @throws InternalServerErrorException when the category is not configured,
   * and the underlying error for any other standardized-skills failure.
   */
  async createSkill(name: string): Promise<string | undefined> {
    const categoryId = this.configService
      .get<string>("STANDARDIZED_SKILLS_NEW_SKILL_CATEGORY_ID")
      ?.trim();

    if (!categoryId) {
      this.logger.error(
        "STANDARDIZED_SKILLS_NEW_SKILL_CATEGORY_ID is not configured; new skills cannot be created.",
      );
      throw new InternalServerErrorException(
        "Creating new skills is not configured.",
      );
    }

    const apiBaseUrl = this.configService.get<string>(
      "TOPCODER_API_URL_BASE",
      "https://api.topcoder-dev.com",
    );
    const token = await this.getM2MToken();
    const skillsBaseUrl = `${apiBaseUrl.replace(/\/$/, "")}/v5/standardized-skills`;
    const skillName = name.trim();

    try {
      const response = await firstValueFrom(
        this.httpService.post(
          `${skillsBaseUrl}/skills`,
          { name: skillName, description: null, categoryId },
          { headers: { Authorization: `Bearer ${token}` } },
        ),
      );
      const skillId = this.normalizeSkillId(
        (response.data as SkillResponse)?.id ??
          (response.data as SkillResponse)?.skillId,
      );

      if (!skillId) {
        throw new Error("Standardized-skills returned no id for a new skill.");
      }

      this.logger.log("Created standardized skill.", { skillId, skillName });
      return skillId;
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 409) {
        return undefined;
      }

      this.logger.error("Skill creation failed.", {
        skillName,
        status: isAxiosError(error) ? error.response?.status : undefined,
        data: isAxiosError(error) ? error.response?.data : undefined,
        error: error instanceof Error ? error.message : error,
      });
      throw error;
    }
  }

  /**
   * Resolves engagement skill-filter values to standardized skill ids.
   *
   * UUID inputs pass through without a remote lookup. Remaining values are
   * sent together as repeated exact `name` parameters to standardized-skills.
   * Names not returned by that case-sensitive seam use bounded fuzzy-match
   * requests, whose results are accepted only when their normalized name is an
   * exact case-insensitive match. A failed lookup or an unknown name is
   * reported as unresolved instead of broadening the engagement query; callers
   * can return an empty page when no ids resolve. Requests use this service's
   * M2M credentials and never forward the public caller's credentials.
   *
   * @param filterValues UUIDs or human-readable standardized skill names from
   * an engagement list query.
   * @returns Resolved ids in input order, canonical names keyed by resolved id,
   * and normalized names that could not be resolved.
   * @throws Does not throw for authentication or standardized-skills failures;
   * those failures leave all name inputs unresolved while UUIDs pass through.
   */
  async resolveSkillFilterValues(
    filterValues: string[],
  ): Promise<SkillFilterResolution> {
    const normalizedValues = Array.from(
      new Set(
        (filterValues ?? [])
          .map((value) => (typeof value === "string" ? value.trim() : ""))
          .filter((value) => value.length > 0),
      ),
    );
    const nameByNormalizedName = new Map<string, string>();

    normalizedValues.forEach((value) => {
      if (!UUID_PATTERN.test(value)) {
        const normalizedName = value.toLowerCase();
        if (!nameByNormalizedName.has(normalizedName)) {
          nameByNormalizedName.set(normalizedName, value);
        }
      }
    });

    const requestedNames = Array.from(nameByNormalizedName.values());
    const resolvedSkillByName = new Map<
      string,
      { id: string; name: string }
    >();

    if (requestedNames.length) {
      try {
        const apiBaseUrl = this.configService.get<string>(
          "TOPCODER_API_URL_BASE",
          "https://api.topcoder-dev.com",
        );
        const token = await this.getM2MToken();
        const normalizedBaseUrl = apiBaseUrl.replace(/\/$/, "");
        const skillsBaseUrl = `${normalizedBaseUrl}/v5/standardized-skills`;
        const query = new URLSearchParams({ disablePagination: "true" });
        requestedNames.forEach((name) => query.append("name", name));

        const response = await firstValueFrom(
          this.httpService.get(`${skillsBaseUrl}/skills?${query.toString()}`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
        );

        this.mergeExactSkillMatches(
          this.extractSkillList(response.data),
          nameByNormalizedName,
          resolvedSkillByName,
        );

        const unresolvedRequestedNames = requestedNames.filter(
          (name) => !resolvedSkillByName.has(name.toLowerCase()),
        );
        const fuzzyMatchResults = await Promise.allSettled(
          unresolvedRequestedNames.map(async (name) => {
            const fuzzyQuery = new URLSearchParams({
              term: name,
              size: "20",
            });
            const fuzzyResponse = await firstValueFrom(
              this.httpService.get(
                `${skillsBaseUrl}/skills/fuzzymatch?${fuzzyQuery.toString()}`,
                { headers: { Authorization: `Bearer ${token}` } },
              ),
            );
            return this.extractSkillList(fuzzyResponse.data);
          }),
        );

        fuzzyMatchResults.forEach((result) => {
          if (result.status === "fulfilled") {
            this.mergeExactSkillMatches(
              result.value,
              nameByNormalizedName,
              resolvedSkillByName,
            );
          }
        });

        const failedFuzzyLookups = fuzzyMatchResults.filter(
          (result) => result.status === "rejected",
        ).length;
        if (failedFuzzyLookups) {
          this.logger.warn("Some skill-filter fuzzy lookups failed.", {
            failedLookups: failedFuzzyLookups,
            attemptedLookups: fuzzyMatchResults.length,
          });
        }
      } catch (error) {
        if (isAxiosError(error)) {
          this.logger.warn("Skill-filter name resolution failed.", {
            status: error.response?.status,
            data: error.response?.data,
          });
        } else {
          this.logger.warn("Skill-filter name resolution failed.", {
            error: error instanceof Error ? error.message : error,
          });
        }
      }
    }

    const skillIds: string[] = [];
    const seenSkillIds = new Set<string>();
    const skillNamesById = new Map<string, string>();
    const unresolvedNames: string[] = [];
    const seenUnresolvedNames = new Set<string>();

    normalizedValues.forEach((value) => {
      if (UUID_PATTERN.test(value)) {
        const normalizedId = value.toLowerCase();
        if (!seenSkillIds.has(normalizedId)) {
          seenSkillIds.add(normalizedId);
          skillIds.push(normalizedId);
        }
        return;
      }

      const normalizedName = value.toLowerCase();
      const resolvedSkill = resolvedSkillByName.get(normalizedName);
      if (resolvedSkill) {
        const normalizedId = resolvedSkill.id.toLowerCase();
        if (!seenSkillIds.has(normalizedId)) {
          seenSkillIds.add(normalizedId);
          skillIds.push(normalizedId);
        }
        skillNamesById.set(normalizedId, resolvedSkill.name);
        return;
      }

      if (!seenUnresolvedNames.has(normalizedName)) {
        seenUnresolvedNames.add(normalizedName);
        unresolvedNames.push(value);
      }
    });

    return { skillIds, skillNamesById, unresolvedNames };
  }

  /**
   * Adds only exact normalized-name matches from a standardized-skills payload.
   *
   * This guard ensures fuzzy-match results cannot turn a partial or approximate
   * suggestion into a broader engagement filter.
   *
   * @param skills Standardized-skills response rows to inspect.
   * @param requestedNameByNormalizedName Requested names keyed in lowercase.
   * @param resolvedSkillByName Mutable result map keyed in lowercase.
   * @returns Nothing; matching result rows are added to the supplied map.
   * @throws Does not throw; malformed response rows are skipped.
   */
  private mergeExactSkillMatches(
    skills: SkillResponse[],
    requestedNameByNormalizedName: Map<string, string>,
    resolvedSkillByName: Map<string, { id: string; name: string }>,
  ): void {
    skills.forEach((skill) => {
      const skillId = this.normalizeSkillId(skill.id ?? skill.skillId);
      const skillName = this.normalizeSkillName(skill.name);
      const normalizedName = skillName?.toLowerCase();

      if (
        skillId &&
        skillName &&
        normalizedName &&
        requestedNameByNormalizedName.has(normalizedName)
      ) {
        resolvedSkillByName.set(normalizedName, {
          id: skillId,
          name: skillName,
        });
      }
    });
  }

  /**
   * Resolves standardized skill ids to display names for Flexi read models.
   *
   * The helper deduplicates ids, uses the standardized-skills list/by-id seam,
   * and treats hydration as non-fatal. Missing or failed lookups fall back to
   * the raw skill id so detail and history payloads can still be rendered.
   *
   * Resolved names are cached in memory for `SKILL_NAME_CACHE_TTL_MS`
   * (default one hour), up to `SKILL_NAME_CACHE_MAX_ENTRIES` ids (default
   * 5000, oldest evicted first). Ids already being looked up by a concurrent
   * call share that call instead of starting another. Raw-id fallbacks - a
   * failed or empty lookup - are never cached, so the next call tries again.
   *
   * @param skillIds Raw skill ids from engagement.requiredSkills.
   * @returns Map keyed by skill id with hydrated names or raw-id fallbacks.
   * @throws Error when the M2M credentials are missing or the token cannot be
   * read, as before caching; such failures are not cached.
   */
  async getSkillNamesByIds(skillIds: string[]): Promise<Map<string, string>> {
    const normalizedSkillIds = Array.from(
      new Set(
        (skillIds ?? [])
          .map((skillId) => (typeof skillId === "string" ? skillId.trim() : ""))
          .filter((skillId) => skillId.length > 0),
      ),
    );

    const skillNamesById = new Map<string, string>();
    normalizedSkillIds.forEach((skillId) =>
      skillNamesById.set(skillId, skillId),
    );

    if (!normalizedSkillIds.length) {
      return skillNamesById;
    }

    const now = Date.now();
    const sharedLookups: Array<Promise<void>> = [];
    const idsToFetch: string[] = [];

    normalizedSkillIds.forEach((skillId) => {
      const cachedName = this.getCachedSkillName(skillId, now);
      if (cachedName !== undefined) {
        skillNamesById.set(skillId, cachedName);
        return;
      }

      const inFlight = this.inFlightSkillNames.get(skillId);
      if (inFlight) {
        sharedLookups.push(
          inFlight.then((name) => {
            if (name) {
              skillNamesById.set(skillId, name);
            }
          }),
        );
        return;
      }

      idsToFetch.push(skillId);
    });

    if (idsToFetch.length) {
      const lookup = this.fetchSkillNamesByIds(idsToFetch).then((names) => {
        this.setCachedSkillNames(names);
        return names;
      });
      const lookupsById = new Map<string, Promise<string | undefined>>();

      idsToFetch.forEach((skillId) => {
        const idLookup = lookup.then((names) => names.get(skillId));
        // A shared lookup nobody else joins must not surface as an unhandled rejection.
        idLookup.catch(() => undefined);
        lookupsById.set(skillId, idLookup);
        this.inFlightSkillNames.set(skillId, idLookup);
      });

      const clearInFlight = () => {
        lookupsById.forEach((idLookup, skillId) => {
          if (this.inFlightSkillNames.get(skillId) === idLookup) {
            this.inFlightSkillNames.delete(skillId);
          }
        });
      };

      sharedLookups.push(
        lookup.then(
          (names) => {
            clearInFlight();
            // Every returned name is kept, including ids the service spelled differently.
            names.forEach((name, skillId) => skillNamesById.set(skillId, name));
          },
          (error: unknown) => {
            clearInFlight();
            throw error;
          },
        ),
      );
    }

    await Promise.all(sharedLookups);

    return skillNamesById;
  }

  /**
   * Looks up names for ids not in the cache: one bulk list request, then one
   * request per id when the bulk request fails.
   *
   * @returns Only the names standardized-skills returned, keyed by the id it
   * returned; ids it did not resolve are absent.
   * @throws Error when the M2M token cannot be read.
   */
  private async fetchSkillNamesByIds(
    normalizedSkillIds: string[],
  ): Promise<Map<string, string>> {
    const skillNamesById = new Map<string, string>();
    const apiBaseUrl = this.configService.get<string>(
      "TOPCODER_API_URL_BASE",
      "https://api.topcoder-dev.com",
    );
    const token = await this.getM2MToken();
    const normalizedBaseUrl = apiBaseUrl.replace(/\/$/, "");
    const skillsBaseUrl = `${normalizedBaseUrl}/v5/standardized-skills`;

    try {
      const query = new URLSearchParams({
        disablePagination: "true",
        page: "1",
        perPage: String(normalizedSkillIds.length),
      });
      normalizedSkillIds.forEach((skillId) => query.append("skillId", skillId));

      const response = await firstValueFrom(
        this.httpService.get(`${skillsBaseUrl}/skills?${query.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      const skills = this.extractSkillList(response.data);

      skills.forEach((skill) => {
        const skillId = this.normalizeSkillId(skill.id ?? skill.skillId);
        const skillName = this.normalizeSkillName(skill.name);

        if (skillId && skillName) {
          skillNamesById.set(skillId, skillName);
        }
      });

      return skillNamesById;
    } catch (error) {
      if (isAxiosError(error)) {
        this.logger.warn("Bulk skill-name hydration failed.", {
          status: error.response?.status,
          data: error.response?.data,
        });
      } else {
        this.logger.warn("Bulk skill-name hydration failed.", {
          error: error instanceof Error ? error.message : error,
        });
      }
    }

    const fallbackResults = await Promise.allSettled(
      normalizedSkillIds.map((skillId) =>
        this.fetchSkillNameById(skillId, token, skillsBaseUrl),
      ),
    );

    fallbackResults.forEach((result, index) => {
      if (result.status !== "fulfilled" || !result.value) {
        return;
      }

      skillNamesById.set(normalizedSkillIds[index], result.value);
    });

    return skillNamesById;
  }

  private getCachedSkillName(skillId: string, now: number): string | undefined {
    const entry = this.skillNameCache.get(skillId);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt <= now) {
      this.skillNameCache.delete(skillId);
      return undefined;
    }

    return entry.name;
  }

  private setCachedSkillNames(names: Map<string, string>): void {
    if (this.skillNameCacheTtlMs <= 0 || this.skillNameCacheMaxEntries <= 0) {
      return;
    }

    const expiresAt = Date.now() + this.skillNameCacheTtlMs;
    names.forEach((name, skillId) => {
      // Re-inserting moves the id to the newest end of the eviction order.
      this.skillNameCache.delete(skillId);
      this.skillNameCache.set(skillId, { expiresAt, name });
    });

    while (this.skillNameCache.size > this.skillNameCacheMaxEntries) {
      const oldestSkillId = this.skillNameCache.keys().next().value;
      if (oldestSkillId === undefined) {
        break;
      }
      this.skillNameCache.delete(oldestSkillId);
    }
  }

  private async getM2MToken(): Promise<string> {
    const clientId = this.configService.get<string>("M2M_CLIENT_ID");
    const clientSecret = this.configService.get<string>("M2M_CLIENT_SECRET");

    if (!clientId || !clientSecret) {
      this.logger.error(
        "M2M credentials are not configured. Set M2M_CLIENT_ID and M2M_CLIENT_SECRET.",
      );
      throw new Error("M2M credentials are not configured.");
    }

    return (await this.m2m.getMachineToken(clientId, clientSecret)) as string;
  }

  private extractSkillList(data: unknown): SkillResponse[] {
    if (Array.isArray(data)) {
      return data as SkillResponse[];
    }

    if (
      data &&
      typeof data === "object" &&
      Array.isArray((data as { skills?: unknown }).skills)
    ) {
      return (data as { skills: SkillResponse[] }).skills;
    }

    if (
      data &&
      typeof data === "object" &&
      Array.isArray((data as { data?: unknown }).data)
    ) {
      return (data as { data: SkillResponse[] }).data;
    }

    return [];
  }

  private normalizeSkillId(value: unknown): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }

    if (typeof value !== "string" && typeof value !== "number") {
      return undefined;
    }

    const normalizedSkillId = String(value).trim();
    return normalizedSkillId || undefined;
  }

  private normalizeSkillName(value: unknown): string | undefined {
    if (typeof value !== "string") {
      return undefined;
    }

    const normalizedSkillName = value.trim();
    return normalizedSkillName || undefined;
  }

  private async fetchSkillNameById(
    skillId: string,
    token: string,
    skillsBaseUrl: string,
  ): Promise<string | undefined> {
    try {
      const response = await firstValueFrom(
        this.httpService.get(`${skillsBaseUrl}/skills/${skillId}`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      const skill = response.data as SkillResponse;

      return this.normalizeSkillName(skill.name);
    } catch (error) {
      if (isAxiosError(error) && error.response?.status !== 404) {
        this.logger.warn("Skill-name lookup failed.", {
          skillId,
          status: error.response?.status,
        });
      }

      return undefined;
    }
  }
}
