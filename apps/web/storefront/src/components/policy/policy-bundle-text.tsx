import { POLICY_DOCUMENTS, parsePolicyBundle } from "../../lib/policy/bundle";
import { PolicyText } from "./policy-text";

/** Display every section of the exact accepted database snapshot, with a legacy single-copy fallback. */
export function PolicyBundleText({ content, headingOffset = 2 }: { content: string; headingOffset?: number }) {
  const bundle = parsePolicyBundle(content);
  if (!bundle) return <PolicyText content={content} headingOffset={headingOffset} />;
  return <div className="flex flex-col gap-8">
    {POLICY_DOCUMENTS.map((metadata) => {
      const document = bundle.documents.find(({ slug }) => slug === metadata.slug)!;
      return <section key={document.slug} aria-labelledby={`accepted-policy-${document.slug}`}>
        <h3 id={`accepted-policy-${document.slug}`} className="font-display text-title text-text">{metadata.title}</h3>
        <PolicyText content={document.content} headingOffset={headingOffset} />
      </section>;
    })}
  </div>;
}
