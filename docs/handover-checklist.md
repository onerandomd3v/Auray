# Auray owner handover — COD-417

**Status:** Template for owner walkthrough, release transition, and post-launch support. Do not treat unchecked rows as accepted or delivered.

## Access and ownership

- [ ] Confirm client ownership/control of registered domain, Cloudflare zone, VPS, Bachs merchant account, SendByte domain/account and R2 media storage.
- [ ] Verify production DNS, TLS, firewall and private network boundaries with the owner/operator.
- [ ] Transfer appropriate owner/admin access through a private channel and validate access without sharing passwords, MFA recovery codes, API keys or session tokens in tickets.
- [ ] Record the authorized operators, key rotation/custody, emergency access procedure, and immediate credential revocation requirements.
- [ ] Provide the source repository/release tag, deployment topology, migration procedure, backups, restore instructions and rollback steps. Confirm handover and final payment conditions in the signed agreement.

## Owner training

- [ ] Run the [admin owner guide](admin-owner-guide.md) walkthrough on an approved environment; record date, attendee, build and outcome.
- [ ] Demonstrate catalogue/category creation, image uploads, variant stock, publishing and out-of-stock behavior.
- [ ] Demonstrate order search, verified product-payment state, separate manual delivery quote/payment observations and fulfilment states.
- [ ] Demonstrate policy draft/preview/publish and business support settings.
- [ ] Demonstrate MFA, logout/session expiry, refund review/approval, and the escalation route for ambiguous payments and guest receipt recovery.
- [ ] Confirm that the owner understands delivery fees are collected **outside** the website and that a redirect is **not** payment confirmation.

## Operations

- [ ] Provide live service health checks, logs and alerts; test who receives critical events.
- [ ] Document Bachs payment/reconciliation and SendByte outbox dispatch schedules, failure handling and supported provider contacts.
- [ ] Show encrypted off-server backup destination, retention, restoration evidence, RPO/RTO and rollback responsibility, without sharing private recovery keys.
- [ ] Record production deployment artifacts and non-sensitive final acceptance evidence in [release acceptance](release-acceptance.md).

## Known limitations and support

- [ ] Record any incomplete feature, external provider limitation, work-around or owner-accepted noncritical exception; identify an owner and follow-up issue.
- [ ] Identify named technical and business contacts and their approved support channels.
- [ ] Confirm launch date and start/end dates for the agreed **30-day post-launch bug-fix support**.
- [ ] Explain support scope: defects in delivered functionality versus new features/changes, using the signed agreement to resolve ambiguity.
- [ ] Agree severity/escalation, bug reporting format (time, app, steps, expected/actual outcome, sanitized screenshots), and how fixes will be deployed.
- [ ] Obtain explicit owner approval of delivered scope, release version, documented limitations and handover.

## Handover record

| Item | Entry |
| --- | --- |
| Final release commit/image tags | Pending |
| Client acceptance and sign-off reference | Pending |
| Owner walkthrough date and attendees | Pending |
| Credential/access transfer confirmation (no secrets) | Pending |
| Operations/support contacts | Pending |
| Known limitations and approved exceptions | Pending |
| Actual launch date | Pending |
| 30-day support window and support channel | Pending |
| Final handover approval | Pending |
