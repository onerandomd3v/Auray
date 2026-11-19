import { Module } from "@nestjs/common";
import { BachsPaymentGateway } from "./bachs.adapter.js";
import { R2ObjectStorage } from "./r2.adapter.js";
import { SendByteEmailSender } from "./sendbyte.adapter.js";

export const PAYMENT_GATEWAY = Symbol("PAYMENT_GATEWAY");
export const EMAIL_SENDER = Symbol("EMAIL_SENDER");
export const OBJECT_STORAGE = Symbol("OBJECT_STORAGE");

@Module({
  providers: [
    { provide: PAYMENT_GATEWAY, useFactory: () => new BachsPaymentGateway({ apiKey: process.env.BACHS_API_KEY, webhookSecret: process.env.BACHS_WEBHOOK_SECRET, environment: process.env.BACHS_ENVIRONMENT === "production" ? "production" : "sandbox", refundFeeBearer: process.env.BACHS_REFUND_FEE_BEARER === "org" || process.env.BACHS_REFUND_FEE_BEARER === "customer" ? process.env.BACHS_REFUND_FEE_BEARER : undefined }) },
    { provide: EMAIL_SENDER, useFactory: () => new SendByteEmailSender(process.env.SENDBYTE_API_KEY, process.env.SENDBYTE_WEBHOOK_SECRET) },
    { provide: OBJECT_STORAGE, useFactory: () => new R2ObjectStorage({ endpoint: process.env.R2_ENDPOINT, bucket: process.env.R2_BUCKET, accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY }) },
  ],
  exports: [PAYMENT_GATEWAY, EMAIL_SENDER, OBJECT_STORAGE],
})
export class ProvidersModule {}
