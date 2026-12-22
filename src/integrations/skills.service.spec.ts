import { Observable, of, throwError } from "rxjs";
import { SkillsService } from "./skills.service";

const mockGetMachineToken = jest.fn();

jest.mock("tc-core-library-js", () => ({
  createM2MClient: jest.fn(() => ({ getMachineToken: mockGetMachineToken })),
}));

describe("SkillsService engagement filter resolution", () => {
  let httpGet: jest.Mock;
  let service: SkillsService;

  beforeEach(() => {
    mockGetMachineToken.mockReset().mockResolvedValue("m2m-token");
    httpGet = jest.fn();
    const configValues: Record<string, string> = {
      TOPCODER_API_URL_BASE: "https://api.example.test/",
      M2M_CLIENT_ID: "client-id",
      M2M_CLIENT_SECRET: "client-secret",
    };

    service = new SkillsService(
      { get: httpGet } as any,
      {
        get: jest.fn(
          (key: string, fallback?: string) =>
            configValues[key] ?? fallback,
        ),
      } as any,
    );
  });

  it("resolves canonical names in one repeated-name request", async () => {
    httpGet.mockReturnValue(
      of({
        status: 200,
        data: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            name: "React",
          },
          {
            id: "22222222-2222-4222-8222-222222222222",
            name: "Vue.js",
          },
        ],
      }),
    );

    const result = await service.resolveSkillFilterValues([
      "React",
      "Vue.js",
    ]);

    expect(httpGet).toHaveBeenCalledTimes(1);
    const [url, options] = httpGet.mock.calls[0];
    const parsedUrl = new URL(url);
    expect(parsedUrl.pathname).toBe("/v5/standardized-skills/skills");
    expect(parsedUrl.searchParams.getAll("name")).toEqual([
      "React",
      "Vue.js",
    ]);
    expect(parsedUrl.searchParams.get("disablePagination")).toBe("true");
    expect(options).toEqual({
      headers: { Authorization: "Bearer m2m-token" },
    });
    expect(result.skillIds).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ]);
    expect(result.unresolvedNames).toEqual([]);
  });

  it("uses bounded fuzzy lookup for case-insensitive exact matches only", async () => {
    httpGet.mockImplementation((url: string) => {
      const parsedUrl = new URL(url);
      if (parsedUrl.pathname.endsWith("/skills")) {
        return of({ status: 200, data: [] });
      }

      const term = parsedUrl.searchParams.get("term");
      if (term === "react") {
        return of({
          status: 200,
          data: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              name: "React",
            },
            {
              id: "33333333-3333-4333-8333-333333333333",
              name: "React Native",
            },
          ],
        });
      }

      return of({
        status: 200,
        data: [
          {
            id: "44444444-4444-4444-8444-444444444444",
            name: "JavaScript",
          },
        ],
      });
    });

    const result = await service.resolveSkillFilterValues([
      "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
      "react",
      "script",
    ]);

    expect(httpGet).toHaveBeenCalledTimes(3);
    expect(
      httpGet.mock.calls
        .slice(1)
        .map(([url]) => new URL(url).searchParams.get("size")),
    ).toEqual(["20", "20"]);
    expect(result.skillIds).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "11111111-1111-4111-8111-111111111111",
    ]);
    expect(result.skillNamesById).toEqual(
      new Map([
        ["11111111-1111-4111-8111-111111111111", "React"],
      ]),
    );
    expect(result.unresolvedNames).toEqual(["script"]);
  });

  it("fails closed for names when standardized-skills is unavailable", async () => {
    httpGet.mockReturnValue(
      throwError(() => new Error("standardized-skills unavailable")),
    );

    const result = await service.resolveSkillFilterValues([
      "11111111-1111-4111-8111-111111111111",
      "React",
    ]);

    expect(result).toEqual({
      skillIds: ["11111111-1111-4111-8111-111111111111"],
      skillNamesById: new Map(),
      unresolvedNames: ["React"],
    });
  });
});

describe("SkillsService skill creation", () => {
  let httpPost: jest.Mock;
  let configValues: Record<string, string>;
  let service: SkillsService;

  beforeEach(() => {
    mockGetMachineToken.mockReset().mockResolvedValue("m2m-token");
    httpPost = jest.fn();
    configValues = {
      TOPCODER_API_URL_BASE: "https://api.example.test/",
      M2M_CLIENT_ID: "client-id",
      M2M_CLIENT_SECRET: "client-secret",
      STANDARDIZED_SKILLS_NEW_SKILL_CATEGORY_ID:
        "33333333-3333-4333-8333-333333333333",
    };

    service = new SkillsService(
      { post: httpPost } as any,
      {
        get: jest.fn(
          (key: string, fallback?: string) => configValues[key] ?? fallback,
        ),
      } as any,
    );
  });

  it("creates the skill under the configured category", async () => {
    httpPost.mockReturnValue(
      of({ status: 201, data: { id: "skill-new", name: "Brand New Skill" } }),
    );

    await expect(service.createSkill(" Brand New Skill ")).resolves.toBe(
      "skill-new",
    );
    expect(httpPost).toHaveBeenCalledWith(
      "https://api.example.test/v5/standardized-skills/skills",
      {
        name: "Brand New Skill",
        description: null,
        categoryId: "33333333-3333-4333-8333-333333333333",
      },
      { headers: { Authorization: "Bearer m2m-token" } },
    );
  });

  it("returns undefined when the skill name already exists", async () => {
    httpPost.mockReturnValue(
      throwError(() => ({ isAxiosError: true, response: { status: 409 } })),
    );

    await expect(service.createSkill("React")).resolves.toBeUndefined();
  });

  it("rethrows other standardized-skills failures", async () => {
    const failure = { isAxiosError: true, response: { status: 500 } };
    httpPost.mockReturnValue(throwError(() => failure));

    await expect(service.createSkill("React")).rejects.toBe(failure);
  });

  it("fails without calling standardized-skills when no category is configured", async () => {
    delete configValues.STANDARDIZED_SKILLS_NEW_SKILL_CATEGORY_ID;

    await expect(service.createSkill("React")).rejects.toThrow(
      "Creating new skills is not configured.",
    );
    expect(httpPost).not.toHaveBeenCalled();
  });
});

describe("SkillsService skill-name cache", () => {
  const reactId = "11111111-1111-4111-8111-111111111111";
  const vueId = "22222222-2222-4222-8222-222222222222";
  let httpGet: jest.Mock;
  let configValues: Record<string, string>;
  let now: number;

  const createService = () =>
    new SkillsService(
      { get: httpGet } as any,
      {
        get: jest.fn(
          (key: string, fallback?: string) => configValues[key] ?? fallback,
        ),
      } as any,
    );

  const skillsResponse = (skills: Array<{ id: string; name: string }>) =>
    of({ status: 200, data: skills });

  const requestedIds = (call: unknown[]) =>
    new URL(call[0] as string).searchParams.getAll("skillId");

  beforeEach(() => {
    mockGetMachineToken.mockReset().mockResolvedValue("m2m-token");
    httpGet = jest.fn();
    configValues = {
      TOPCODER_API_URL_BASE: "https://api.example.test/",
      M2M_CLIENT_ID: "client-id",
      M2M_CLIENT_SECRET: "client-secret",
    };
    now = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reuses resolved names and only looks up ids it has not seen", async () => {
    const service = createService();
    httpGet
      .mockReturnValueOnce(skillsResponse([{ id: reactId, name: "React" }]))
      .mockReturnValueOnce(skillsResponse([{ id: vueId, name: "Vue.js" }]));

    await expect(service.getSkillNamesByIds([reactId])).resolves.toEqual(
      new Map([[reactId, "React"]]),
    );
    await expect(service.getSkillNamesByIds([reactId, vueId])).resolves.toEqual(
      new Map([
        [reactId, "React"],
        [vueId, "Vue.js"],
      ]),
    );

    expect(httpGet).toHaveBeenCalledTimes(2);
    expect(requestedIds(httpGet.mock.calls[1])).toEqual([vueId]);

    await service.getSkillNamesByIds([vueId, reactId]);
    expect(httpGet).toHaveBeenCalledTimes(2);
  });

  it("looks names up again once the TTL has passed", async () => {
    configValues.SKILL_NAME_CACHE_TTL_MS = "1000";
    const service = createService();
    httpGet
      .mockReturnValueOnce(skillsResponse([{ id: reactId, name: "React" }]))
      .mockReturnValueOnce(skillsResponse([{ id: reactId, name: "ReactJS" }]));

    await service.getSkillNamesByIds([reactId]);
    now += 999;
    await expect(service.getSkillNamesByIds([reactId])).resolves.toEqual(
      new Map([[reactId, "React"]]),
    );
    expect(httpGet).toHaveBeenCalledTimes(1);

    now += 1;
    await expect(service.getSkillNamesByIds([reactId])).resolves.toEqual(
      new Map([[reactId, "ReactJS"]]),
    );
    expect(httpGet).toHaveBeenCalledTimes(2);
  });

  it("defaults the TTL to one hour when the setting is unreadable", async () => {
    configValues.SKILL_NAME_CACHE_TTL_MS = "soon";
    const service = createService();
    httpGet.mockReturnValue(skillsResponse([{ id: reactId, name: "React" }]));

    await service.getSkillNamesByIds([reactId]);
    now += 60 * 60 * 1000 - 1;
    await service.getSkillNamesByIds([reactId]);
    expect(httpGet).toHaveBeenCalledTimes(1);

    now += 1;
    await service.getSkillNamesByIds([reactId]);
    expect(httpGet).toHaveBeenCalledTimes(2);
  });

  it("does not cache raw-id fallbacks from failed or empty lookups", async () => {
    const service = createService();
    httpGet
      // Bulk lookup fails, then the per-id fallback fails too.
      .mockReturnValueOnce(throwError(() => new Error("bulk down")))
      .mockReturnValueOnce(throwError(() => new Error("by-id down")))
      // Next call: the skill is not returned.
      .mockReturnValueOnce(skillsResponse([]))
      // Next call: it resolves.
      .mockReturnValueOnce(skillsResponse([{ id: reactId, name: "React" }]));

    await expect(service.getSkillNamesByIds([reactId])).resolves.toEqual(
      new Map([[reactId, reactId]]),
    );
    await expect(service.getSkillNamesByIds([reactId])).resolves.toEqual(
      new Map([[reactId, reactId]]),
    );
    await expect(service.getSkillNamesByIds([reactId])).resolves.toEqual(
      new Map([[reactId, "React"]]),
    );
    await service.getSkillNamesByIds([reactId]);

    expect(httpGet).toHaveBeenCalledTimes(4);
  });

  it("does not cache token failures", async () => {
    const service = createService();
    mockGetMachineToken
      .mockRejectedValueOnce(new Error("auth0 down"))
      .mockResolvedValue("m2m-token");
    httpGet.mockReturnValue(skillsResponse([{ id: reactId, name: "React" }]));

    await expect(service.getSkillNamesByIds([reactId])).rejects.toThrow(
      "auth0 down",
    );
    await expect(service.getSkillNamesByIds([reactId])).resolves.toEqual(
      new Map([[reactId, "React"]]),
    );
  });

  it("shares one lookup between concurrent calls for the same ids", async () => {
    const service = createService();
    let respond!: (value: unknown) => void;
    httpGet.mockReturnValueOnce(
      new Observable((subscriber) => {
        respond = (value) => {
          subscriber.next(value);
          subscriber.complete();
        };
      }),
    );
    httpGet.mockReturnValueOnce(
      skillsResponse([{ id: vueId, name: "Vue.js" }]),
    );

    const first = service.getSkillNamesByIds([reactId]);
    const second = service.getSkillNamesByIds([reactId, vueId]);
    await new Promise((resolve) => setImmediate(resolve));

    // The second call only asked for the id that was not already on the wire.
    expect(httpGet).toHaveBeenCalledTimes(2);
    expect(requestedIds(httpGet.mock.calls[0])).toEqual([reactId]);
    expect(requestedIds(httpGet.mock.calls[1])).toEqual([vueId]);

    respond({ status: 200, data: [{ id: reactId, name: "React" }] });

    await expect(first).resolves.toEqual(new Map([[reactId, "React"]]));
    await expect(second).resolves.toEqual(
      new Map([
        [reactId, "React"],
        [vueId, "Vue.js"],
      ]),
    );
  });

  it("shares a failing lookup's error with concurrent callers and then retries", async () => {
    const service = createService();
    let rejectToken!: (error: Error) => void;
    mockGetMachineToken
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectToken = reject;
        }),
      )
      .mockResolvedValue("m2m-token");
    httpGet.mockReturnValue(skillsResponse([{ id: reactId, name: "React" }]));

    const first = service.getSkillNamesByIds([reactId]);
    const second = service.getSkillNamesByIds([reactId]);
    rejectToken(new Error("auth0 down"));

    await expect(first).rejects.toThrow("auth0 down");
    await expect(second).rejects.toThrow("auth0 down");
    expect(mockGetMachineToken).toHaveBeenCalledTimes(1);

    await expect(service.getSkillNamesByIds([reactId])).resolves.toEqual(
      new Map([[reactId, "React"]]),
    );
  });

  it("evicts the oldest names beyond the configured maximum", async () => {
    configValues.SKILL_NAME_CACHE_MAX_ENTRIES = "1";
    const service = createService();
    httpGet
      .mockReturnValueOnce(skillsResponse([{ id: reactId, name: "React" }]))
      .mockReturnValueOnce(skillsResponse([{ id: vueId, name: "Vue.js" }]))
      .mockReturnValueOnce(skillsResponse([{ id: reactId, name: "React" }]));

    await service.getSkillNamesByIds([reactId]);
    await service.getSkillNamesByIds([vueId]);
    await service.getSkillNamesByIds([vueId]);
    expect(httpGet).toHaveBeenCalledTimes(2);

    await service.getSkillNamesByIds([reactId]);
    expect(httpGet).toHaveBeenCalledTimes(3);
    expect(requestedIds(httpGet.mock.calls[2])).toEqual([reactId]);
  });

  it("does not cache when the TTL is 0", async () => {
    configValues.SKILL_NAME_CACHE_TTL_MS = "0";
    const service = createService();
    httpGet.mockReturnValue(skillsResponse([{ id: reactId, name: "React" }]));

    await service.getSkillNamesByIds([reactId]);
    await service.getSkillNamesByIds([reactId]);

    expect(httpGet).toHaveBeenCalledTimes(2);
  });
});
