import { adminError, adminJson, callAdminApi, isAdminApiResult, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

const periodKeys = new Set(["period","from","to"]);
const preset = new Set(["today","this_week","this_month","last_7_days","last_30_days"]);
function queryFor(request:Request, endpoint:"overview"|"trends"|"inventory"|"recent-orders") {
  const input=new URL(request.url).searchParams, allowed=endpoint==="overview"?[...periodKeys]:endpoint==="trends"?[...periodKeys,"grain"]: ["limit"];
  if([...input.keys()].some((key,i,keys)=>!allowed.includes(key)||input.getAll(key).length!==1||keys.indexOf(key)!==i)) return null;
  if(endpoint==="overview"||endpoint==="trends") {
    const p=input.get("period"), f=input.get("from"), t=input.get("to");
    if((input.has("period")&&!p)||(input.has("from")&&!f)||(input.has("to")&&!t)||(p&&(f||t))||Boolean(f)!==Boolean(t)||(p&&!preset.has(p))||(f&&!date(f!))||(t&&!date(t!))) return null;
    if(f&&t) { const a=Date.parse(`${f}T00:00:00Z`),b=Date.parse(`${t}T00:00:00Z`); if(b<a||(b-a)/86_400_000+1>366)return null; }
    const grain=input.get("grain"); if((input.has("grain")&&!grain)||(grain&&!new Set(["day","week","month"]).has(grain)))return null;
  } else { const limit=input.get("limit"); if((input.has("limit")&&!limit)||(limit&&!/^(?:[1-9]|10)$/.test(limit)))return null; }
  return input;
}
function date(x:string) { return /^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(`${x}T00:00:00Z`))&&new Date(`${x}T00:00:00Z`).toISOString().slice(0,10)===x; }
export async function analyticsRoute(request:Request,endpoint:"overview"|"trends"|"inventory"|"recent-orders",deps:AdminBffDependencies={}):Promise<Response> {
  if(request.method!=="GET")return adminError(405,"METHOD_NOT_ALLOWED");
  const query=queryFor(request,endpoint); if(!query)return adminError(422,"VALIDATION_FAILED","The analytics query is invalid.");
  const suffix=query.size?`?${query.toString()}`:"";
  const result=await callAdminApi(request,`/v1/admin/analytics/${endpoint}${suffix}`,"GET","session",undefined,deps);
  if(!isAdminApiResult(result))return result;
  return refreshAdminSessionCookies(adminJson(result.payload,result.status),request,result.status);
}
