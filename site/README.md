# The website

The source of mission-cockpit.ai: three static pages, no build, no packages. `public/` is exactly what goes online. `infra/` describes the hosting on AWS.

**It must not track anyone.** No analytics, cookies, storage, forms, or files from other sites. The security headers block them, and `tests/site.test.js` fails on them.

## Edit

- Colours, sizes and spacing live in `public/tokens.css`, everything else about the look in `public/site.css`.
- Local addresses start with `/`, because the 404 page is served at any depth.
- Browsers keep fonts and pictures for 30 days. To change one, give it a new file name.
- Every claim has to match the main README. A test compares the install command.
- Screens and components are listed in [docs/ui-map.md](../docs/ui-map.md#website). Update it in the same commit.

## Preview

From the repo root, then open http://localhost:8080:

```
npx --yes http-server site/public -p 8080
```

## Publish

Needs the AWS CLI v2, signed in to the site's account, not as root. Merge to `main` first, then from the repo root:

```
node site/infra/deploy.mjs publish --dry-run
node site/infra/deploy.mjs publish
node site/infra/deploy.mjs verify
```

To change the hosting itself, edit `infra/template.yaml`, run `node site/infra/deploy.mjs plan`, read the change set, then run `apply`.

Never turn on CloudFront, S3 or Route 53 query logs: they would make the privacy page untrue.

## Undo

- **A bad publish:** `git revert` the change, then publish again.
- **A bad hosting change:** CloudFormation rolls back by itself. If it doesn't, `apply` the previous `template.yaml`.
