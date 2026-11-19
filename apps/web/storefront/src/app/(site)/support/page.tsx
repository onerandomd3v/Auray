import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "../../../components/layout/page-header";
import { api } from "../../../lib/api";

export const metadata: Metadata = { title: "Support" };

/** Support page. Contact channels come only from owner-managed store info (COD-432). */
export default async function SupportPage() {
  const store = await api()
    .getStoreInfo()
    .catch(() => null);
  const channels = [
    store?.supportEmail ? { label: "Email", value: store.supportEmail, href: `mailto:${store.supportEmail}` } : null,
    store?.supportPhone ? { label: "Phone", value: store.supportPhone, href: `tel:${store.supportPhone.replace(/\s/g, "")}` } : null,
    store?.whatsapp ? { label: "WhatsApp", value: store.whatsapp, href: `https://wa.me/${store.whatsapp.replace(/\D/g, "")}` } : null,
  ].filter((c): c is { label: string; value: string; href: string } => c !== null);

  return (
    <div className="mx-auto max-w-page px-4 pb-24 sm:px-6 lg:px-10">
      <PageHeader
        eyebrow="Help"
        title="Support"
        description="Questions about an order, delivery, returns or exchanges? Contact us and we'll help."
      />
      <div className="grid gap-12 lg:grid-cols-2">
        <section aria-labelledby="contact-title" className="flex flex-col gap-4">
          <h2 id="contact-title" className="font-display text-title text-text">
            Contact us
          </h2>
          {channels.length ? (
            <dl className="flex flex-col divide-y divide-border border-y border-border">
              {channels.map((c) => (
                <div key={c.label} className="flex flex-wrap justify-between gap-2 py-4">
                  <dt className="eyebrow text-text-muted">{c.label}</dt>
                  <dd>
                    <a href={c.href} className="link-static inline-flex min-h-6 items-center text-body text-text">
                      {c.value}
                    </a>
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-body text-text-muted">Our support contact details will be published here shortly.</p>
          )}
          {store?.supportHours ? <p className="text-small text-text-muted">{store.supportHours}</p> : null}
        </section>
        <section aria-labelledby="returns-title" className="flex flex-col gap-4">
          <h2 id="returns-title" className="font-display text-title text-text">
            Returns, exchanges and refunds
          </h2>
          <p className="text-body text-text-muted">
            Contact us using the details on this page with your order reference. We&apos;ll review your request under our{" "}
            <Link href="/policies" className="text-text underline underline-offset-4">
              Business Policies
            </Link>{" "}
            and let you know the next steps. Your statutory consumer rights are not affected.
          </p>
        </section>
      </div>
    </div>
  );
}
