import {
  Injectable,
  INestApplication,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

@Injectable()
export class DbService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(config: ConfigService) {
    let databaseUrl = config.get<string>("DATABASE_URL", "");
    const schema = DbService.getSchemaFromUrl(databaseUrl);

    // pg starts each pooled connection with these options, including transaction connections.
    if (schema) {
      const url = new URL(databaseUrl);
      const options =
        url.searchParams.get("options") || process.env.PGOPTIONS || "";
      // Quote one SQL identifier, then escape whitespace and backslashes for PostgreSQL's option parser.
      const identifier = '"' + schema.replace(/"/g, '""') + '"';
      const searchPath = identifier.replace(/[\\\s]/g, "\\$&");
      url.searchParams.set(
        "options",
        [options, "-c search_path=" + searchPath].filter(Boolean).join(" "),
      );
      databaseUrl = url.toString();
    }
    const adapter = new PrismaPg(
      { connectionString: databaseUrl },
      schema ? { schema } : undefined,
    );
    super({ adapter });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }

  enableShutdownHooks(app: INestApplication) {
    process.on("beforeExit", () => {
      app.close().catch(console.error);
    });
  }

  private static getSchemaFromUrl(url: string): string | undefined {
    if (!url) {
      return undefined;
    }

    try {
      return new URL(url).searchParams.get("schema") ?? undefined;
    } catch {
      return undefined;
    }
  }
}
