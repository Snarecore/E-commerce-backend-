# Policy pages

The public storefront path is the stable slug. GET /api/v1/policies/{slug} returns a data object with slug, title and description, or null for an unpublished page. POST to the same path requires an administrator with policy:update and accepts title and description. Saving publishes immediately. The admin bookmark /exchange-policy edits refund-return-policy.

## Release

1. Back up the target database and pause policy edits. Check pending migrations before running `pnpm migration:run` from Cloth-backend. This command applies all pending migrations.
2. Review the migrated titles and content before switching traffic. Run the query below and confirm all three core policies with the store owner. The migration keeps the most recent recognized non-placeholder content per slug. Unknown titles in numbered tables stay in the source tables for manual review. A rerun preserves edits in policy_pages.
3. Deploy backend, admin and storefront together. Old numbered API paths are retired. In Admin → Policy, publish any missing approved pages. Do not run the sample footer seed to migrate live content.
4. Check the public routes /privacy-policy, /refund-return-policy and /terms-conditions against the editor, then check the old /exchange-policy redirect. FAQ is managed separately.

```sql
SELECT slug, title, CHAR_LENGTH(description) AS body_length
FROM policy_pages ORDER BY slug;
```

## Rollback

Revert the three application releases together. Source tables remain intact and down() intentionally retains policy_pages. Edits after the switch exist only in policy_pages. Reconcile them with the previous store before reopening edits.
