import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from "@nestjs/common";

export const CATALOGUE_OWNER_AUTHORIZER = Symbol("CATALOGUE_OWNER_AUTHORIZER");
export interface CatalogueOwnerPrincipal { ownerId: number }
const verifiedPrincipals = new WeakMap<object,CatalogueOwnerPrincipal>();

/** Returns only the principal already verified by the injected auth provider and guard. */
export function getCatalogueOwnerPrincipal(request:object):CatalogueOwnerPrincipal|undefined { return verifiedPrincipals.get(request); }

/** COD-385 integration seam. Implementations must verify the session, MFA, owner privilege and CSRF/origin. */
export interface CatalogueOwnerAuthorizer {
  authorize(request: unknown): Promise<CatalogueOwnerPrincipal|null>;
}

/** Production stays closed until COD-385 supplies a verified principal implementation. */
@Injectable()
export class DenyCatalogueOwnerAuthorizer implements CatalogueOwnerAuthorizer {
  async authorize(): Promise<CatalogueOwnerPrincipal|null> { return null; }
}

@Injectable()
export class CatalogueOwnerGuard implements CanActivate {
  constructor(@Inject(CATALOGUE_OWNER_AUTHORIZER) private readonly authorizer: CatalogueOwnerAuthorizer) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request=context.switchToHttp().getRequest<unknown>();
    const principal=await this.authorizer.authorize(request);
    if(!principal||principal.ownerId!==1) throw new UnauthorizedException();
    if(typeof request!=="object"||request===null) throw new UnauthorizedException();
    verifiedPrincipals.set(request,principal);
    return true;
  }
}
