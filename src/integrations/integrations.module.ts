import { Global, Module } from "@nestjs/common";
import { HttpModule } from "@nestjs/axios";
import { ConfigModule } from "@nestjs/config";
import { ProjectService } from "./project.service";
import { SkillsService } from "./skills.service";
import { MemberService } from "./member.service";
import { EventBusService } from "./event-bus.service";
import { FinanceService } from "./finance.service";
import { AssignmentOfferEmailService } from "./assignment-offer-email.service";
import { AssignmentOfferResponseEmailService } from "./assignment-offer-response-email.service";
import { ApplicationStatusEmailService } from "./application-status-email.service";
import { IdentityService } from "./identity.service";
import { RecaptchaService } from "./recaptcha.service";

@Global()
@Module({
  imports: [HttpModule, ConfigModule],
  providers: [
    ProjectService,
    SkillsService,
    MemberService,
    EventBusService,
    FinanceService,
    AssignmentOfferEmailService,
    AssignmentOfferResponseEmailService,
    ApplicationStatusEmailService,
    IdentityService,
    RecaptchaService,
  ],
  exports: [
    ProjectService,
    SkillsService,
    MemberService,
    EventBusService,
    FinanceService,
    AssignmentOfferEmailService,
    AssignmentOfferResponseEmailService,
    ApplicationStatusEmailService,
    IdentityService,
    RecaptchaService,
  ],
})
export class IntegrationsModule {}
