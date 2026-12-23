"use client";

import { useRef, useState } from "react";
import { Button } from "../components/button";
import { Alert } from "../components/feedback";
import { TextareaField } from "../components/form-field";
import { createEmptyPolicyBundle, parsePolicyBundleDraft, policyDocuments, serializePolicyBundleDraft } from "./bundle";

export function PolicyBundleEditor({ content, onChange, disabled }: { content: string; onChange(value: string): void; disabled: boolean }) {
  const [selectedSlug, setSelectedSlug] = useState<string>(policyDocuments[0].slug);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const bundle = parsePolicyBundleDraft(content);
  if (!bundle) {
    return <div className="flex flex-col gap-4">
      {content.trim() ? <Alert title="This draft cannot be edited in the current format">Start a new five-document draft to continue. The saved draft text is not displayed.</Alert> : null}
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => onChange(serializePolicyBundleDraft(createEmptyPolicyBundle()))}>
        Start a five-document draft
      </Button>
    </div>;
  }

  const selected = bundle.documents.find(({ slug }) => slug === selectedSlug) ?? bundle.documents[0]!;
  return <div className="flex min-w-0 flex-col gap-4">
    <p className="mb-0 text-caption text-text-muted">Edit each approved document separately. Save and preview the complete five-document bundle before publication.</p>
    <div role="tablist" aria-label="Policy documents" className="flex flex-wrap gap-2 border-b border-border pb-3">
      {policyDocuments.map((document, index) => {
        const entry = bundle.documents.find(({ slug }) => slug === document.slug)!;
        const complete = Boolean(entry.content.trim());
        const isSelected = selected.slug === document.slug;
        return <button
          key={document.slug}
          ref={(element) => { if (element) tabRefs.current.set(document.slug, element); else tabRefs.current.delete(document.slug); }}
          role="tab"
          type="button"
          aria-selected={isSelected}
          aria-controls={`policy-panel-${document.slug}`}
          id={`policy-tab-${document.slug}`}
          tabIndex={isSelected ? 0 : -1}
          disabled={disabled}
          onClick={() => setSelectedSlug(document.slug)}
          onKeyDown={(event) => {
            const nextIndex = event.key === "ArrowRight" ? (index + 1) % policyDocuments.length
              : event.key === "ArrowLeft" ? (index + policyDocuments.length - 1) % policyDocuments.length
              : event.key === "Home" ? 0
              : event.key === "End" ? policyDocuments.length - 1
              : -1;
            if (nextIndex < 0) return;
            event.preventDefault();
            const next = policyDocuments[nextIndex]!;
            setSelectedSlug(next.slug);
            tabRefs.current.get(next.slug)?.focus();
          }}
          className={`min-h-11 border px-3 text-small ${isSelected ? "border-olive bg-olive text-ivory" : "border-border bg-surface-raised text-text"}`}
        >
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
