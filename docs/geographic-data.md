# Geographic reference data

`@auray/geography` pins `iso-3166@4.4.0` and exposes ISO 3166-1 assigned countries and ISO 3166-2 subdivisions. The upstream MIT-licensed package compiles its snapshot from Wikipedia-derived source material. This dataset is a selection aid. It does not verify postal addresses, prove deliverability, or determine delivery coverage.

The country entry point contains only the 249 assigned ISO alpha-2 country records. The separate subdivision entry point contains 5,070 subdivision records. Storefront client code imports only the country entry point. A same-origin, statically generated route returns only one selected country's subdivisions. The complete subdivision table stays out of the browser bundle.

Checkout keeps the current address contract. Country is stored as its two-letter code. A selected subdivision is sent as a human-readable name. The API canonicalizes recognized subdivision codes and names for new orders, while retaining unrecognized customer-entered text. Existing order snapshots are not rewritten. An empty subdivision value is accepted only for assigned countries without ISO subdivision records. The address JSON shape and database schema are unchanged.

Subdivision records may be nested. The lookup retains parent codes and returns all records scoped to the selected country. Selectors show nested entries with their parent code where the hierarchy is not direct. Manual region entry remains available for incomplete or unsuitable reference data.

## Updating the snapshot

1. Review the upstream [`iso-3166` project](https://github.com/wooorm/iso-3166) and release notes. Confirm the package license, publication status, source provenance, runtime dependency list and supported Node version.
2. Update the exact `iso-3166` version in `packages/geography/package.json`, then run `pnpm install` to update `pnpm-lock.yaml`.
3. Review the data diff and verify assigned country/subdivision counts, all 37 Nigerian entries, `NG-LA`, `NG-FC`, country aliases, subdivision parent links, country-without-subdivisions handling and unknown/manual fallback.
4. Run the geography, API and Storefront test suites and inspect the production Storefront build output to confirm global subdivision data remains server-side.
5. Update the recorded version, counts and this procedure after the change. Never apply a package refresh by rewriting saved order snapshots.

Delivery timing remains an API business rule separate from the dataset. Paid Nigerian orders receive the supported Lagos or elsewhere-in-Nigeria estimate when their subdivision is recognized. Other assigned countries, including Iceland, receive the international estimate. Unknown or ambiguous destinations retain the support fallback, and unpaid orders receive no estimate.
