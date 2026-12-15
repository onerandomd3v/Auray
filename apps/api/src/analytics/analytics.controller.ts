import { Controller, Get, Header, Inject, Req, UseGuards, type Request } from "@nestjs/common";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";
import { AnalyticsService } from "./analytics.service.js";

@Controller("admin/analytics")
@UseGuards(AdminBffGuard)
export class AnalyticsController {
  constructor(@Inject(AnalyticsService) private readonly analytics:AnalyticsService) {}
  @Get("overview") @Header("Cache-Control","no-store") @Header("Referrer-Policy","no-referrer") async overview(@Req() req:Request) { return {data:await this.analytics.overview(params(req))}; }
  @Get("trends") @Header("Cache-Control","no-store") @Header("Referrer-Policy","no-referrer") async trends(@Req() req:Request) { return {data:await this.analytics.trends(params(req))}; }
  @Get("inventory") @Header("Cache-Control","no-store") @Header("Referrer-Policy","no-referrer") async inventory(@Req() req:Request) { return {data:await this.analytics.inventory(params(req))}; }
  @Get("recent-orders") @Header("Cache-Control","no-store") @Header("Referrer-Policy","no-referrer") async recentOrders(@Req() req:Request) { return {data:await this.analytics.recentOrders(params(req))}; }
}
function params(req:Request) { return new URLSearchParams(String(req.url).split("?")[1]??""); }
