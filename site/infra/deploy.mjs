#!/usr/bin/env node
// Puts the site on AWS. Needs Node 18+ and the AWS CLI v2, signed in. No packages.
//
//   node deploy.mjs plan [--zone Z123]     show what would change on AWS, change nothing
//   node deploy.mjs apply [--zone Z123]    create or update the AWS stack
//   node deploy.mjs publish [--dry-run]    upload the site and refresh CloudFront
//   node deploy.mjs verify [--url https://...]   check the live site
//
// Set AWS_PROFILE to choose the account. --zone sticks once set: later runs keep the stack's value.
import { execFileSync } from 'node:child_process';
import { resolveMx } from 'node:dns/promises';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = process.env.SITE_DIR || join(HERE, '..', 'public');
const STACK = process.env.STACK_NAME || 'mission-cockpit-site';
const REGION = ['--region', 'us-east-1'];

const [command, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i < 0 ? undefined : rest[i + 1]; };

const aws = (...args) => execFileSync('aws', args, { stdio: 'inherit' });
const ask = (...args) => JSON.parse(execFileSync('aws', [...args, '--output', 'json'], { encoding: 'utf8' }));

// Types are explicit because the AWS CLI guesses from the Windows registry, and a wrong guess
// plus "nosniff" stops the browser from loading the file.
const HOUR = 'public, max-age=3600';
const DAY30 = 'public, max-age=2592000';
const FRESH = 'public, max-age=0, must-revalidate';
const KINDS = {
  '.woff2': ['font/woff2', DAY30],
  '.webp': ['image/webp', DAY30],
  '.png': ['image/png', DAY30],
  '.txt': ['text/plain; charset=utf-8', HOUR],
  '.xml': ['application/xml', HOUR],
  '.css': ['text/css; charset=utf-8', FRESH],
  '.js': ['text/javascript; charset=utf-8', FRESH],
  '.html': ['text/html; charset=utf-8', FRESH], // last, so a page never points at a file that isn't up yet
};

function files(dir, base = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
    f.isDirectory() ? files(join(dir, f.name), `${base}${f.name}/`) : [`${base}${f.name}`]);
}

function stack() {
  const { Outputs = [] } = ask('cloudformation', 'describe-stacks', '--stack-name', STACK, ...REGION).Stacks[0];
  return Object.fromEntries(Outputs.map((o) => [o.OutputKey, o.OutputValue]));
}

function infra(execute) {
  const who = ask('sts', 'get-caller-identity');
  console.log(`Account ${who.Account}, signed in as ${who.Arn}`);
  if (who.Arn.endsWith(':root')) throw new Error('Signed in as root. Use an IAM Identity Center or IAM user profile instead.');
  const zone = flag('--zone');
  if (rest.includes('--zone') && !/^Z[A-Z0-9]+$/.test(zone || '')) throw new Error('--zone needs a hosted zone id, such as Z0123456789ABC');
  aws('cloudformation', 'deploy', '--stack-name', STACK, '--template-file', join(HERE, 'template.yaml'),
    ...(zone ? ['--parameter-overrides', `HostedZoneId=${zone}`] : []),
    ...(execute ? [] : ['--no-execute-changeset']),
    '--no-fail-on-empty-changeset', '--tags', 'project=mission-cockpit-site', ...REGION);
  if (execute) console.log(stack());
  else console.log('Nothing changed yet. The command above describes the change set. Run "apply" once it is approved.');
}

function publish() {
  if (!existsSync(join(PUBLIC, 'index.html'))) throw new Error(`No index.html in ${PUBLIC}`);
  const odd = files(PUBLIC).filter((f) => !KINDS[extname(f)]);
  if (odd.length) throw new Error(`No content type set for: ${odd.join(', ')}`);
  const dry = rest.includes('--dry-run') ? ['--dryrun'] : [];
  const { BucketName, DistributionId, PreviewUrl, SiteUrl } = stack();
  const to = `s3://${BucketName}/`;
  for (const [ext, [type, cache]] of Object.entries(KINDS)) {
    aws('s3', 'sync', PUBLIC, to, '--exclude', '*', '--include', `*${ext}`, '--content-type', type, '--cache-control', cache, ...dry, ...REGION);
  }
  aws('s3', 'sync', PUBLIC, to, '--delete', '--size-only', ...dry, ...REGION); // only removes: everything else is already up
  if (dry.length) return;
  const { Invalidation } = ask('cloudfront', 'create-invalidation', '--distribution-id', DistributionId, '--paths', '/*');
  aws('cloudfront', 'wait', 'invalidation-completed', '--distribution-id', DistributionId, '--id', Invalidation.Id);
  console.log(`Live at ${SiteUrl || PreviewUrl}`);
}

async function verify() {
  const outputs = flag('--url') ? {} : stack();
  const site = (flag('--url') || outputs.SiteUrl || outputs.PreviewUrl).replace(/\/$/, '');
  const get = (url) => fetch(url, { redirect: 'manual' });
  let bad = 0;
  const check = (name, ok, saw) => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `  (saw: ${saw})`}`); };

  const home = await get(`${site}/`);
  const html = await home.text();
  check('front page loads', home.status === 200, home.status);
  check('it is our page', html.includes('github.com/fbrinadze-gti/mission-cockpit'), html.slice(0, 80));
  const csp = home.headers.get('content-security-policy') || '';
  check("content policy blocks outside requests", csp.includes("default-src 'none'") && !csp.includes('unsafe'), csp);
  check('HSTS is on', !!home.headers.get('strict-transport-security'), 'no header');
  check('nosniff is on', home.headers.get('x-content-type-options') === 'nosniff', home.headers.get('x-content-type-options'));
  check('no cookies', !home.headers.get('set-cookie'), home.headers.get('set-cookie'));
  const outside = [...html.matchAll(/<(?:script|img|iframe|link(?=[^>]*rel="(?:stylesheet|preload|icon|apple-touch-icon)"))[^>]*(?:src|href)="(https?:)?\/\/[^"]+"/g)].map((m) => m[0]);
  check('page loads nothing from other sites', outside.length === 0, outside.join(' '));
  const privacy = await get(`${site}/privacy`);
  const words = await privacy.text();
  check('/privacy loads', privacy.status === 200, privacy.status);
  check('privacy page has no blanks left', privacy.status === 200 && !/\[[A-Z ]{4,}\]/.test(words), 'a [PLACEHOLDER]');
  check('missing page gives 404', (await get(`${site}/nope-${Date.now()}`)).status === 404, 'other');
  for (const path of new Set([...html.matchAll(/(?:src|href)="(\/[^"/#][^"#]*)"/g)].map((m) => m[1]))) {
    const r = await get(site + path);
    check(`${path} (${r.headers.get('content-type')})`, r.status === 200, r.status);
  }
  if (!/cloudfront\.net|localhost|127\.0\.0\.1/.test(site)) {
    const host = new URL(site).host;
    const plain = await get(`http://${host}/`);
    check('http goes to https', plain.status === 301 && (plain.headers.get('location') || '').startsWith('https://'), plain.status);
    const www = await get(`https://www.${host}/privacy`);
    check('www goes to the bare domain', www.status === 301 && www.headers.get('location') === `https://${host}/privacy`, `${www.status} ${www.headers.get('location')}`);
    const mail = await resolveMx(host).catch(() => []);
    check(`mail for @${host} has somewhere to go`, mail.length > 0, 'no MX record');
    check('search engines allowed', !home.headers.get('x-robots-tag'), home.headers.get('x-robots-tag'));
  }
  console.log(bad ? `${bad} failed` : 'All good');
  process.exitCode = bad ? 1 : 0;
}

const run = { plan: () => infra(false), apply: () => infra(true), publish, verify }[command];
if (!run) {
  console.error('Use: node deploy.mjs plan | apply | publish | verify');
  process.exit(2);
}
try {
  await run();
} catch (error) {
  console.error(error.code === 'ENOENT' && error.path === 'aws' ? 'The AWS CLI is not installed, or not on your PATH.' : error.message);
  process.exit(1);
}
