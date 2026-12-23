"use client";

import { useRef } from "react";
import { Button } from "../components/button";
import { Alert } from "../components/feedback";
import { TextareaField } from "../components/form-field";
import { PolicyMarkdownPreview } from "./policy-markdown-preview";
import { createEmptyPolicyBundle, parsePolicyBundleDraft, policyDocuments, serializePolicyBundleDraft, type PolicyDocumentSlug } from "./bundle";

type PolicyBundleEditorProps = {
  content: string;
  savedContent: string | null;
  savedLabel?: string;
  selectedSlug: PolicyDocumentSlug;
  mode: "edit" | "preview";
  onChange(value: string): void;
  onSelectedSlugChange(slug: PolicyDocumentSlug): void;
  disabled: boolean;
};

export function PolicyBundleEditor({ content, savedContent, savedLabel = "Draft saved", selectedSlug, mode, onChange, onSelectedSlugChange, disabled }: PolicyBundleEditorProps) {
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const bundle = parsePolicyBundleDraft(content);
  if (!bundle) {
    return <div className="grid gap-4">
      {content.trim() ? <Alert title="This draft cannot be edited in the current format">Start a new five-document draft to continue. The saved draft text is not displayed.</Alert> : null}
      <Button type="button" variant="secondary" className="justify-self-start" disabled={disabled} onClick={() => onChange(serializePolicyBundleDraft(createEmptyPolicyBundle()))}>
        Start a five-document draft
      </Button>
    </div>;
  }

  const selected = bundle.documents.find(({ slug }) => slug === selectedSlug) ?? bundle.documents[0]!;
  const savedBundle = savedContent ? parsePolicyBundleDraft(savedContent) : null;
  return <div className="grid gap-6 lg:grid-cols-[minmax(13rem,0.8fr)_minmax(0,2fr)] lg:gap-10">
    <nav aria-label="Policy documents" className="min-w-0">
      <h2 className="mb-3 mt-0 text-body-lg">Policies in this collection</h2>
      <div role="tablist" aria-label="Select a policy" aria-orientation="vertical" className="grid border-y border-border">
        {policyDocuments.map((document, index) => {
          const entry = bundle.documents.find(({ slug }) => slug === document.slug)!;
          const complete = Boolean(entry.content.trim());
          const isSelected = selected.slug === document.slug;
          const savedEntry = savedBundle?.documents.find(({ slug }) => slug === document.slug);
          const status = complete ? (savedEntry?.content === entry.content ? savedLabel : "Edited") : "Needs text";
          return <button
            key={document.slug}
            ref={(element) => { if (element) tabRefs.current.set(document.slug, element); else tabRefs.current.delete(document.slug); }}
            role="tab"
            type="button"
            aria-selected={isSelected}
            aria-controls={`policy-panel-${document.slug}`}
            id={`policy-tab-${document.slug}`}
            aria-label={`${document.title}, ${status}`}
            tabIndex={isSelected ? 0 : -1}
            disabled={disabled}
            onClick={() => onSelectedSlugChange(document.slug)}
            onKeyDown={(event) => {
              const nextIndex = event.key === "ArrowDown" ? (index + 1) % policyDocuments.length
                : event.key === "ArrowUp" ? (index + policyDocuments.length - 1) % policyDocuments.length
                : event.key === "Home" ? 0
                : event.key === "End" ? policyDocuments.length - 1
                : -1;
              if (nextIndex < 0) return;
              event.preventDefault();
              const next = policyDocuments[nextIndex]!;
              onSelectedSlugChange(next.slug);
              tabRefs.current.get(next.slug)?.focus();
            }}
            className={`flex min-h-14 items-center justify-between gap-3 border-b border-border px-3 py-3 text-left last:border-b-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text ${isSelected ? "bg-surface-sunken text-text" : "bg-surface-raised text-text-muted hover:text-text"}`}
          >
            <span className="font-medium">{document.title}</span>
            <span className="shrink-0 text-caption">{status}</span>
          </button>;
        })}
      </div>
    </nav>

    <section role="tabpanel" id={`policy-panel-${selected.slug}`} aria-labelledby={`policy-tab-${selected.slug}`} className="min-w-0 border-t border-border pt-5 lg:border-t-0 lg:pt-0">
      <div className="mb-5 border-b border-border pb-4">
        <h2 className="m-0 font-display text-title font-normal">{policyDocuments.find(({ slug }) => slug === selected.slug)?.title}</h2>
        <p className="mb-0 mt-2 max-w-prose text-small text-text-muted">{policyDocuments.find(({ slug }) => slug === selected.slug)?.description}</p>
      </div>
      {mode === "edit" ? <TextareaField
        id={`policy-document-${selected.slug}`}
        label={`${policyDocuments.find(({ slug }) => slug === selected.slug)?.title ?? "Policy"} content`}
        hint="Use the approved wording for this policy. The five documents are published together."
        value={selected.content}
        onChange={(event) => onChange(serializePolicyBundleDraft({
          ...bundle,
          documents: bundle.documents.map((document) => document.slug === selected.slug ? { ...document, content: event.target.value } : document),
        }))}
        disabled={disabled || mode !== "edit"}
        rows={24}
        maxLength={100_000}
        spellCheck
      /> : selected.content.trim() ? <div className="max-h-[min(68vh,52rem)] overflow-y-auto border border-border bg-surface-raised p-5 sm:p-8" aria-label={`${policyDocuments.find(({ slug }) => slug === selected.slug)?.title} preview`}>
        <PolicyMarkdownPreview content={selected.content} skipDocumentTitle />
      </div> : <p className="m-0 border-y border-border py-8 text-small text-text-muted">Add this policy’s approved text to preview it.</p>}
    </section>
  </div>;
}
