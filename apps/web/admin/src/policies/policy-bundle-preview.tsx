import { parsePolicyBundleDraft, policyDocuments } from "./bundle";
import { PolicyMarkdownPreview } from "./policy-markdown-preview";

export function PolicyBundlePreview({ content }: { content: string }) {
  const bundle = parsePolicyBundleDraft(content);
  if (!bundle) return <div><p className="mb-4 eyebrow text-text-muted">Legacy single-document version</p><PolicyMarkdownPreview content={content} /></div>;
  return <div className="flex flex-col gap-8">
    {policyDocuments.map((metadata) => {
      const document = bundle.documents.find(({ slug }) => slug === metadata.slug)!;
      return <section key={document.slug} aria-labelledby={`preview-${document.slug}`}>
        <h3 id={`preview-${document.slug}`} className="mb-3 mt-0 border-b border-border pb-2 font-display text-title font-normal">{metadata.title}</h3>
        <PolicyMarkdownPreview content={document.content} />
      </section>;
    })}
  </div>;
}
