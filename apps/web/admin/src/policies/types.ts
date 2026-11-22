export type PolicyDraft = Readonly<{
  content: string;
  revision: number;
  updatedAt: string;
  updatedBy: number | null;
}>;

export type PublishedPolicy = Readonly<{
  versionId: string;
  version: number;
  publishedAt: string;
  content: string;
}>;

export type PolicyAdapter = Readonly<{
  getDraft(): Promise<PolicyDraft | null>;
  getDraftPreview(): Promise<PolicyDraft>;
  saveDraft(content: string, expectedRevision: number | null): Promise<PolicyDraft>;
  getCurrent(): Promise<PublishedPolicy | null>;
  publish(input: Readonly<{ expectedRevision: number; expectedActiveVersionId: string | null; confirm: true }>): Promise<PublishedPolicy>;
  listHistory(beforeVersion?: number): Promise<readonly PublishedPolicy[]>;
  getVersion(versionId: string): Promise<PublishedPolicy>;
}>;
