import { Controller, Headers, HttpCode, Inject, NotFoundException, Param, Post, Req, Res } from "@nestjs/common";
import { PAYMENT_GATEWAY } from "../providers/providers.module.js";
import type { PaymentGateway } from "../providers/contracts.js";
import { PaymentService } from "./payment.service.js";
import { RefundService } from "./refund.service.js";

interface Request {
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
}
interface Response { setHeader(name: string, value: string): this; }

function privateResponseHeaders(response: Response): void {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
}

@Controller()
export class PaymentController {
  constructor(
    @Inject(PaymentService) private readonly payments: PaymentService,
    @Inject(RefundService) private readonly refunds: RefundService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  @Post("guest/orders/:orderReference/payment")
  @HttpCode(200)
  async initiate(
    @Param("orderReference") orderReference: string,
    @Headers("authorization") authorization: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    privateResponseHeaders(response);
    const token = typeof authorization === "string" && authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    return { data: await this.payments.initiate(orderReference, token) };
  }

  @Post("webhooks/bachs")
  @HttpCode(200)
  async bachsWebhook(
    @Req() request: Request,
    @Headers("x-bachs-signature-v2") signature: string | undefined,
    @Headers("x-bachs-timestamp") timestamp: string | undefined,
  ) {
    const contentEncoding = request.headers["content-encoding"];
    if ((contentEncoding && contentEncoding !== "identity") || !Buffer.isBuffer(request.rawBody)) {
      throw new NotFoundException({ code: "WEBHOOK_NOT_FOUND" });
    }
    if (!this.gateway.verifyWebhook(request.rawBody, signature, timestamp)) throw new NotFoundException({ code: "WEBHOOK_NOT_FOUND" });
    let eventType = "";
    try {
      const payload = JSON.parse(request.rawBody.toString("utf8")) as { type?: unknown };
      eventType = typeof payload.type === "string" ? payload.type : "";
    } catch {
      // The payment receiver returns the established generic invalid-payload response.
    }
    if (eventType.startsWith("refund.")) return this.refunds.receiveWebhook(request.rawBody, signature, timestamp);
    return this.payments.receiveWebhook(request.rawBody, signature, timestamp);
  }
}
