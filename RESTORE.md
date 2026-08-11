# Restoring lmhstech.com

The site is paused. `public/` serves a neutral under-construction page; the real
site sits untouched in `site-backup/`.

## Restore

```sh
# 1. Put the site back at the repo root
git mv site-backup/* .
rmdir site-backup

# 2. Point the assets directory at the root again
#    In wrangler.jsonc: "directory": "./public"  ->  "./"
#    and drop "not_found_handling", or set it to "404-page".

# 3. Ship it
npx wrangler deploy
```

## Or just revert the pause commit

```sh
git revert <pause-commit-sha>
npx wrangler deploy
```

## Or roll back on Cloudflare without touching git

The last pre-pause version of the `lmhstech` Worker:

```sh
npx wrangler rollback 2412bac1-5dd2-41ee-bd6e-13c1af0ce2f7 --name lmhstech
```

Every worker's pre-pause version ID is recorded in
`~/lmhstech-backup-2026-08-11/deploy-state/live-versions.txt`.

## Full off-repo backup

`~/lmhstech-backup-2026-08-11/` holds mirrors of every org repo, local working
copies, SQL exports of all four D1 databases, and the live Worker scripts as
they stood at the pause.
