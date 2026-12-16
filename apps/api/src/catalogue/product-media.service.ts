import { BadRequestException, ConflictException, Inject, Injectable, InternalServerErrorException, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { DATABASE, type Database } from "../database/database.module.js";
import { OBJECT_STORAGE } from "../providers/providers.module.js";
import { ProviderError, type ObjectStorage, type StoredObject } from "../providers/contracts.js";
import { sql } from "drizzle-orm";

const maximumBytes = 10 * 1024 * 1024;
const contentTypes = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" } as const;
type ImageType = keyof typeof contentTypes;
type Row = Record<string, unknown>;

@Injectable()
export class ProductMediaService {
  constructor(@Inject(DATABASE) private readonly database: Database | undefined, @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage) {}

  private db(): Database { if (!this.database) throw new InternalServerErrorException(); return this.database; }
  private async run(text: string, values: unknown[] = []): Promise<Row[]> { return this.runWith(this.db(), text, values); }
  private async runWith(executor: Pick<Database, "execute">, text: string, values: unknown[] = []): Promise<Row[]> {
    const query = sql.empty(); let start = 0; const pattern = /\$(\d+)/g; let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) { query.append(sql.raw(text.slice(start, match.index))); const value = values[Number(match[1]) - 1]; if (value === undefined) throw new Error("Missing product media SQL parameter."); query.append(sql`${sql.param(value)}`); start = match.index + match[0].length; }
    query.append(sql.raw(text.slice(start)));
    return (await executor.execute(query)).rows as Row[];
  }

  async list(productId: string): Promise<Row[]> {
    await this.requireProduct(productId);
    return this.db().transaction(async (tx) => {
      const rows = await this.runWith(tx, `select id,product_id as "productId",public_url as url,alt_text as "altText",sort_order as position,storage_state as "storageState",created_at as "uploadStartedAt" from product_media where product_id=$1 order by sort_order,id`, [productId]);
      for (const row of rows) {
        if (row.storageState !== "uploading") continue;
        // The reservation commits just before the uploader takes its advisory lock.
        // Keep fresh reservations active through that handoff; only probe older rows.
        const ageMs = Date.now() - new Date(String(row.uploadStartedAt)).getTime();
        if (!Number.isFinite(ageMs) || ageMs < 2 * 60_000) { row.uploadActive = true; continue; }
        const lock = (await this.runWith(tx, "select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as acquired", [String(row.id)]))[0];
        row.uploadActive = !lock?.acquired;
        if (lock?.acquired) {
          const current = (await this.runWith(tx, "select storage_state as state from product_media where id=$1", [String(row.id)]))[0];
          if (current?.state) row.storageState = current.state;
        }
      }
      return rows;
    });
  }

  async listPublicMetadata(productId: string, limit: number, cursor?: string): Promise<{ data: Row[]; nextCursor: string | null }> {
    await this.requireProduct(productId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new BadRequestException({ code: "PRODUCT_MEDIA_PAGE_INVALID" });
    const after = decodeMediaCursor(cursor, productId);
    const rows = await this.run(`select id,public_url as url,alt_text as "altText",sort_order as position
      from product_media where product_id=$1 and storage_state='ready'
        and ($2::integer is null or (sort_order,id)>($2,$3::uuid))
      order by sort_order,id limit $4`, [productId, after?.position ?? null, after?.id ?? null, limit + 1]);
    const more = rows.length > limit; const data = rows.slice(0, limit); const last = data.at(-1);
    return { data, nextCursor: more && last ? Buffer.from(JSON.stringify({ productId, position: last.position, id: last.id })).toString("base64url") : null };
  }

  async upload(productId: string, file: { buffer: Buffer; size: number; mimetype: string }, altText: unknown): Promise<Row> {
    if (!Buffer.isBuffer(file.buffer) || file.size !== file.buffer.length || file.size < 1 || file.size > maximumBytes) throw new BadRequestException("IMAGE_SIZE_INVALID");
    if (typeof altText !== "string" || !altText.trim() || altText.length > 500 || altText.includes("\0")) throw new BadRequestException("IMAGE_ALT_TEXT_INVALID");
    const type = sniff(file.buffer);
    if (!type || file.mimetype !== contentTypes[type]) throw new BadRequestException("IMAGE_FORMAT_INVALID");
    try {
      const metadata = await sharp(file.buffer, { failOn: "error", limitInputPixels: 25_000_000, animated: true, pages: -1 }).metadata();
      const pages = metadata.pages ?? 1;
      const pageHeight = metadata.pageHeight ?? metadata.height;
      const totalPixels = metadata.width * pageHeight * pages;
      if (!Number.isSafeInteger(totalPixels) || totalPixels < 1 || totalPixels > 25_000_000) throw new Error("Image pixel budget exceeded.");
      await sharp(file.buffer, { failOn: "error", limitInputPixels: 25_000_000, animated: true, pages: -1 }).raw().toBuffer();
    } catch { throw new BadRequestException("IMAGE_CONTENT_INVALID"); }
    const origin = publicOrigin(process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN);
    if (!origin) throw new ProviderError("R2", "configuration", false);
    const extension = type === "jpeg" ? "jpg" : type;
    const key = `products/${productId}/${randomUUID()}.${extension}`;
    const object: StoredObject = { key, body: file.buffer, contentType: contentTypes[type], cacheControl: "public, max-age=31536000, immutable" };
    const pending = await this.db().transaction(async (tx) => {
      const product = (await this.runWith(tx, "select id,deletion_state from products where id=$1 for update", [productId]))[0];
      if (!product) throw new NotFoundException();
      if (product.deletion_state !== "active") throw new ConflictException("PRODUCT_DELETION_IN_PROGRESS");
      const media = (await this.runWith(tx, `insert into product_media(product_id,storage_key,public_url,alt_text,content_type,byte_size,sort_order,storage_state,upload_protocol) values ($1,$2,$3,$4,$5,$6,coalesce((select max(sort_order)+1 from product_media where product_id=$1),0),'uploading','conditional') returning id,product_id as "productId",public_url as url,alt_text as "altText",sort_order as position`, [productId,key,`${origin}/${key}`,altText.trim(),contentTypes[type],file.size]))[0];
      await this.runWith(tx, `insert into product_media_orphans(media_id,product_id,storage_key,upload_protocol,state) values ($1,$2,$3,'conditional','uploading')`, [media.id,productId,key]);
      return media;
    });
    if (!pending) throw new InternalServerErrorException();
    try {
      return await this.db().transaction(async (tx) => {
        await this.runWith(tx, "select pg_advisory_xact_lock(hashtextextended($1, 0))", [String(pending.id)]);
        const stillUploading = (await this.runWith(tx, "select id from product_media where id=$1 and storage_state='uploading' for update", [pending.id]))[0];
        if (!stillUploading) throw new ConflictException("MEDIA_UPLOAD_FENCED");
        await this.storage.uploadIfAbsent(object, AbortSignal.timeout(30_000));
        const ready = (await this.runWith(tx, `update product_media set storage_state='ready' where id=$1 and storage_state='uploading' returning id,product_id as "productId",public_url as url,alt_text as "altText",sort_order as position`, [pending.id]))[0];
        if (!ready) throw new ConflictException("MEDIA_UPLOAD_FENCED");
        await this.runWith(tx, "delete from product_media_orphans where media_id=$1 and state='uploading'", [pending.id]);
        return ready;
      });
    } catch (error) {
      // Keep the generated key durable if the provider outcome or database commit is ambiguous.
      const hidden = await this.db().transaction(async (tx) => {
        await this.runWith(tx, "update product_media set storage_state='deleting' where id=$1 and storage_key=$2 and storage_state in ('uploading','ready','deleting')", [pending.id,key]);
        await this.runWith(tx, `update product_media_orphans set state='pending',updated_at=now() where media_id=$1 and storage_key=$2 and state in ('uploading','pending')`, [pending.id,key]);
        return true;
      }).catch(() => false);
      if (hidden) await this.reconcileOne(String(pending.id)).catch(() => undefined);
      // Never issue DELETE here: a timed-out conditional PUT can still complete later.
      throw error;
    }
  }

  async update(id: string, input: { altText?: unknown; position?: unknown }): Promise<Row> {
    const current = await this.media(id);
    if (current.storageState !== "ready") throw new ConflictException("MEDIA_OPERATION_IN_PROGRESS");
    if (input.altText !== undefined && (typeof input.altText !== "string" || !input.altText.trim() || input.altText.length > 500 || input.altText.includes("\0"))) throw new BadRequestException("IMAGE_ALT_TEXT_INVALID");
    if (input.position !== undefined && (!Number.isSafeInteger(input.position) || (input.position as number) < 0 || (input.position as number) > 1000)) throw new BadRequestException("IMAGE_POSITION_INVALID");
    const fields: string[] = []; const values: unknown[] = [id];
    if (input.altText !== undefined) { values.push((input.altText as string).trim()); fields.push(`alt_text=$${values.length}`); }
    if (input.position !== undefined) { values.push(input.position); fields.push(`sort_order=$${values.length}`); }
    if (!fields.length) throw new BadRequestException();
    const row = (await this.run(`update product_media set ${fields.join(",")} where id=$1 and storage_state='ready' returning id,product_id as "productId",public_url as url,alt_text as "altText",sort_order as position`, values))[0];
    if (!row) throw new ConflictException(); return row;
  }

  async delete(id: string): Promise<void> {
    let row: Row;
    try { row = await this.media(id); }
    catch (error) { if (error instanceof NotFoundException) return; throw error; }
    if (row.uploadProtocol !== "conditional" && row.storageState === "uploading") {
      await this.run(`insert into product_media_orphans(media_id,product_id,storage_key,upload_protocol,state,last_error)
        values ($1,$2,$3,'legacy','manual_review','LEGACY_UPLOAD_PROTOCOL')
        on conflict (storage_key) do update set state='manual_review',last_error='LEGACY_UPLOAD_PROTOCOL',updated_at=now()`, [id,row.productId,row.storageKey]);
      if (row.storageState === "uploading") await this.run("update product_media set storage_state='deleting' where id=$1 and storage_state='uploading'", [id]);
      throw new ConflictException("MEDIA_RECOVERY_REQUIRES_REVIEW");
    }
    const orphan = (await this.run("select state from product_media_orphans where media_id=$1", [id]))[0];
    if (row.uploadProtocol !== "conditional" && row.storageState === "deleting" && orphan?.state === "manual_review") {
      throw new ConflictException("MEDIA_RECOVERY_REQUIRES_REVIEW");
    }
    if (row.storageState === "uploading") {
      const fenced = await this.db().transaction(async (tx) => {
        const lock = (await this.runWith(tx, "select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as acquired", [id]))[0];
        if (!lock?.acquired) throw new ConflictException("MEDIA_UPLOAD_IN_PROGRESS");
        const changed = await this.runWith(tx, "update product_media set storage_state='deleting' where id=$1 and storage_state='uploading' returning id", [id]);
        if (changed.length) await this.runWith(tx, "update product_media_orphans set state='pending',updated_at=now() where media_id=$1 and upload_protocol='conditional' and state in ('uploading','pending')", [id]);
        return changed.length > 0;
      });
      if (!fenced) throw new ConflictException("MEDIA_OPERATION_IN_PROGRESS");
      await this.reconcileOne(id);
      return;
    }
    if (orphan) {
      if (orphan.state !== "fenced") await this.reconcileOne(id);
      await this.run("delete from product_media where id=$1 and storage_state='deleting'", [id]);
      return;
    }
    if (row.storageState !== "deleting") {
      const changed = await this.run("update product_media set storage_state='deleting' where id=$1 and storage_state='ready' returning id", [id]);
      if (!changed.length) {
        try { row = await this.media(id); }
        catch (error) { if (error instanceof NotFoundException) return; throw error; }
        if (row.storageState !== "deleting") throw new ConflictException("MEDIA_OPERATION_IN_PROGRESS");
      }
    }
    await this.storage.delete(String(row.storageKey));
    await this.run("delete from product_media where id=$1 and storage_state='deleting'", [id]);
  }

  async deleteForProduct(productId: string): Promise<void> {
    if (!isUuid(productId)) throw new BadRequestException();
    const rows = await this.run("select id from product_media where product_id=$1 order by id", [productId]);
    for (const row of rows) await this.delete(String(row.id));
  }

  async reconcilePending(limit = 50): Promise<{ scanned: number; fenced: number; deferred: number; manualReview: number }> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new BadRequestException("LIMIT_INVALID");
    // Legacy uploads still in progress cannot be safely fenced: an unconditional PUT could
    // overwrite a marker. Completed legacy objects already marked deleting are retryable;
    // pre-existing ambiguous rows were placed in manual_review by the migration.
    await this.run(`insert into product_media_orphans(media_id,product_id,storage_key,upload_protocol,state,last_error)
      select pm.id,pm.product_id,pm.storage_key,'legacy','manual_review','LEGACY_UPLOAD_PROTOCOL'
      from product_media pm where pm.upload_protocol='legacy' and pm.storage_state='uploading'
      on conflict (storage_key) do nothing`);
    const deletingMedia = await this.run(`select pm.id,pm.storage_key as "storageKey" from product_media pm
      where pm.storage_state='deleting'
        and not exists (select 1 from product_media_orphans o where o.media_id=pm.id)
      order by pm.id limit $1`, [limit]);
    let fenced = 0; let deferred = 0;
    for (const media of deletingMedia) {
      try {
        await this.storage.delete(String(media.storageKey));
        await this.run("delete from product_media where id=$1 and storage_state='deleting'", [media.id]);
      } catch { deferred += 1; }
    }
    const candidates = await this.run(`select id,media_id as "mediaId",storage_key as "storageKey",upload_protocol as "uploadProtocol",state
      from product_media_orphans where state='pending' or (state='uploading' and created_at < now()-interval '2 minutes')
        or (state='fenced' and media_id is not null and exists (select 1 from product_media pm where pm.id=product_media_orphans.media_id))
      order by created_at,id limit $1`, [Math.max(0, limit - deletingMedia.length)]);
    let manualReview = Number((await this.run("select count(*)::int as count from product_media_orphans where state='manual_review'"))[0]?.count ?? 0);
    for (const item of candidates) {
      if (item.uploadProtocol !== "conditional") {
        await this.run("update product_media_orphans set state='manual_review',last_error='LEGACY_UPLOAD_PROTOCOL',updated_at=now() where id=$1", [item.id]); manualReview += 1; continue;
      }
      if (item.state === "fenced") {
        try {
          if (item.mediaId) {
            await this.run("update product_media set storage_state='deleting' where id=$1 and storage_state in ('uploading','ready','deleting')", [item.mediaId]);
            await this.run("delete from product_media where id=$1 and storage_state='deleting'", [item.mediaId]);
          }
          fenced += 1;
        } catch { deferred += 1; }
        continue;
      }
      const claimResult = await this.db().transaction(async (tx): Promise<"claimed" | "busy" | "stale"> => {
        if (item.mediaId) {
          const lock = (await this.runWith(tx, "select pg_try_advisory_xact_lock(hashtextextended($1,0)) as acquired", [String(item.mediaId)]))[0];
          if (!lock?.acquired) return "busy";
        }
        const orphan = (await this.runWith(tx, "update product_media_orphans set state='pending',attempts=attempts+1,updated_at=now() where id=$1 and state in ('uploading','pending') returning id", [item.id]))[0];
        if (!orphan) return "stale";
        if (item.mediaId) {
          const media = (await this.runWith(tx, "select storage_state as state from product_media where id=$1 and storage_key=$2 for update", [item.mediaId,item.storageKey]))[0];
          if (media?.state === "ready") {
            await this.runWith(tx, "delete from product_media_orphans where id=$1 and state='pending'", [item.id]);
            return "stale";
          }
          if (media) await this.runWith(tx, "update product_media set storage_state='deleting' where id=$1 and storage_key=$2 and storage_state in ('uploading','deleting')", [item.mediaId,item.storageKey]);
        }
        return "claimed";
      });
      if (claimResult !== "claimed") { if (claimResult === "busy") deferred += 1; continue; }
      try {
        await this.storage.putRecoveryFence(String(item.storageKey));
        await this.run("update product_media_orphans set state='fenced',fenced_at=coalesce(fenced_at,now()),last_error=null,updated_at=now() where id=$1 and state='pending'", [item.id]);
        if (item.mediaId) await this.run("delete from product_media where id=$1 and storage_state='deleting'", [item.mediaId]);
        fenced += 1;
      } catch {
        await this.run("update product_media_orphans set last_error='FENCE_WRITE_UNCONFIRMED',updated_at=now() where id=$1 and state='pending'", [item.id]).catch(() => []);
        deferred += 1;
      }
    }
    return { scanned: candidates.length + deletingMedia.length, fenced, deferred, manualReview };
  }

  private async reconcileOne(mediaId: string): Promise<void> {
    const key = await this.db().transaction(async (tx) => {
      const lock = (await this.runWith(tx, "select pg_try_advisory_xact_lock(hashtextextended($1,0)) as acquired", [mediaId]))[0];
      if (!lock?.acquired) throw new ConflictException("MEDIA_UPLOAD_IN_PROGRESS");
      const row = (await this.runWith(tx, "update product_media_orphans set state='pending',updated_at=now() where media_id=$1 and upload_protocol='conditional' and state in ('uploading','pending') returning id,storage_key as \"storageKey\"", [mediaId]))[0];
      if (!row) {
        const existing = (await this.runWith(tx, "select storage_key as \"storageKey\",state from product_media_orphans where media_id=$1", [mediaId]))[0];
        if (existing?.state === "fenced") return existing.storageKey;
        throw new ConflictException("MEDIA_RECOVERY_REQUIRES_REVIEW");
      }
      return row.storageKey;
    });
    await this.storage.putRecoveryFence(String(key));
    await this.run("update product_media_orphans set state='fenced',fenced_at=coalesce(fenced_at,now()),last_error=null,updated_at=now() where media_id=$1 and state='pending'", [mediaId]);
    await this.run("delete from product_media where id=$1 and storage_state='deleting'", [mediaId]);
  }

  private async media(id: string): Promise<Row> {
    if (!isUuid(id)) throw new BadRequestException();
    const row = (await this.run(`select id,product_id as "productId",storage_key as "storageKey",upload_protocol as "uploadProtocol",public_url as url,alt_text as "altText",sort_order as position,storage_state as "storageState" from product_media where id=$1`, [id]))[0];
    if (!row) throw new NotFoundException(); return row;
  }

  private async requireProduct(id: string): Promise<void> {
    if (!isUuid(id)) throw new BadRequestException();
    if (!(await this.run("select id from products where id=$1", [id])).length) throw new NotFoundException();
  }
}

function decodeMediaCursor(value: string | undefined, productId: string): { position: number; id: string } | undefined {
  if (value === undefined) return undefined;
  if (!value || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new BadRequestException({ code: "PRODUCT_MEDIA_CURSOR_INVALID" });
  try {
    const raw = Buffer.from(value, "base64url");
    if (raw.toString("base64url") !== value) throw new Error();
    const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    if (Object.keys(parsed).sort().join(",") !== "id,position,productId" || parsed.productId !== productId || !Number.isInteger(parsed.position) || typeof parsed.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.id)) throw new Error();
    return { position: parsed.position as number, id: parsed.id };
  } catch { throw new BadRequestException({ code: "PRODUCT_MEDIA_CURSOR_INVALID" }); }
}

function sniff(buffer: Buffer): ImageType | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpeg";
  if (buffer.length >= 8 && buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "png";
  if (buffer.length >= 12 && buffer.toString("ascii",0,4) === "RIFF" && buffer.toString("ascii",8,12) === "WEBP") return "webp";
  return null;
}
function publicOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try { const url = new URL(value); return url.protocol === "https:" && url.origin === value && !url.username && !url.password ? url.origin : null; } catch { return null; }
}
function isUuid(value: string): boolean { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
