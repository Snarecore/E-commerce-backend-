# Legacy SQL bootstrap scripts

These hand-written scripts predate the TypeORM migrations and are kept only for reference
and for restoring very old databases.

**The single source of truth for the schema is `src/database/migrations/` (TypeORM).**
Never change the schema here; generate a TypeORM migration instead:

```bash
pnpm migration:generate src/database/migrations/<Name>
pnpm migration:run
```
