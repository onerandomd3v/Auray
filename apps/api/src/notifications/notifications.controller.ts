import { Controller, Headers, HttpCode, Inject, NotFoundException, Post, Req, ServiceUnavailableException } from "@nestjs/common";
import { EMAIL_SENDER } from "../providers/providers.module.js";
import type { EmailSender } from "../providers/contracts.js";
import { NotificationsService } from "./notifications.service.js";

interface Request { rawBody?: Buffer; headers: Record<string, string | string[] | undefined>; }

@Controller("webhooks/sendbyte")
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService, @Inject(EMAIL_SENDER) private readonly sender: EmailSender) {}

  @Post()
  @HttpCode(200)
  async receive(@Req() request: Request, @Headers("sendbyte-signature") signature: string | undefined, @Headers("webhook-id") deliveryId: string | undefined) {
    if ((request.headers["content-encoding"] && request.headers["content-encoding"] !== "identity") || !Buffer.isBuffer(request.rawBody) ||
      !deliveryId || deliveryId.length > 255 || !this.sender.verifyWebhook(request.rawBody, signature)) throw new NotFoundException({ code: "WEBHOOK_NOT_FOUND" });
    let payload: unknown;
    try { payload = JSON.parse(request.rawBody.toString("utf8")) as unknown; } catch { throw new NotFoundException({ code: "WEBHOOK_NOT_FOUND" }); }
    const event = this.sender.normalizeDeliveryEvent(payload, deliveryId);
    if (!event.eventId || !event.providerMessageId) throw new NotFoundException({ code: "WEBHOOK_NOT_FOUND" });
    const result = await this.notifications.recordDelivery(event);
    if (!result.matched) throw new ServiceUnavailableException({ code: "DELIVERY_MESSAGE_NOT_READY" });
    return { received: true, processed: result.matched, duplicate: result.duplicate };
  }
}
