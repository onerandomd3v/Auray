export type PolicyOperationKind = "save" | "publish" | "refresh";

export type PolicyOperationLease = Readonly<{
  kind: PolicyOperationKind;
  id: symbol;
}>;

/** One synchronous gate shared by policy writes and workspace refreshes. */
export function createPolicyOperationGuard() {
  let active: PolicyOperationLease | null = null;

  return {
    begin(kind: PolicyOperationKind): PolicyOperationLease | null {
      if (active) return null;
      active = { kind, id: Symbol(kind) };
      return active;
    },
    finish(lease: PolicyOperationLease): boolean {
      if (active?.id !== lease.id) return false;
      active = null;
      return true;
    },
    current(): PolicyOperationLease | null {
      return active;
    },
  };
}
