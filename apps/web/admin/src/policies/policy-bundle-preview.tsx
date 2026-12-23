import { parsePolicyBundleDraft, policyDocuments } from "./bundle";
import { PolicyMarkdownPreview } from "./policy-markdown-preview";

export function PolicyBundlePreview({ content }: { content: string }) {
  const bundle = parsePolicyBundleDraft(content);
  if (!bundle || bundle.documents.some(({ content: documentContent }) => !documentContent.trim()))
    return <p role="status" className="text-small text-text-muted">A complete five-document policy collection is required for preview.</p>;
  return <div className="flex flex-col gap-8">
    {policyDocuments.map((metadata) => {
      const document = bundle.documents.find(({ slug }) => slug === metadata.slug)!;
      return <section key={document.slug} aria-labelledby={`preview-${document.slug}`}>
        <h3 id={`preview-${document.slug}`} className="mb-3 mt-0 border-b border-border pb-2 font-display text-title font-normal">{metadata.title}</h3>
        <PolicyMarkdownPreview content={document.content} skipDocumentTitle />
      </section>;
    })}
  </div>;
}
