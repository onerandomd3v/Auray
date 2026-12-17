import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, InternalServerErrorException, UnprocessableEntityException } from "@nestjs/common";
import { sql, type SQL } from "drizzle-orm";
import { createHash } from "node:crypto";
import { DATABASE, type Database } from "../database/database.module.js";
import { VARIANT_CURSOR_MAX_LENGTH } from "./catalogue-cursors.js";
import { assertMcpWriteScopes, runMcpWriteTransactionEntryHook, runMcpWriteTransactionHook, type McpWriteActor, type McpWriteCapability } from "../mcp/mcp-write-capabilities.js";

type Row = Record<string, unknown>;
const SAFE_MAX = Number.MAX_SAFE_INTEGER;
export const PRODUCT_CURSOR_MAX_LENGTH = 16_384;

@Injectable()
export class CatalogueService {
  constructor(@Inject(DATABASE) private readonly database: Database | undefined) {}

  private db(): Database {
    if (!this.database) throw new InternalServerErrorException();
    return this.database;
  }

  private async execute(executor: Pick<Database,"execute">, text: string, values: unknown[] = []): Promise<Row[]> {
    return (await executor.execute(bindSql(text,values))).rows as Row[];
  }

  private async requireSubcategory(executor: Pick<Database,"execute">, value: unknown): Promise<string> {
    const id = requireUuid(value);
    // The product assignment trigger updates this category after INSERT or
    // reassignment. Taking the update-compatible lock up front prevents two
    // creators from both holding SHARE and deadlocking while upgrading it.
    const category = (await this.execute(executor, `select c.parent_id as "parentId",p.parent_id as "grandparentId" from product_categories c left join product_categories p on p.id=c.parent_id where c.id=$1 for no key update of c`, [id]))[0];
    if (!category || category.parentId === null || category.grandparentId !== null) throw new BadRequestException("Choose a subcategory under a primary category.");
    return id;
  }

  private async one(text: string, values: unknown[] = []): Promise<Row | undefined> {
    return (await this.execute(this.db(),text,values))[0];
  }

  private async rows(text: string, values: unknown[] = []): Promise<Row[]> {
    return this.execute(this.db(),text,values);
  }

  private async mcpWriteTransaction<T>(actor: McpWriteActor | undefined, operation: (tx: Pick<Database, "execute">) => Promise<T>): Promise<T> {
    return this.db().transaction(async (tx) => {
      await runMcpWriteTransactionEntryHook(actor, { kind: "drizzle", handle: tx });
      return operation(tx);
    });
  }

  async categoriesPublic(query: Record<string,string>): Promise<{data:Row[];nextCursor:string|null}> {
    for (const key of Object.keys(query)) if (!["limit","cursor"].includes(key)) throw new BadRequestException();
    const limit=query.limit===undefined?24:parseLimit(query.limit);
    if(!Number.isInteger(limit)||limit<1||limit>100) throw new BadRequestException();
    let cursor:{sortOrder:number;slug:string}|undefined;
    if(Object.hasOwn(query,"cursor")) { if(!query.cursor||query.cursor.includes("\0")||query.cursor.length>512||!/^[A-Za-z0-9_-]+$/.test(query.cursor)) throw new BadRequestException(); try { const raw=Buffer.from(query.cursor,"base64url"); if(raw.toString("base64url")!==query.cursor) throw new Error(); cursor=JSON.parse(raw.toString("utf8")) as {sortOrder:number;slug:string}; } catch { throw new BadRequestException(); } if(!cursor||Object.keys(cursor).sort().join(",")!=="slug,sortOrder"||!Number.isInteger(cursor.sortOrder)||cursor.sortOrder < -2_147_483_648||cursor.sortOrder>2_147_483_647||typeof cursor.slug!=="string"||!isSlug(cursor.slug,160)) throw new BadRequestException(); }
    const rows=await this.rows(`select c.slug,c.name,c.description,p.slug as "parentSlug",c.sort_order as "sortOrder" from product_categories c
      left join product_categories p on p.id=c.parent_id where c.is_active=true and ($1::integer is null or (c.sort_order,c.slug)>($1,$2)) order by c.sort_order,c.slug limit $3`,[cursor?.sortOrder??null,cursor?.slug??null,limit+1]);
    const more=rows.length>limit; const data=rows.slice(0,limit).map((category)=>({slug:category.slug,name:category.name,description:category.description,parentSlug:category.parentSlug}));
    const last=rows[Math.min(limit,rows.length)-1];
    return {data,nextCursor:more&&last?Buffer.from(JSON.stringify({sortOrder:last.sortOrder,slug:last.slug})).toString("base64url"):null};
  }

  async productPublic(slug: string): Promise<Row> {
    if(slug.length>180||! /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new NotFoundException();
    const product = await this.one(`select p.id,p.slug,p.name,p.description,c.slug as category_slug,c.name as category_name,
      c.description as category_description,case when pc.is_active=true then pc.slug else null end as parent_slug
      from products p join product_categories c on c.id=p.category_id left join product_categories pc on pc.id=c.parent_id
      where p.slug=$1 and p.status='published' and c.is_active=true and not exists(
        with recursive category_ancestors(id,parent_id,is_active) as (
          select id,parent_id,is_active from product_categories where id=c.id
          union all select parent.id,parent.parent_id,parent.is_active from product_categories parent join category_ancestors child on parent.id=child.parent_id
        ) select 1 from category_ancestors where is_active=false
      )`, [slug]);
    if (!product) throw new NotFoundException();
    return (await this.projectProducts([product]))[0]!;
  }

  private async projectProducts(products: Row[]): Promise<Row[]> {
    if(!products.length) return [];
    const ids=products.map((p)=>p.id);
    const [images,variants]=await Promise.all([
      this.rows(`select product_id,public_url as url,alt_text as "altText",sort_order as position from product_media where product_id=any($1::uuid[]) and storage_state='ready' order by product_id,sort_order,id`,[ids]),
      this.rows(`select v.product_id,v.id,v.size,v.color,v.color_code as "colorCode",v.price_kobo::text as price,
        coalesce(s.on_hand,0)>coalesce(s.reserved,0) as available from product_variants v left join variant_stock s on s.variant_id=v.id
        where v.product_id=any($1::uuid[]) and v.is_active=true order by v.product_id,v.size,v.color,v.id`,[ids]),
    ]);
    const byProductImages=new Map<string,Row[]>(); const byProductVariants=new Map<string,Row[]>();
    for(const image of images) { const key=String(image.product_id); const list=byProductImages.get(key)??[]; list.push(image); byProductImages.set(key,list); }
    for(const variant of variants) { const key=String(variant.product_id); const list=byProductVariants.get(key)??[]; list.push(variant); byProductVariants.set(key,list); }
    return products.map((p)=>({
      slug:p.slug,name:p.name,description:p.description,
      category:{slug:p.category_slug,name:p.category_name,description:p.category_description,parentSlug:p.parent_slug},
      images:(byProductImages.get(String(p.id))??[]).map((i)=>({url:i.url,altText:i.altText,position:i.position})),
      variants:(byProductVariants.get(String(p.id))??[]).map((v)=>{
        const price=BigInt(String(v.price)); if(price<0n||price>BigInt(SAFE_MAX)) throw new InternalServerErrorException();
        return {id:v.id,size:v.size,color:v.color,...(v.colorCode?{colorCode:v.colorCode}:{}),price:{amountKobo:Number(price),currency:"NGN"},availability:{status:v.available?"in_stock":"out_of_stock"}};
      }),
    }));
  }

  async productsPublic(query: Record<string, string>): Promise<{ data: Row[]; nextCursor: string | null }> {
    const limit = query.limit === undefined ? 24 : parseLimit(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequestException();
    for (const key of Object.keys(query)) if (!["limit", "cursor", "q", "category", "size", "color", "inStock", "sort"].includes(key)) throw new BadRequestException();
    const normalizedQuery=(query.q??"").trim();
    const requestedSort = query.sort ?? (normalizedQuery ? "relevance" : "newest");
    const sort = requestedSort === "relevance" && !normalizedQuery ? "newest" : requestedSort;
    if (!["relevance", "newest", "price_asc", "price_desc", "name_asc"].includes(sort)) throw new BadRequestException();
    if ((query.q?.length??0)>120||(query.category?.length??0)>160||(query.size?.length??0)>80||(query.color?.length??0)>100||(query.cursor?.length??0)>PRODUCT_CURSOR_MAX_LENGTH) throw new BadRequestException();
    if([query.q,query.category,query.size,query.color].some((value)=>value?.includes("\0"))||(query.category!==undefined&&!isSlug(query.category,160))) throw new BadRequestException();
    if (query.inStock !== undefined && query.inStock !== "true" && query.inStock !== "false") throw new BadRequestException();
    const normalized={sort,q:normalizedQuery,category:query.category??null,size:query.size??null,color:query.color??null,inStock:query.inStock??null};
    const fingerprint=filterHash(normalized);
    const ranked=sort==="relevance"&&normalized.q!=="";
    let cursor: Record<string,unknown>|undefined;
    if(Object.hasOwn(query,"cursor")) {
      const encoded=query.cursor!;
      if(!encoded||encoded.includes("\0")||encoded.length>PRODUCT_CURSOR_MAX_LENGTH||!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new BadRequestException();
      try { const raw=Buffer.from(encoded,"base64url"); if(raw.toString("base64url")!==encoded) throw new Error(); cursor=JSON.parse(raw.toString("utf8")) as Record<string,unknown>; } catch { throw new BadRequestException(); }
      const cursorKeys=sort==="newest"?"filterHash,publishedAt,slug,sort":ranked?"filterHash,publishedAt,rank,slug,sort":sort==="name_asc"?"filterHash,normalizedName,slug,sort":sort.startsWith("price_")?(cursor?.priceNull===true?"filterHash,priceNull,slug,sort":"filterHash,minPrice,priceNull,slug,sort"):"";
      const commonInvalid=!cursor||Object.keys(cursor).sort().join(",")!==cursorKeys||cursor.sort!==sort||cursor.filterHash!==fingerprint||typeof cursor.slug!=="string"||!isSlug(cursor.slug,180);
      const timestampInvalid=(sort==="newest"||ranked)&&(
        typeof cursor?.publishedAt!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(cursor.publishedAt)||Number.isNaN(Date.parse(cursor.publishedAt))
      );
      const rankInvalid=ranked&&(!Number.isInteger(cursor?.rank)||(cursor!.rank as number)<0||(cursor!.rank as number)>3);
      const nameInvalid=sort==="name_asc"&&(typeof cursor?.normalizedName!=="string"||cursor.normalizedName.length>240);
      const priceInvalid=sort.startsWith("price_")&&(
        typeof cursor?.priceNull!=="boolean"||
        (cursor?.priceNull===true?Object.hasOwn(cursor,"minPrice"):typeof cursor?.minPrice!=="string"||!/^\d{1,16}$/.test(cursor.minPrice))
      );
      if(commonInvalid||timestampInvalid||rankInvalid||nameInvalid||priceInvalid) throw new BadRequestException();
    }
    const baseParams:unknown[]=[normalized.q,normalized.category,normalized.size,normalized.color,query.inStock===undefined?null:query.inStock==="true"];
    const candidatesSql=`with recursive category_tree(id) as (
      select id from product_categories where slug=$2 and is_active=true
      union all
      select child.id from product_categories child join category_tree parent on child.parent_id=parent.id where child.is_active=true
    ), candidates as (
      select p.id,p.slug,p.name,p.description,coalesce(p.published_at,p.created_at) as published_sort_at,
        to_char(coalesce(p.published_at,p.created_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_published_at,
        c.slug as category_slug,c.name as category_name,c.description as category_description,
        case when pc.is_active=true then pc.slug else null end as parent_slug,
        min(v.price_kobo) as min_price,(min(v.price_kobo) is null) as price_null,lower(btrim(p.name)) as normalized_name,
        case when lower(btrim(p.name))=lower($1) then 0 when left(lower(btrim(p.name)),char_length(lower($1)))=lower($1) then 1 when position(lower($1) in lower(btrim(p.name)))>0 then 2 else 3 end as rank
      from products p join product_categories c on c.id=p.category_id left join product_categories pc on pc.id=c.parent_id
      left join product_variants v on v.product_id=p.id and v.is_active=true
       where p.status='published' and c.is_active=true and not exists(
         with recursive category_ancestors(id,parent_id,is_active) as (
           select id,parent_id,is_active from product_categories where id=c.id
           union all select parent.id,parent.parent_id,parent.is_active from product_categories parent join category_ancestors child on parent.id=child.parent_id
         ) select 1 from category_ancestors where is_active=false
       ) and ($1='' or position(lower($1) in lower(btrim(p.name)))>0) and ($2::text is null or c.id in (select id from category_tree))
       and (($3::text is null and $4::text is null and $5::boolean is null) or exists(select 1 from product_variants x left join variant_stock xs on xs.variant_id=x.id where x.product_id=p.id and x.is_active=true and ($3::text is null or x.size=$3) and ($4::text is null or x.color=$4) and ($5::boolean is null or (coalesce(xs.on_hand,0)>coalesce(xs.reserved,0))=$5)))
      group by p.id,c.id,pc.id
    )`;
    const params:unknown[]=[...baseParams];
    const where:string[]=[];
    const cursorVal=(value:unknown)=>{params.push(value);return `$${params.length}`;};
    if(cursor) {
      const slug=cursorVal(cursor.slug);
      if(sort==="newest") {
        const ts=cursorVal(cursor.publishedAt);
        where.push(`(candidates.published_sort_at<${ts}::timestamptz or (candidates.published_sort_at=${ts}::timestamptz and candidates.slug>${slug}))`);
      } else if(ranked) {
        const rank=cursorVal(cursor.rank); const ts=cursorVal(cursor.publishedAt);
        where.push(`(candidates.rank>${rank} or (candidates.rank=${rank} and (candidates.published_sort_at<${ts}::timestamptz or (candidates.published_sort_at=${ts}::timestamptz and candidates.slug>${slug}))))`);
      } else if(sort==="name_asc") {
        const name=cursorVal(cursor.normalizedName);where.push(`(candidates.normalized_name>${name} or (candidates.normalized_name=${name} and candidates.slug>${slug}))`);
      } else {
        const bucket=cursorVal(cursor.priceNull);
        if(cursor.priceNull===true) where.push(`(candidates.price_null>${bucket} or (candidates.price_null=${bucket} and candidates.slug>${slug}))`);
        else {const price=cursorVal(cursor.minPrice);const cmp=sort==="price_asc"?">":"<";where.push(`(candidates.price_null>${bucket} or (candidates.price_null=${bucket} and (candidates.min_price ${cmp} ${price} or (candidates.min_price=${price} and candidates.slug>${slug}))))`);}
      }
    }
    const limitParam=cursorVal(limit+1);
    const order=ranked?"rank asc,published_sort_at desc,slug asc":sort==="newest"||sort==="relevance"?"published_sort_at desc,slug asc":sort==="name_asc"?"normalized_name asc,slug asc":`price_null asc,min_price ${sort==="price_desc"?"desc":"asc"} nulls last,slug asc`;
    const outer=where.length?`where ${where.join(" and ")}`:"";
    const result=await this.rows(`${candidatesSql} select * from candidates ${outer} order by ${order} limit ${limitParam}`,params);
    const more=result.length>limit; const selected=result.slice(0,limit); const data=await this.projectProducts(selected);
    const last=selected.at(-1); let nextCursor:string|null=null;
    if(more&&last) {
      const payload:Record<string,unknown>={sort,filterHash:fingerprint,slug:last.slug};
      if(sort==="newest") payload.publishedAt=last.cursor_published_at;
      else if(ranked) { payload.rank=last.rank; payload.publishedAt=last.cursor_published_at; }
      else if(sort==="name_asc") payload.normalizedName=last.normalized_name;
      else { payload.priceNull=last.price_null; if(last.price_null!==true) payload.minPrice=String(last.min_price); }
      nextCursor=Buffer.from(JSON.stringify(payload)).toString("base64url");
    }
    return {data,nextCursor};
  }

  async adminCategoryCreate(b: Row, mcpActor?: McpWriteActor): Promise<Row> {
    if (mcpActor) assertMcpWriteScopes(mcpActor, "create_category");
    const parentId = b.parentId ?? null;
    if (parentId !== null) requireUuid(parentId);
    const name = requiredText(b.name, 160); const slug = requiredSlug(b.slug,160);
    try { return await this.mcpWriteTransaction(mcpActor, async (tx) => {
      if (parentId !== null) {
        const parent = (await this.execute(tx, `select parent_id as "parentId" from product_categories where id=$1 for share`, [parentId]))[0];
        if (!parent || parent.parentId !== null) throw new BadRequestException("Subcategories cannot contain other categories.");
      }
      const created = (await this.execute(tx, `insert into product_categories(name,slug,description,parent_id,sort_order,is_active) values($1,$2,$3,$4,$5,$6) returning id,name,slug,description,parent_id as "parentId",sort_order as "sortOrder",is_active as "isActive",revision`, [name,slug,optionalText(b.description),parentId,int4(b.sortOrder ?? 0),bool(b.isActive ?? true)]))[0]!;
      if (mcpActor) await this.execute(tx, `insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values(null,'mcp.catalog.category.created','category',$1,$2::jsonb)`, [created.id, JSON.stringify(mcpActorDetails(mcpActor, "create_category"))]);
      await runMcpWriteTransactionHook(mcpActor, { kind: "drizzle", handle: tx }, created);
      return created;
    }); }
    catch(e) { return this.mapWriteError(e); }
  }
  async adminCategories(): Promise<Row[]> { return this.rows(`select id,name,slug,description,parent_id as "parentId",sort_order as "sortOrder",is_active as "isActive",revision from product_categories order by sort_order,slug`); }
  async adminCategoriesPage(limit: number, cursor?: string): Promise<{ data: Row[]; nextCursor: string | null }> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequestException({ code: "CATALOGUE_PAGE_INVALID" });
    const after = decodeCategoryCursor(cursor);
    const rows = await this.rows(`select id,name,slug,description,parent_id as "parentId",sort_order as "sortOrder",is_active as "isActive",revision
      from product_categories where ($1::integer is null or (sort_order,slug)>($1,$2)) order by sort_order,slug limit $3`, [after?.sortOrder ?? null, after?.slug ?? null, limit + 1]);
    const more = rows.length > limit; const selected = rows.slice(0, limit); const data = selected.map((row) => ({ ...row, revision: Number(row.revision) })); const last = selected.at(-1);
    return { data, nextCursor: more && last ? Buffer.from(JSON.stringify({ sortOrder: last.sortOrder, slug: last.slug })).toString("base64url") : null };
  }
  async adminSubcategories(parentId: string): Promise<Row[]> {
    requireUuid(parentId);
    const parent = (await this.rows(`select id,parent_id as "parentId" from product_categories where id=$1`, [parentId]))[0];
    if (!parent) throw new NotFoundException();
    return this.rows(`select c.id,c.name,c.slug,c.description,c.parent_id as "parentId",c.sort_order as "sortOrder",c.is_active as "isActive",count(p.id)::int as "productCount"
      from product_categories c left join products p on p.category_id=c.id where c.parent_id=$1
      group by c.id order by c.sort_order,c.slug`, [parentId]);
  }
  async adminSubcategoriesPage(parentId: string, limit: number, cursor?: string): Promise<{ data: Row[]; nextCursor: string | null }> {
    requireUuid(parentId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequestException({ code: "CATALOGUE_PAGE_INVALID" });
    const parent = (await this.rows(`select id from product_categories where id=$1`, [parentId]))[0];
    if (!parent) throw new NotFoundException();
    const after = decodeCategoryCursor(cursor, parentId);
    const rows = await this.rows(`select c.id,c.name,c.slug,c.description,c.parent_id as "parentId",c.sort_order as "sortOrder",c.is_active as "isActive",c.revision,count(p.id)::int as "productCount"
      from product_categories c left join products p on p.category_id=c.id where c.parent_id=$1 and ($2::integer is null or (c.sort_order,c.slug)>($2,$3))
      group by c.id having true order by c.sort_order,c.slug limit $4`, [parentId, after?.sortOrder ?? null, after?.slug ?? null, limit + 1]);
    const more = rows.length > limit; const data = rows.slice(0, limit); const last = data.at(-1);
    return { data, nextCursor: more && last ? Buffer.from(JSON.stringify({ parentId, sortOrder: last.sortOrder, slug: last.slug })).toString("base64url") : null };
  }
  async adminCategory(id: string): Promise<Row> { requireUuid(id); const x=await this.one(`select id,name,slug,description,parent_id as "parentId",sort_order as "sortOrder",is_active as "isActive",revision from product_categories where id=$1`,[id]); if(!x) throw new NotFoundException(); return {...x,revision:Number(x.revision)}; }
  async adminCategoryUpdate(id: string,b: Row, expectedRevision?: number, mcpActor?: McpWriteActor): Promise<Row> {
    if (mcpActor) assertMcpWriteScopes(mcpActor, "update_category");
    requireUuid(id);
    try { return await this.mcpWriteTransaction(mcpActor, async(tx)=>{
      await this.execute(tx,"select pg_advisory_xact_lock(738192)");
      const current=(await this.execute(tx,`select id,name,slug,description,parent_id as "parentId",sort_order as "sortOrder",is_active as "isActive",revision from product_categories where id=$1 for update`,[id]))[0];
      if(!current) throw new NotFoundException();
      if (expectedRevision !== undefined && Number(current.revision) !== expectedRevision) throw new ConflictException({ code: "CATEGORY_REVISION_CONFLICT", currentRevision: Number(current.revision) });
      const parentId=b.parentId===undefined?current.parentId:b.parentId;
      if(parentId!==null&&parentId!==undefined) requireUuid(parentId);
      if (b.parentId !== undefined && parentId === null && current.parentId !== null) {
        const assignedProducts = await this.execute(tx, "select 1 from products where category_id=$1 limit 1", [id]);
        if (assignedProducts.length) throw new BadRequestException("Move products to a subcategory before promoting this category.");
      }
      if (b.parentId !== undefined && parentId !== current.parentId && parentId !== null) {
        const children = await this.execute(tx, "select 1 from product_categories where parent_id=$1 limit 1", [id]);
        if (children.length) throw new BadRequestException("A category with subcategories cannot be nested under another category.");
      }
      if(parentId===id) throw new BadRequestException();
      if(parentId) {
        const parent=(await this.execute(tx,"select parent_id as \"parentId\" from product_categories where id=$1 for share",[parentId]))[0];
        if(!parent || (parent.parentId !== null && parentId !== current.parentId)) throw new BadRequestException("New categories can only be added under a primary category.");
        const ancestor=await this.execute(tx,`with recursive tree as(select id,parent_id from product_categories where id=$1 union all select c.id,c.parent_id from product_categories c join tree t on c.id=t.parent_id) select 1 from tree where id=$2`,[parentId,id]);
        if(ancestor.length) throw new BadRequestException();
      }
      const fields: string[]=[]; const values: unknown[]=[id];
      const put=(column:string,value:unknown)=>{values.push(value);fields.push(`${column}=$${values.length}`);};
      if(b.name!==undefined) put("name",requiredText(b.name,160));
      if(b.slug!==undefined) put("slug",requiredSlug(b.slug,160));
      if(b.description!==undefined) put("description",optionalText(b.description));
      if(b.parentId!==undefined) put("parent_id",parentId);
      if(b.sortOrder!==undefined) put("sort_order",int4(b.sortOrder));
      if(b.isActive!==undefined) put("is_active",bool(b.isActive));
      if(fields.length) await this.execute(tx,`update product_categories set ${fields.join(",")},updated_at=now() where id=$1`,values);
      const saved = (await this.execute(tx,`select id,name,slug,description,parent_id as "parentId",sort_order as "sortOrder",is_active as "isActive",revision from product_categories where id=$1`,[id]))[0]!;
      if (mcpActor) await this.execute(tx, `insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values(null,'mcp.catalog.category.updated','category',$1,$2::jsonb)`, [id, JSON.stringify({ ...mcpActorDetails(mcpActor, "update_category"), revision: Number(saved.revision) })]);
      await runMcpWriteTransactionHook(mcpActor, { kind: "drizzle", handle: tx }, saved);
      return saved;
    }); } catch(e) { return this.mapWriteError(e); }
  }
  async adminCategoryDelete(id: string, actorAdminId: number): Promise<void> {
    requireUuid(id);
    try {
      await this.db().transaction(async (tx) => {
        const current = (await this.execute(tx, `select id,name,slug,parent_id as "parentId" from product_categories where id=$1 for update`, [id]))[0];
        if (!current) throw new NotFoundException();
        const children = await this.execute(tx, `select 1 from product_categories where parent_id=$1 limit 1`, [id]);
        if (children.length) throw new ConflictException("Delete this category's subcategories before deleting it.");
        const products = await this.execute(tx, `select 1 from products where category_id=$1 limit 1`, [id]);
        if (products.length) throw new ConflictException("Move or delete the products assigned to this subcategory before deleting it.");
        await this.execute(tx, `insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,'catalog.category.deleted','category',$2,$3::jsonb)`, [actorAdminId,id,JSON.stringify({name:current.name,slug:current.slug,parentId:current.parentId})]);
        await this.execute(tx, `delete from product_categories where id=$1`, [id]);
      });
    } catch (error) {
      if (postgresCode(error) === "23503") throw new ConflictException("This category is still in use. Remove its subcategories or move its products before deleting it.");
      throw error;
    }
  }
  async adminProductCreate(b:Row, mcpActor?:McpWriteActor):Promise<Row> { if (mcpActor) assertMcpWriteScopes(mcpActor, "create_product_draft"); const requestedCategoryId=requireUuid(b.categoryId); const slug=requiredSlug(b.slug,180); const name=requiredText(b.name,240); const description=optionalText(b.description); try { return await this.mcpWriteTransaction(mcpActor, async(tx)=>{const categoryId=await this.requireSubcategory(tx,requestedCategoryId); const created=(await this.execute(tx,`insert into products(category_id,slug,name,description) values($1,$2,$3,$4) returning id,category_id as "categoryId",slug,name,description,status,published_at as "publishedAt",archived_at as "archivedAt",revision`,[categoryId,slug,name,description]))[0]!; if(mcpActor) await this.execute(tx,`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values(null,'mcp.catalog.product.created','product',$1,$2::jsonb)`,[created.id,JSON.stringify(mcpActorDetails(mcpActor,"create_product_draft"))]); await runMcpWriteTransactionHook(mcpActor, { kind: "drizzle", handle: tx }, created); return created;}); } catch(e) { return this.mapWriteError(e); } }
  async adminProducts(query:Record<string,string>):Promise<{data:Row[];nextCursor:string|null}> {
    const limit=query.limit===undefined?24:parseLimit(query.limit);
    if(limit>100) throw new BadRequestException();
    for(const key of Object.keys(query)) if(!["limit","cursor","q","categoryId","status"].includes(key)) throw new BadRequestException();
    if((query.q?.length??0)>120||query.q?.includes("\0")) throw new BadRequestException();
    if(query.categoryId!==undefined) requireUuid(query.categoryId);
    if(query.status!==undefined&&!["draft","published","archived"].includes(query.status)) throw new BadRequestException();
    const filters={q:(query.q??"").trim(),categoryId:query.categoryId??null,status:query.status??null};
    const fingerprint=filterHash(filters);
    let cursor:{slug:string;filterHash:string}|undefined;
    if(Object.hasOwn(query,"cursor")) {
      const encoded=query.cursor!;
      if(!encoded||encoded.includes("\0")||encoded.length>512||!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new BadRequestException();
      try { const raw=Buffer.from(encoded,"base64url");if(raw.toString("base64url")!==encoded) throw new Error();cursor=JSON.parse(raw.toString("utf8")) as {slug:string;filterHash:string}; } catch { throw new BadRequestException(); }
      if(!cursor||Object.keys(cursor).sort().join(",")!=="filterHash,slug"||cursor.filterHash!==fingerprint||typeof cursor.slug!=="string"||!isSlug(cursor.slug,180)) throw new BadRequestException();
    }
    const params:unknown[]=[filters.q,filters.categoryId,filters.status];
    let after="";
    if(cursor) {
      params.push(cursor.slug);
      const anchor=(await this.one(`select created_at::text as created_at from products p where p.slug=$4 and ($1='' or position(lower($1) in lower(btrim(p.name)))>0) and ($2::uuid is null or p.category_id=$2::uuid) and ($3::text is null or p.status=$3)`,params));
      if(!anchor) throw new BadRequestException();
      params.push(anchor.created_at);
      after=`and (p.created_at<$${params.length}::timestamptz or (p.created_at=$${params.length}::timestamptz and p.slug>$4))`;
    }
    params.push(limit+1);
    const rows=await this.rows(`select p.id,p.category_id as "categoryId",p.slug,p.name,p.description,p.status,p.published_at as "publishedAt",p.archived_at as "archivedAt",p.revision,(select pm.public_url from product_media pm where pm.product_id=p.id and pm.storage_state='ready' order by pm.sort_order,pm.id limit 1) as "thumbnailUrl",p.created_at::text as cursor_created_at from products p where ($1='' or position(lower($1) in lower(btrim(p.name)))>0) and ($2::uuid is null or p.category_id=$2::uuid) and ($3::text is null or p.status=$3) ${after} order by p.created_at desc,p.slug asc limit $${params.length}`,params);
    const more=rows.length>limit;const data=rows.slice(0,limit).map((row)=>({id:row.id,categoryId:row.categoryId,slug:row.slug,name:row.name,description:row.description,status:row.status,publishedAt:row.publishedAt,archivedAt:row.archivedAt,revision:Number(row.revision),thumbnailUrl:row.thumbnailUrl??null}));
    const last=rows[Math.min(limit,rows.length)-1];
    return {data,nextCursor:more&&last?Buffer.from(JSON.stringify({filterHash:fingerprint,slug:last.slug})).toString("base64url"):null};
  }
  async adminProduct(id:string):Promise<Row> { requireUuid(id); const x=await this.one(`select id,category_id as "categoryId",slug,name,description,status,published_at as "publishedAt",archived_at as "archivedAt",revision from products where id=$1`,[id]); if(!x) throw new NotFoundException(); return {...x,revision:Number(x.revision)}; }
  async prepareProductDeletion(id:string, actorAdminId:number | null = null):Promise<void> {
    requireUuid(id);
    await this.db().transaction(async(tx)=>{
      const product=(await this.execute(tx,"select id,name,slug,deletion_state from products where id=$1 for update",[id]))[0];
      if(!product) throw new NotFoundException();
      if(product.deletion_state === "deleting") return;
      const history=(await this.execute(tx,`select 1 where exists(select 1 from order_items oi where oi.product_id=$1) or exists(select 1 from product_variants v where v.product_id=$1 and (exists(select 1 from order_items oi where oi.variant_id=v.id) or exists(select 1 from stock_reservations sr where sr.variant_id=v.id) or exists(select 1 from variant_stock s where s.variant_id=v.id and s.reserved>0)))`,[id]))[0];
      if(history) throw new ConflictException({code:"PRODUCT_HAS_COMMERCE_HISTORY"});
      const uploading=(await this.execute(tx,"select 1 from product_media where product_id=$1 and storage_state='uploading' limit 1",[id]))[0];
      if(uploading) throw new ConflictException("PRODUCT_MEDIA_UPLOAD_IN_PROGRESS");
      await this.execute(tx,"update products set status='archived',archived_at=coalesce(archived_at,now()),deletion_state='deleting',updated_at=now() where id=$1",[id]);
      await this.execute(tx, `insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,'catalog.product.deletion_started','product',$2,$3::jsonb)`, [actorAdminId,id,JSON.stringify({name:product.name,slug:product.slug})]);
    });
  }
  async finishProductDeletion(id:string, actorAdminId:number | null):Promise<void> {
    requireUuid(id);
    await this.db().transaction(async(tx)=>{
      const product=(await this.execute(tx,"select id,name,slug,category_id as \"categoryId\",deletion_state from products where id=$1 for update",[id]))[0];
      if(!product) return;
      if(product.deletion_state !== "deleting") throw new ConflictException("PRODUCT_DELETION_NOT_STARTED");
      await this.lockCategoriesForProductAssignment(tx, [String(product.categoryId)]);
      const history=(await this.execute(tx,`select 1 where exists(select 1 from order_items oi where oi.product_id=$1) or exists(select 1 from product_variants v where v.product_id=$1 and (exists(select 1 from order_items oi where oi.variant_id=v.id) or exists(select 1 from stock_reservations sr where sr.variant_id=v.id) or exists(select 1 from variant_stock s where s.variant_id=v.id and s.reserved>0)))`,[id]))[0];
      if(history) throw new ConflictException({code:"PRODUCT_HAS_COMMERCE_HISTORY"});
      const media=(await this.execute(tx,"select 1 from product_media where product_id=$1 limit 1",[id]))[0];
      if(media) throw new ConflictException("PRODUCT_MEDIA_CLEANUP_INCOMPLETE");
      await this.execute(tx, `insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,'catalog.product.deleted','product',$2,$3::jsonb)`, [actorAdminId,id,JSON.stringify({name:product.name,slug:product.slug,categoryId:product.categoryId})]);
      await this.execute(tx,"delete from variant_stock where variant_id in (select id from product_variants where product_id=$1)",[id]);
      await this.execute(tx,"delete from product_variants where product_id=$1",[id]);
      await this.execute(tx,"delete from products where id=$1 and deletion_state='deleting'",[id]);
    });
  }
  private async lockCategoriesForProductAssignment(executor: Pick<Database,"execute">, categoryIds: string[]): Promise<void> {
    const orderedIds = [...new Set(categoryIds.map((id) => id.toLowerCase()))].sort();
    if (orderedIds.length === 0) return;
    // Reassignment triggers update both rows. Locking in UUID order keeps
    // opposite-direction moves from taking those row locks in opposite order.
    await this.execute(executor, `select id from product_categories where id = any($1::uuid[]) order by id for no key update`, [orderedIds]);
  }
  async adminProductUpdate(id:string,b:Row,expectedRevision?:number,mcpActor?:McpWriteActor):Promise<Row> { if (mcpActor) assertMcpWriteScopes(mcpActor, "update_product_content"); requireUuid(id); try { return await this.mcpWriteTransaction(mcpActor, async(tx)=>{const c=(await this.execute(tx,`select id,category_id as "categoryId",slug,name,description,status,deletion_state as "deletionState",published_at as "publishedAt",archived_at as "archivedAt",revision from products where id=$1 for update`,[id]))[0]; if(!c) throw new NotFoundException(); if(c.deletionState !== "active") throw new ConflictException("PRODUCT_DELETION_IN_PROGRESS"); if(expectedRevision!==undefined&&Number(c.revision)!==expectedRevision) throw new ConflictException({code:"PRODUCT_REVISION_CONFLICT",currentRevision:Number(c.revision)}); const fields:string[]=[]; const values:unknown[]=[id]; const put=(column:string,value:unknown)=>{values.push(value);fields.push(`${column}=$${values.length}`);}; if(b.categoryId!==undefined) { const requestedCategoryId=requireUuid(b.categoryId).toLowerCase(); const currentCategoryId=String(c.categoryId).toLowerCase(); if (requestedCategoryId !== currentCategoryId) { await this.lockCategoriesForProductAssignment(tx, [currentCategoryId, requestedCategoryId]); put("category_id", await this.requireSubcategory(tx, requestedCategoryId)); } else put("category_id", c.categoryId); } if(b.slug!==undefined) put("slug",requiredSlug(b.slug,180)); if(b.name!==undefined) put("name",requiredText(b.name,240)); if(b.description!==undefined) put("description",optionalText(b.description)); if(fields.length) await this.execute(tx,`update products set ${fields.join(",")},updated_at=now() where id=$1`,values); const saved=(await this.execute(tx,`select id,category_id as "categoryId",slug,name,description,status,published_at as "publishedAt",archived_at as "archivedAt",revision from products where id=$1`,[id]))[0]!; if(mcpActor) await this.execute(tx,`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values(null,'mcp.catalog.product.updated','product',$1,$2::jsonb)`,[id,JSON.stringify({...mcpActorDetails(mcpActor,"update_product_content"),revision:Number(saved.revision)})]); await runMcpWriteTransactionHook(mcpActor, { kind: "drizzle", handle: tx }, saved); return saved; }); } catch(e) { return this.mapWriteError(e); } }
  async adminProductStatus(id:string,status:string,expectedRevision?:number,expectedStatus?:string,mcpActor?:McpWriteActor):Promise<Row> { if (mcpActor) assertMcpWriteScopes(mcpActor, "set_product_status"); requireUuid(id); if(typeof status!=="string"||!["draft","published","archived"].includes(status)) throw new BadRequestException(); try { return await this.mcpWriteTransaction(mcpActor, async(tx)=>{const c=(await this.execute(tx,`select id,category_id as "categoryId",slug,name,description,status,deletion_state as "deletionState",published_at as "publishedAt",archived_at as "archivedAt",revision from products where id=$1 for update`,[id]))[0]; if(!c) throw new NotFoundException(); if(c.deletionState !== "active") throw new ConflictException("PRODUCT_DELETION_IN_PROGRESS"); const prev=String(c.status); if(expectedRevision!==undefined&&Number(c.revision)!==expectedRevision||expectedStatus!==undefined&&prev!==expectedStatus) throw new ConflictException({code:"PRODUCT_REVISION_CONFLICT",currentRevision:Number(c.revision),currentStatus:prev}); if(prev===status) { const unchanged = {...c,unchanged:true}; await runMcpWriteTransactionHook(mcpActor, { kind: "drizzle", handle: tx }, unchanged); return unchanged; } const allowed=(prev==="draft"&&status==="published")||(prev==="published"&&status==="archived")||(prev==="archived"&&status==="draft"); if(!allowed) throw new ConflictException(); if(status==="published") { await this.requireSubcategory(tx,c.categoryId); if(mcpActor) { const media=(await this.execute(tx,"select 1 from product_media where product_id=$1 and storage_state='ready' limit 1",[id]))[0]; if(!media) throw new UnprocessableEntityException({code:"PRODUCT_IMAGE_REQUIRED",ownerAction:"Upload product images through Auray Admin before publishing."}); } } const x=(await this.execute(tx,`update products set status=$2,published_at=case when $2='published' then now() else published_at end,archived_at=case when $2='archived' then now() else null end,updated_at=now() where id=$1 returning id,category_id as "categoryId",slug,name,description,status,published_at as "publishedAt",archived_at as "archivedAt",revision`,[id,status]))[0]; if(!x) throw new ConflictException(); if(mcpActor) await this.execute(tx,`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values(null,'mcp.catalog.product.status_changed','product',$1,$2::jsonb)`,[id,JSON.stringify({...mcpActorDetails(mcpActor,"set_product_status"),from:prev,to:status,revision:Number(x.revision)})]); const saved = {...x,unchanged:false}; await runMcpWriteTransactionHook(mcpActor, { kind: "drizzle", handle: tx }, saved); return saved; }); } catch(e) { return this.mapWriteError(e); } }
  async adminVariants(productId:string):Promise<Row[]> { await this.adminProduct(productId); return this.rows(`select v.id,v.product_id as "productId",v.sku,v.size,v.color,v.color_code as "colorCode",v.price_kobo::text as "priceKobo",v.is_active as "isActive",coalesce(s.on_hand,0) as "onHand" from product_variants v left join variant_stock s on s.variant_id=v.id where v.product_id=$1 order by v.sku`,[productId]); }
  async adminVariantsPage(productId: string, limit: number, cursor?: string): Promise<{ data: Row[]; nextCursor: string | null }> {
    await this.adminProduct(productId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequestException({ code: "CATALOGUE_VARIANT_PAGE_INVALID" });
    const after = decodeVariantCursor(cursor, productId);
    const rows = await this.rows(`select v.id,v.product_id as "productId",v.sku,v.size,v.color,v.color_code as "colorCode",v.price_kobo::text as "priceKobo",v.is_active as "isActive",v.revision,coalesce(s.revision,1) as "stockRevision",coalesce(s.on_hand,0) as "onHand"
      from product_variants v left join variant_stock s on s.variant_id=v.id where v.product_id=$1 and ($2::text is null or v.sku>$2) order by v.sku limit $3`, [productId, after?.sku ?? null, limit + 1]);
    const more = rows.length > limit; const data = rows.slice(0, limit); const last = data.at(-1);
    return { data, nextCursor: more && last ? Buffer.from(JSON.stringify({ productId, sku: last.sku })).toString("base64url") : null };
  }
  async adminVariant(id:string):Promise<Row> { const x=await this.one(`select v.id,v.product_id as "productId",v.sku,v.size,v.color,v.color_code as "colorCode",v.price_kobo::text as "priceKobo",v.is_active as "isActive",v.revision,coalesce(s.revision,1) as "stockRevision",coalesce(s.on_hand,0) as "onHand" from product_variants v left join variant_stock s on s.variant_id=v.id where v.id=$1`,[id]); if(!x) throw new NotFoundException(); return {...x,revision:Number(x.revision),stockRevision:Number(x.stockRevision)}; }
  async adminVariantStock(id: string): Promise<{ onHand: number; reserved: number; available: number; revision: number }> {
    requireUuid(id);
    const row = await this.one(`select s.on_hand as "onHand",s.reserved,s.revision
      from product_variants v join variant_stock s on s.variant_id=v.id where v.id=$1`, [id]);
    if (!row) throw new NotFoundException();
    const onHand = Number(row.onHand);
    const reserved = Number(row.reserved);
    return { onHand, reserved, available: onHand - reserved, revision: Number(row.revision) };
  }
  async adminVariantCreate(productId:string,b:Row,expectedProductRevision?:number,mcpActor?:McpWriteActor):Promise<Row> { if (mcpActor) assertMcpWriteScopes(mcpActor, "create_variant"); requireUuid(productId); const price=money(b.priceKobo); try { return await this.mcpWriteTransaction(mcpActor, async(tx)=>{const p=(await this.execute(tx,"select id,deletion_state,revision from products where id=$1 for update",[productId]))[0]; if(!p) throw new NotFoundException(); if(p.deletion_state !== "active") throw new ConflictException("PRODUCT_DELETION_IN_PROGRESS"); if(expectedProductRevision!==undefined&&Number(p.revision)!==expectedProductRevision) throw new ConflictException({code:"PRODUCT_REVISION_CONFLICT",currentRevision:Number(p.revision)}); const v=(await this.execute(tx,`insert into product_variants(product_id,sku,size,color,color_code,price_kobo) values($1,$2,$3,$4,$5,$6) returning id,product_id as "productId",sku,size,color,color_code as "colorCode",price_kobo::text as "priceKobo",is_active as "isActive",revision`,[productId,requiredText(b.sku,100),requiredText(b.size,80),requiredText(b.color,100),optionalText(b.colorCode,16),price]))[0]!; await this.execute(tx,"insert into variant_stock(variant_id,on_hand,reserved) values($1,0,0)",[v.id]); if(mcpActor) await this.execute(tx,`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values(null,'mcp.catalog.variant.created','variant',$1,$2::jsonb)`,[v.id,JSON.stringify(mcpActorDetails(mcpActor,"create_variant"))]); const result = {...v,onHand:0}; await runMcpWriteTransactionHook(mcpActor, { kind: "drizzle", handle: tx }, result); return result; }); } catch(e){return this.mapVariantWriteError(e);} }
  async adminVariantUpdate(id:string,b:Row,expectedRevision?:number,mcpActor?:McpWriteActor):Promise<Row> {
    if (mcpActor) assertMcpWriteScopes(mcpActor, "update_variant_details");
    requireUuid(id);
    try { return await this.mcpWriteTransaction(mcpActor, async(tx)=>{
      const identity=(await this.execute(tx,"select product_id from product_variants where id=$1",[id]))[0];
      if(!identity) throw new NotFoundException();
      const product=(await this.execute(tx,"select deletion_state from products where id=$1 for update",[identity.product_id]))[0];
      if(!product) throw new NotFoundException();
      if(product.deletion_state !== "active") throw new ConflictException("PRODUCT_DELETION_IN_PROGRESS");
      const c=(await this.execute(tx,`select * from product_variants where id=$1 for update`,[id]))[0];
      if(!c) throw new NotFoundException();
      if(expectedRevision!==undefined&&Number(c.revision)!==expectedRevision) throw new ConflictException({code:"VARIANT_REVISION_CONFLICT",currentRevision:Number(c.revision)});
      const stock=(await this.execute(tx,`select on_hand,reserved from variant_stock where variant_id=$1 for update`,[id]))[0];
      if(!stock) {
        const activeReservation=await this.execute(tx,`select 1 from stock_reservations where variant_id=$1 and status='active' limit 1`,[id]);
        if(activeReservation.length) throw new ConflictException();
      }
      const reserved=Number(stock?.reserved??0); const currentOnHand=Number(stock?.on_hand??0);
      const onHand=b.onHand===undefined?currentOnHand:int4(b.onHand);
      if(onHand<0) throw new BadRequestException();
      if(onHand<reserved) throw new ConflictException();
      if(reserved>0&&["sku","size","color","colorCode","priceKobo","isActive"].some((key)=>b[key]!==undefined)) throw new ConflictException();
      const price=b.priceKobo===undefined?String(c.price_kobo):money(b.priceKobo);
      if(BigInt(price)>BigInt(SAFE_MAX)) throw new BadRequestException();
      const v=(await this.execute(tx,`update product_variants set sku=$2,size=$3,color=$4,color_code=$5,price_kobo=$6,is_active=$7,updated_at=now() where id=$1 returning id,product_id as "productId",sku,size,color,color_code as "colorCode",price_kobo::text as "priceKobo",is_active as "isActive",revision`,[id,b.sku===undefined?c.sku:requiredText(b.sku,100),b.size===undefined?c.size:requiredText(b.size,80),b.color===undefined?c.color:requiredText(b.color,100),b.colorCode===undefined?c.color_code:optionalText(b.colorCode,16),price,b.isActive===undefined?c.is_active:bool(b.isActive)]))[0]!;
      if(stock) await this.execute(tx,"update variant_stock set on_hand=$2,updated_at=now() where variant_id=$1",[id,onHand]);
      else await this.execute(tx,"insert into variant_stock(variant_id,on_hand,reserved) values($1,$2,0)",[id,onHand]);
      if(mcpActor) await this.execute(tx,`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values(null,'mcp.catalog.variant.updated','variant',$1,$2::jsonb)`,[id,JSON.stringify({...mcpActorDetails(mcpActor,"update_variant_details"),revision:Number(v.revision)})]);
      const result = {...v,onHand,revision:Number(v.revision)};
      await runMcpWriteTransactionHook(mcpActor, { kind: "drizzle", handle: tx }, result);
      return result;
    }); } catch(e){return this.mapVariantWriteError(e);} }
  async adjustVariantStock(id: string, onHand: number, expectedRevision: number, reason: string, actor: McpWriteActor): Promise<Row> {
    assertMcpWriteScopes(actor, "adjust_variant_stock");
    requireUuid(id);
    if (!Number.isInteger(onHand) || onHand < 0 || onHand > 2_147_483_647 || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || typeof reason !== "string" || !reason.trim() || reason.length > 500 || /\p{Cc}/u.test(reason)) throw new BadRequestException({ code: "STOCK_ADJUSTMENT_INVALID" });
    return this.mcpWriteTransaction(actor, async (tx) => {
      const identity = (await this.execute(tx, "select product_id from product_variants where id=$1", [id]))[0];
      if (!identity) throw new NotFoundException();
      const product = (await this.execute(tx, "select deletion_state from products where id=$1 for update", [identity.product_id]))[0];
      if (!product || product.deletion_state !== "active") throw new ConflictException({ code: "PRODUCT_UNAVAILABLE" });
      const variant = (await this.execute(tx, "select id from product_variants where id=$1 for update", [id]))[0];
      if (!variant) throw new NotFoundException();
      const current = (await this.execute(tx, "select on_hand as \"onHand\",reserved,revision from variant_stock where variant_id=$1 for update", [id]))[0];
      if (!current) throw new ConflictException({ code: "VARIANT_STOCK_NOT_INITIALIZED" });
      const currentRevision = Number(current.revision);
      const before = Number(current.onHand);
      const reserved = Number(current.reserved);
      if (currentRevision !== expectedRevision) throw new ConflictException({ code: "STOCK_REVISION_CONFLICT", currentRevision });
      if (onHand < reserved) throw new ConflictException({ code: "STOCK_BELOW_RESERVED" });
      const saved = (await this.execute(tx, "update variant_stock set on_hand=$2,updated_at=clock_timestamp() where variant_id=$1 returning on_hand as \"onHand\",reserved,revision", [id, onHand]))[0]!;
      await this.execute(tx, "insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values(null,'mcp.inventory.stock_adjusted','variant',$1,$2::jsonb)", [id, JSON.stringify({ ...mcpActorDetails(actor, "adjust_variant_stock"), reason: reason.trim(), expectedRevision, beforeOnHand: before, afterOnHand: Number(saved.onHand), reserved, revision: Number(saved.revision) })]);
      const result = { variantId: id, beforeOnHand: before, onHand: Number(saved.onHand), reserved: Number(saved.reserved), available: Number(saved.onHand) - Number(saved.reserved), revision: Number(saved.revision) };
      await runMcpWriteTransactionHook(actor, { kind: "drizzle", handle: tx }, result);
      return result;
    });
  }
  private mapVariantWriteError(e:unknown):never {
    if(postgresCode(e)==="23505") {
      const constraint=postgresConstraint(e);
      if(constraint==="product_variants_sku_unique") throw new ConflictException({code:"SKU_CONFLICT"});
      if(constraint==="product_variants_product_size_color_uq") throw new ConflictException({code:"VARIANT_OPTIONS_CONFLICT"});
      throw new ConflictException({code:"CATALOGUE_CONFLICT"});
    }
    return this.mapWriteError(e);
  }
  private mapWriteError(e:unknown,uniqueConflictMessage="A catalogue value already exists."):never { const code=postgresCode(e); if(code==="23505") throw new ConflictException(uniqueConflictMessage); if(code==="23503"||code==="22P02") throw new BadRequestException(); if(e instanceof BadRequestException||e instanceof NotFoundException||e instanceof ConflictException) throw e; throw e; }
}

function mcpActorDetails(actor: McpWriteActor, tool: string): Record<string, string> {
  assertMcpWriteScopes(actor, tool as McpWriteCapability);
  return { actorType: actor.kind, integrationId: actor.integrationId, clientId: actor.clientId, requestId: actor.requestId, tool, ...(actor.operationIdentity ? { operationIdentity: actor.operationIdentity } : {}) };
}

function requiredText(v:unknown,max:number):string { if(typeof v!=="string"||!v.trim()||v.length>max||v.includes("\0")) throw new BadRequestException(); return v.trim(); }
function optionalText(v:unknown,max=Number.MAX_SAFE_INTEGER):string|null { if(v===undefined||v===null) return null; if(typeof v!=="string"||v.length>max||v.includes("\0")) throw new BadRequestException(); return v; }
function integer(v:unknown):number { if(!Number.isSafeInteger(v)) throw new BadRequestException(); return v as number; }
function int4(v:unknown):number { const n=integer(v); if(n< -2_147_483_648||n>2_147_483_647) throw new BadRequestException(); return n; }
function bool(v:unknown):boolean { if(typeof v!=="boolean") throw new BadRequestException(); return v; }
function money(v:unknown):string { const n=integer(v); if(n<0) throw new BadRequestException(); return String(n); }
function requireUuid(v:unknown):string { if(typeof v!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)) throw new BadRequestException(); return v; }
function isSlug(value:string,max:number):boolean { return value.length<=max&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value); }
function requiredSlug(value:unknown,max:number):string { if(typeof value!=="string"||!isSlug(value,max)) throw new BadRequestException(); return value; }
function parseLimit(value:string):number { if(!/^(?:[1-9][0-9]{0,2})$/.test(value)) throw new BadRequestException(); return Number(value); }
function filterHash(value:unknown):string { return createHash("sha256").update(JSON.stringify(value)).digest().subarray(0,16).toString("base64url"); }
function bindSql(text:string,values:unknown[]):SQL {
  const result=sql.empty(); const pattern=/\$(\d+)/g; let previous=0; let match:RegExpExecArray|null;
  while((match=pattern.exec(text))!==null) {
    result.append(sql.raw(text.slice(previous,match.index)));
    const value=values[Number(match[1])-1];
    if(value===undefined) throw new Error("Catalogue SQL parameter is missing.");
    result.append(sql`${sql.param(value)}`); previous=match.index+match[0].length;
  }
  result.append(sql.raw(text.slice(previous)));
  return result;
}

function decodeCategoryCursor(value: string | undefined, parentId?: string): { sortOrder: number; slug: string } | undefined {
  if (value === undefined) return undefined;
  if (!value || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new BadRequestException({ code: "CATALOGUE_CURSOR_INVALID" });
  try {
    const raw = Buffer.from(value, "base64url");
    if (raw.toString("base64url") !== value) throw new Error();
    const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    const expectedKeys = parentId === undefined ? "slug,sortOrder" : "parentId,slug,sortOrder";
    if (Object.keys(parsed).sort().join(",") !== expectedKeys || (parentId !== undefined && parsed.parentId !== parentId) || !Number.isInteger(parsed.sortOrder) || Number(parsed.sortOrder) < -2_147_483_648 || Number(parsed.sortOrder) > 2_147_483_647 || typeof parsed.slug !== "string" || !isSlug(parsed.slug, 160)) throw new Error();
    return { sortOrder: parsed.sortOrder as number, slug: parsed.slug };
  } catch { throw new BadRequestException({ code: "CATALOGUE_CURSOR_INVALID" }); }
}

function decodeVariantCursor(value: string | undefined, productId: string): { sku: string } | undefined {
  if (value === undefined) return undefined;
  if (!value || value.length > VARIANT_CURSOR_MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(value)) throw new BadRequestException({ code: "CATALOGUE_VARIANT_CURSOR_INVALID" });
  try {
    const raw = Buffer.from(value, "base64url"); if (raw.toString("base64url") !== value) throw new Error();
    const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    if (Object.keys(parsed).sort().join(",") !== "productId,sku" || parsed.productId !== productId || typeof parsed.sku !== "string" || !parsed.sku || parsed.sku.length > 100 || parsed.sku.includes("\0")) throw new Error();
    return { sku: parsed.sku };
  } catch { throw new BadRequestException({ code: "CATALOGUE_VARIANT_CURSOR_INVALID" }); }
}
function postgresCode(error:unknown):unknown {
  const visited=new Set<object>(); let current:unknown=error;
  while(typeof current==="object"&&current!==null&&!visited.has(current)) {
    visited.add(current);
    if("code" in current&&typeof (current as {code?:unknown}).code==="string") return (current as {code:string}).code;
    current=(current as {cause?:unknown}).cause;
  }
  return undefined;
}
function postgresConstraint(error:unknown):string|undefined {
  const visited=new Set<object>(); let current:unknown=error;
  while(typeof current==="object"&&current!==null&&!visited.has(current)) {
    visited.add(current);
    if("constraint" in current&&typeof (current as {constraint?:unknown}).constraint==="string") return (current as {constraint:string}).constraint;
    current=(current as {cause?:unknown}).cause;
  }
  return undefined;
}
