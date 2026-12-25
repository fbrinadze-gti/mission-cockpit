/*
 * Mission Cockpit — what the page's demo adds to Core.demoScript (v1.13.0): one question the visitor can answer,
 * the plan that follows from the answer, sample changes, and three sample sessions for the list and the clock. Data only: no DOM, no requests, so it also plays
 * where there is no server (GitHub Pages) and Node tests can check it.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.CockpitDemo = factory(root.CockpitCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  var PLACES = [
    { subject: 'Add passkeys to the sign-in page', doing: 'Adding passkeys to the sign-in page',
      files: ['src/components/PasskeyButton.tsx', 'src/routes/login.tsx', 'src/styles/login.css'] },
    { subject: 'Add passkeys to account settings', doing: 'Adding passkeys to account settings',
      files: ['src/components/PasskeyList.tsx', 'src/routes/account/security.tsx', 'src/styles/account.css'] }
  ];
  var NAMES = ['On the sign-in page', 'In account settings', 'In both places'];

  function question(t) {
    return { id: 'demo-question', sid: 'demo', agent: null, tool: 'AskUserQuestion', t: t, questions: [{
      header: 'Passkeys', question: 'Where should people add a passkey?', multiSelect: false, options: [
        { label: NAMES[0], description: 'Everyone sees it, but it adds a step to signing in.' },
        { label: NAMES[1], description: 'Recommended. Matches how passwords are changed today.' },
        { label: NAMES[2], description: 'Reaches everyone. One more task.' }] }] };
  }
  // What the reply means for the rest of the demo. No reply: Claude goes with its own recommendation.
  function choice(reply) {
    var p = reply && reply.kind === 'answer' && reply.picks[0];
    if (p && p.text) return { place: 1, own: Core.trunc(p.text, 60), name: Core.trunc(p.text, 60) };
    var i = p && p.options.length ? p.options[0] : 1;
    return { place: i, own: null, name: NAMES[i] };
  }
  function uiSteps(c) {
    if (c.own) return ['Build the passkey screen: ' + c.own.replace(/[\\`*_\[\]<>|]/g, ' ')];
    return c.place === 2 ? [PLACES[0].subject, PLACES[1].subject] : [PLACES[c.place].subject];
  }
  function planText(ui, comments) {
    var steps = ['Design passkey data model', 'Build WebAuthn server endpoints'].concat(ui, 'Write integration tests', 'Security review', 'Update docs and changelog');
    return '# Passkey sign-in\n\nAdd passkeys next to the password login. Passwords keep working.\n\n## Steps\n\n' +
      steps.map(function (s, i) { return (i + 1) + '. ' + s; }).join('\n') +
      (comments.length ? '\n\n## From your review\n\n' + comments.map(function (x) { return '- ' + x; }).join('\n') : '') +
      '\n\n## Not in this change\n\n- Removing passwords\n';
  }
  // The plan to review: version 1 is from before the answer, version 2 has it worked in, later ones have the comments.
  function plan(c, comments, t) {
    var list = [planText(['Build passkey sign-in UI'], [])];
    for (var i = 0; i <= comments.length; i++) list.push(planText(uiSteps(c), comments.slice(0, i)));
    var versions = list.map(function (text, n) { return { version: n + 1, text: text }; });
    return { id: 'demo-plan-' + list.length, sid: 'demo', agent: null, tool: 'ExitPlanMode', t: t, plan: list[list.length - 1], version: list.length, versions: versions };
  }

  // The scripted demo stops for the question while Claude designs the data model.
  function cut(script) {
    for (var i = 0; i < script.length; i++) if (script[i][1].name === 'Bash') return i;
    return script.length;
  }
  function opening() {
    var script = Core.demoScript(), out = script.slice(0, cut(script));
    out.splice(2, 0, [900, { kind: 'plan', version: 1, decision: 'shown' }], [900, { kind: 'plan', version: 1, decision: 'approved' }]);
    return out;
  }
  // The rest of the script, with the screen built where the visitor chose.
  function rest(c) {
    var script = Core.demoScript(), out = [], first = PLACES[c.place === 2 ? 0 : c.place], n = 0;
    out.push([500, { kind: 'task_update', id: '4', subject: c.own ? 'Build the passkey screen: ' + c.own : first.subject, activeForm: c.own ? 'Building the passkey screen' : first.doing }]);
    if (c.place === 2) out.push([300, { kind: 'task_create', id: '8', subject: PLACES[1].subject, description: 'The same passkeys, managed from the security page', activeForm: PLACES[1].doing }],
      [200, { kind: 'task_update', id: '8', addBlockedBy: ['2'] }], [200, { kind: 'task_update', id: '5', addBlockedBy: ['8'] }]);
    script.slice(cut(script)).forEach(function (step) {
      var ev = step[1];
      if (ev.kind === 'agent_launch' && ev.type === 'frontend') ev.desc = 'Frontend: ' + (c.own ? 'passkey screen' : first.subject.replace(/^Add /, '')) + ' (task #4)';
      if (ev.agent === 'ag-fe' && ev.file) ev.summary = ev.file = first.files[n++ % first.files.length];
      // One agent, two tasks: the second starts when the first is done.
      if (c.place === 2 && ev.kind === 'agent_stop' && ev.agent_id === 'ag-fe') {
        out.push([200, { kind: 'task_update', id: '8', status: 'in_progress', agent: 'ag-fe' }]);
        PLACES[1].files.forEach(function (f) { out.push([900, { kind: 'tool', name: 'Write', summary: f, file: f, agent: 'ag-fe' }]); });
        out.push([700, { kind: 'task_update', id: '8', status: 'completed', agent: 'ag-fe' }]);
      }
      if (ev.kind === 'agent_stop' && ev.agent_id === 'ag-sec') out.push([100, { kind: 'findings', source: 'Security review', items: [
        { file: 'src/auth/challenge.ts', line: 4, severity: 'warning', text: 'Five minutes is long for a sign-in challenge. Two is common.' }] }]);
      out.push(step);
    });
    return out;
  }

  // Sample diffs. Only the files a task has edited so far show, so the view fills in as the demo plays.
  function diff(file, status, start, text) {
    var lines = text.split('\n'), count = function (skip) { return lines.filter(function (l) { return l.charAt(0) !== skip; }).length; };
    var from = status === 'added' ? 0 : start;
    return { file: file, status: status, hunks: [{ header: '@@ -' + from + ',' + count('+') + ' +' + start + ',' + count('-') + ' @@', oldStart: from, newStart: start, lines: lines }] };
  }
  var FILES = [
    diff('src/db/migrations/0042_passkeys.sql', 'added', 1, '+create table passkeys (\n+  id text primary key,\n+  user_id text not null references users(id),\n+  public_key blob not null,\n+  counter integer not null default 0\n+);'),
    diff('src/db/schema.ts', 'modified', 18, ' export const users = table(\'users\', {\n   id: text(\'id\').primaryKey(),\n-  email: text(\'email\')\n+  email: text(\'email\').notNull()\n });\n+\n+export const passkeys = table(\'passkeys\', {\n+  id: text(\'id\').primaryKey(),\n+  userId: text(\'user_id\').notNull(),\n+  counter: integer(\'counter\').notNull()\n+});'),
    diff('src/routes/webauthn/register.ts', 'added', 1, '+export async function register(req: Request) {\n+  const user = await requireUser(req);\n+  const challenge = await newChallenge(user.id);\n+  return json({ challenge, rp: { name: \'Acme\' } });\n+}'),
    diff('src/routes/webauthn/verify.ts', 'added', 1, '+export async function verify(req: Request) {\n+  const { id, response } = await req.json();\n+  const passkey = await findPasskey(id);\n+  if (!passkey) return json({ ok: false }, 401);\n+  return json({ ok: await checkSignature(passkey, response) });\n+}'),
    diff('src/auth/challenge.ts', 'added', 1, '+import { randomBytes } from \'node:crypto\';\n+\n+// A challenge works once, and not for long.\n+const LIFETIME_MS = 5 * 60_000;\n+\n+export function newChallenge(userId: string) {\n+  return store(userId, randomBytes(32), Date.now() + LIFETIME_MS);\n+}'),
    diff('src/components/PasskeyButton.tsx', 'added', 1, '+export function PasskeyButton() {\n+  return (\n+    <button onClick={signInWithPasskey}>\n+      Sign in with a passkey\n+    </button>\n+  );\n+}'),
    diff('src/routes/login.tsx', 'modified', 31, '       <PasswordField />\n       <button type="submit">Sign in</button>\n+      <PasskeyButton />\n     </form>'),
    diff('src/styles/login.css', 'modified', 12, ' .login button { width: 100%; }\n+.login button + button { margin-top: 12px; }'),
    diff('src/components/PasskeyList.tsx', 'added', 1, '+export function PasskeyList({ passkeys }: Props) {\n+  return (\n+    <ul>\n+      {passkeys.map(p => <li key={p.id}>{p.name}</li>)}\n+    </ul>\n+  );\n+}'),
    diff('src/routes/account/security.tsx', 'modified', 9, '     <h1>Security</h1>\n     <ChangePassword />\n+    <h2>Passkeys</h2>\n+    <PasskeyList passkeys={user.passkeys} />\n+    <button onClick={addPasskey}>Add a passkey</button>\n   </Page>'),
    diff('src/styles/account.css', 'modified', 4, ' .security h1 { margin: 0; }\n+.security ul { padding: 0; }'),
    diff('tests/passkey.e2e.ts', 'added', 1, '+test(\'signs in with a passkey\', async ({ page }) => {\n+  await addVirtualAuthenticator(page);\n+  await page.goto(\'/login\');\n+  await page.getByRole(\'button\', { name: /passkey/ }).click();\n+  await expect(page).toHaveURL(\'/home\');\n+});'),
    diff('README.md', 'modified', 22, ' ## Signing in\n \n-Sign in with your email and password.\n+Sign in with your email and password, or with a passkey.'),
    diff('CHANGELOG.md', 'modified', 3, ' ## Unreleased\n \n+- Passkey sign-in\n - Faster page loads')
  ];
  function changes(st) {
    var touched = {};
    st.order.forEach(function (k) { var f = st.tasks[k].touched || {}; Object.keys(f).forEach(function (p) { if (f[p].edits) touched[p] = 1; }); });
    var files = FILES.filter(function (f) { return touched[f.file]; });
    return { sid: 'demo', files: files, groups: Core.changesByTask(st, files) };
  }

  // Other sessions beside the one that plays. t: now; they keep their distance from it.
  function sessions(t) {
    function s(id, label, project, branch, last, state, line, start, finish) {
      return { id: id, label: label, project: project, branch: branch, last: t - last * 60e3,
        view: { state: state, line: line, since: t - last * 60e3, holds: 0, start: t - start * 60e3, finish: finish ? t + finish * 60e3 : null } };
    }
    return [s('sample-1', 'Speed up the product search', 'acme-shop', 'faster-search', 0, 'working', 'Add an index for product names', 135, 50),
      s('sample-2', 'Compare the March invoices with the ledger', 'acme-books', 'main', 24, 'turn', 'Your turn', 70),
      s('sample-3', 'Fix the time zone in the weekly report', 'acme-reports', 'report-times', 95, 'done', 'Mission finished', 200)];
  }

  return { sessions: sessions, question: question, choice: choice, plan: plan, opening: opening, rest: rest, changes: changes, FILES: FILES };
});
