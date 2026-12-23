"use client";

import { useState } from "react";
import { Button } from "../components/button";
import { Alert } from "../components/feedback";
import { TextareaField } from "../components/form-field";
import { createEmptyPolicyBundle, parsePolicyBundleDraft, policyDocuments, serializePolicyBundleDraft } from "./bundle";

export function PolicyBundleEditor({ content, onChange, disabled }: { content: string; onChange(value: string): void; disabled: boolean }) {
  const [selectedSlug, setSelectedSlug] = useState<string>(policyDocuments[0].slug);
  const bundle = parsePolicyBundleDraft(content);
  if (!bundle) {
    return <div className="flex flex-col gap-4">
      <Alert title="This draft uses the retired single-policy format">
        Published legacy versions remain in history, and this draft is preserved until you choose to replace it. New publication requires all five documents.
      </Alert>
      {content ? <details className="border border-border p-3"><summary className="cursor-pointer text-small">View preserved legacy draft text</summary><pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words text-caption">{content}</pre></details> : null}
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => onChange(serializePolicyBundleDraft(createEmptyPolicyBundle()))}>
        Start a five-document draft
      </Button>
    </div>;
  }

  const selected = bundle.documents.find(({ slug }) => slug === selectedSlug) ?? bundle.documents[0]!;
  return <div className="flex min-w-0 flex-col gap-4">
    <p className="mb-0 text-caption text-text-muted">Edit each approved document separately. Save and preview the complete five-document bundle before publication.</p>
    <div role="tablist" aria-label="Policy documents" className="flex flex-wrap gap-2 border-b border-border pb-3">
      {policyDocuments.map((document) => {
        const entry = bundle.documents.find(({ slug }) => slug === document.slug)!;
        const complete = Boolean(entry.content.trim());
        return <button key={document.slug} role="tab" type="button" aria-selected={selected.slug === document.slug} aria-controls={`policy-panel-${document.slug}`} id={`policy-tab-${document.slug}`} disabled={disabled} onClick={() => setSelectedSlug(document.slug)} className={`min-h-11 border px-3 text-small ${selected.slug === document.slug ? "border-olive bg-olive text-ivory" : "border-border bg-surface-raised text-text"}`}>
          {document.title}{complete ? "" : " · Incomplete"}
        </button>;
      })}
    </div>
    <section role="tabpanel" id={`policy-panel-${selected.slug}`} aria-labelledby={`policy-tab-${selected.slug}`}>
      <p className="mb-3 text-caption text-text-muted">{policyDocuments.find(({ slug }) => slug === selected.slug)?.description}</p>
      <TextareaField
        id={`policy-document-${selected.slug}`}
        label={`${policyDocuments.find(({ slug }) => slug === selected.slug)?.title} (Markdown)`}
        hint="Paste or edit the approved Markdown text. Raw HTML is never executed."
        value={selected.content}
        onChange={(event) => onChange(serializePolicyBundleDraft({
          ...bundle,
          documents: bundle.documents.map((document) => document.slug === selected.slug ? { ...document, content: event.target.value } : document),
        }))}
        disabled={disabled}
        rows={18}
        maxLength={100_000}
        spellCheck
      />
      <p className="mt-1 text-right text-caption text-text-muted" aria-live="polite">{selected.content.length.toLocaleString()} / 100,000 characters</p>
    </section>
  </div>;
}
