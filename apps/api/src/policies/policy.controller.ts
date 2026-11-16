import { Controller, Get, Inject } from "@nestjs/common";
import { PolicyService } from "./policy.service.js";

@Controller("policies")
export class PolicyController {
  constructor(@Inject(PolicyService) private readonly policies: PolicyService) {}

  @Get("current")
  async current() {
    return { data: await this.policies.current() };
  }
}
