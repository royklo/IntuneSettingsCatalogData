import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOURCES, emptyNames, splitReport, readSchema, serialize, updateNames, validateNames } from './names';

const id = (n: number) => `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`;
const rolesPage = (rows: [string, string][]) =>
  ['> | Role | Description | Template ID |', '> | --- | --- | --- |', ...rows.map(([i, n]) => `> | [${n}](#x) | Text<br/>[![Label.](./a.png)](b.md) | ${i} |`), '', '## Next'].join('\n');
const passkeyPage = (rows: [string, string][]) =>
  ['Description|AAGUID|Bio|USB|NFC|BLE', '---|---|---|---|---|---', ...rows.map(([i, n]) => `${n}|${i}|&#10060;|&#x2705;|&#10060;|&#10060;`), ''].join('\n');
const learnPage = (rows: [string, string][]) =>
  ['|Application Name|Application IDs|', '|--|--|', ...rows.map(([i, n]) => `|${n}|${i}|`), ''].join('\n');
const csv = (rows: [string, string][], source: string) =>
  ['"AppId","AppDisplayName","AppOwnerOrganizationId","Source"', ...rows.map(([i, n]) => `"${i}","${n.replaceAll('"', '""')}","","${source}"`)].join('\r\n');

const schema = (extra = '') => `<edmx:Edmx><Schema Namespace="microsoft.graph" Alias="graph">
<EnumType Name="controlKind"><Member Name="block" Value="0" /><Member Name="mfa" Value="1" /></EnumType>
<EntityType Name="entity" Abstract="true"><Property Name="id" Type="Edm.String" /></EntityType>
<EntityType Name="conditionalAccessPolicy" BaseType="graph.entity"><Property Name="conditions" Type="graph.conditionSet" /><Property Name="session" Type="graph.sessionControl" />${extra}</EntityType>
<EntityType Name="whatIfAnalysisResult" BaseType="graph.conditionalAccessPolicy"><Property Name="policyApplies" Type="Edm.Boolean" /></EntityType>
<ComplexType Name="conditionSet"><Property Name="kinds" Type="Collection(graph.controlKind)" /><Property Name="parent" Type="graph.conditionSet" /></ComplexType>
<ComplexType Name="baseControl"><Property Name="isEnabled" Type="Edm.Boolean" /></ComplexType>
<ComplexType Name="sessionControl" BaseType="graph.baseControl" />
<ComplexType Name="derivedControl" BaseType="graph.sessionControl"><Property Name="hours" Type="Edm.Int32" /></ComplexType>
<ComplexType Name="unrelated"><Property Name="nope" Type="Edm.String" /></ComplexType>
</Schema></edmx:Edmx>`;

const good = (): Record<string, string> => ({
  'roles-docs': rolesPage([3, 1, 2, 5, 4].map((n) => [id(n), `Role ${n}`])),
  'passkeys-docs': passkeyPage([[id(20), 'Key A'], [id(21), 'Key B']]),
  'apps-graph': csv([[id(30), 'App "A", Inc'], [id(31), 'App B'], [id(32), '']], 'Graph') + `\r\n"${id(39)}","Not an app","","EntraDocs"`,
  'apps-docs': learnPage([[id(31), 'Other name for B'], [id(33), 'App C']]),
  'apps-community': csv([[id(31), 'Third name for B'], [id(34), 'App D']], 'GitHub'),
  'conditional-access': schema(),
});
const run = (pages: Record<string, string | Error>, names: any = emptyNames(), state: any = {}) =>
  updateNames(names, state, async (source: { id: string }) => {
    const page = pages[source.id];
    if (page instanceof Error || page === undefined) throw page ?? new Error('missing page');
    return page;
  });

test('new IDs are added under their own kind', async () => {
  const { names, report } = await run(good());
  assert.equal(names.roles[id(1)], 'Role 1');
  assert.equal(names.passkeys[id(20)], 'Key A');
  assert.equal(names.apps[id(30)], 'App "A", Inc');
  assert.equal(names.apps[id(34)], 'App D');
  assert.deepEqual(report, []);
});

test('rows that are not apps, or have no name, are left out', async () => {
  const { names } = await run(good());
  assert.ok(names.apps[id(30)]);
  assert.equal(names.apps[id(39)], undefined);
  assert.equal(names.apps[id(32)], undefined);
});

test('the first source of a kind decides; a later one only fills gaps, without a report', async () => {
  const { names, report } = await run(good());
  assert.equal(names.apps[id(31)], 'App B');
  assert.deepEqual(report, []);
});

test('another name: the published one stays and it is reported once', async () => {
  const names = { ...emptyNames(), roles: { [id(1)]: 'Reviewed name' } };
  const first = await run(good(), names);
  assert.equal(first.names.roles[id(1)], 'Reviewed name');
  assert.equal(first.report.length, 1);
  assert.match(first.report[0], /Reviewed name.*Role 1/s);
  const second = await run(good(), first.names, first.state);
  assert.deepEqual(second.report, []);
  const changed = { ...good(), 'roles-docs': good()['roles-docs'].replace('[Role 1]', '[Role 1 renamed]') };
  assert.equal((await run(changed, second.names, second.state)).report.length, 1);
});

test('an ID that another kind already names is not added a second time', async () => {
  const { names } = await run(good(), { ...emptyNames(), guestUserTypes: { [id(1)]: 'Role 1' } });
  assert.equal(names.roles[id(1)], undefined);
  assert.equal(names.roles[id(2)], 'Role 2');
});

test('an ID that left the source stays', async () => {
  const first = await run(good());
  const less = { ...good(), 'roles-docs': rolesPage([1, 2, 3, 4].map((n) => [id(n), `Role ${n}`])) };
  const second = await run(less, first.names, first.state);
  assert.equal(second.names.roles[id(5)], 'Role 5');
  assert.deepEqual(second.report, []);
});

const refused: [string, string, string | Error][] = [
  ['failed download', 'roles-docs', new Error('HTTP 503')],
  ['empty page', 'roles-docs', ''],
  ['far fewer entries', 'roles-docs', rolesPage([[id(1), 'Role 1'], [id(9), 'New role']])],
  ['ID that is not a GUID', 'roles-docs', rolesPage([...[1, 2, 3, 4, 5].map((n): [string, string] => [id(n), `Role ${n}`]), ['not-a-guid', 'New role']])],
  ['empty name', 'roles-docs', rolesPage([...[1, 2, 3, 4, 5].map((n): [string, string] => [id(n), `Role ${n}`]), [id(9), '']])],
  ['two names for one ID', 'roles-docs', rolesPage([...[1, 2, 3, 4, 5, 9].map((n): [string, string] => [id(n), `Role ${n}`]), [id(9), 'New role']])],
];
for (const [what, source, page] of refused) {
  test(`refused as a whole, reported once: ${what}`, async () => {
    const first = await run(good());
    const second = await run({ ...good(), [source]: page }, first.names, first.state);
    assert.deepEqual(second.names, first.names);
    assert.equal(second.report.length, 1);
    const third = await run({ ...good(), [source]: page }, second.names, second.state);
    assert.deepEqual(third.report, []);
    const recovered = await run(good(), third.names, third.state);
    assert.deepEqual(recovered.state, first.state);
  });
}

test('a refused app source also holds back the lower ones, the other kinds go on', async () => {
  const { names } = await run({ ...good(), 'apps-graph': new Error('HTTP 503') });
  assert.deepEqual(names.apps, {});
  assert.equal(names.roles[id(1)], 'Role 1');
});

test('the same input gives an identical file, in sorted order', async () => {
  const first = await run(good());
  const second = await run(good(), JSON.parse(serialize(first.names)), first.state);
  assert.equal(serialize(second.names), serialize(first.names));
  const ids = Object.keys(JSON.parse(serialize(first.names)).roles);
  assert.deepEqual(ids, [...ids].sort());
  assert.equal(ids.length, 5);
});

test('a names file with a mistake in it is not accepted', () => {
  validateNames(emptyNames());
  assert.throws(() => validateNames({ ...emptyNames(), roles: { 'NOT-A-GUID': 'x' } }));
  assert.throws(() => validateNames({ ...emptyNames(), roles: { [id(1)]: ' ' } }));
  assert.throws(() => validateNames({ ...emptyNames(), roles: undefined } as never));
  assert.throws(() => validateNames({ ...emptyNames(), schemaVersion: 2 } as never));
  for (const roles of [[], 'text', 5]) assert.throws(() => validateNames({ ...emptyNames(), roles } as never));
  assert.throws(() => validateNames(null as never));
  assert.throws(() => validateNames({ ...emptyNames(), schemaVersion: undefined } as never));
});

test('the Conditional Access schema is read with nested, base and derived types and enum values', () => {
  assert.deepEqual(readSchema(schema()), [
    'conditions.kinds', 'conditions.parent', 'controlKind = block', 'controlKind = mfa', 'id', 'session is a derivedControl', 'session.hours', 'session.isEnabled',
  ]);
});

test('a Conditional Access change is reported once, the first run is silent', async () => {
  const first = await run(good());
  assert.deepEqual(first.report, []);
  assert.ok(first.state.conditionalAccess.length > 0);
  const changed = { ...good(), 'conditional-access': schema('<Property Name="madeUp" Type="Edm.String" />').replace('<Member Name="mfa" Value="1" />', '') };
  const second = await run(changed, first.names, first.state);
  assert.equal(second.report.length, 1);
  assert.match(second.report[0], /New:\n- `madeUp`/);
  assert.match(second.report[0], /controlKind = mfa/);
  assert.deepEqual((await run(changed, second.names, second.state)).report, []);
});

test('a broken schema is refused and never reported as removals', async () => {
  const first = await run(good());
  const second = await run({ ...good(), 'conditional-access': '<html>error</html>' }, first.names, first.state);
  assert.deepEqual(second.state.conditionalAccess, first.state.conditionalAccess);
  assert.equal(second.report.length, 1);
  assert.doesNotMatch(second.report[0], /Removed/);
});

test('text from a source cannot mention people or break the layout of a report', async () => {
  const reviewed = { ...emptyNames(), roles: { [id(1)]: 'Role 1' } };
  const name = await run({ ...good(), 'roles-docs': good()['roles-docs'].replace('[Role 1]', '[Role @someone]') }, reviewed);
  assert.match(name.report[0], /says `Role @someone`/);
  const badId = await run({ ...good(), 'apps-community': csv([['x` @someone', 'App D']], 'GitHub') });
  assert.match(badId.report[0], /`x' @someone`/);
});

test('one entry less in a small source is normal', async () => {
  const pages = { ...good(), 'apps-docs': learnPage([31, 33, 35, 36].map((n) => [id(n), `Docs app ${n}`])) };
  const first = await run(pages);
  const second = await run({ ...pages, 'apps-docs': learnPage([31, 33, 35].map((n) => [id(n), `Docs app ${n}`])) }, first.names, first.state);
  assert.deepEqual(second.report, []);
  assert.deepEqual(second.state.failing, []);
});

test('a table without rows is refused, also the first time', async () => {
  const { report, state } = await run({ ...good(), 'roles-docs': rolesPage([]) });
  assert.equal(report.length, 1);
  assert.deepEqual(state.failing, ['roles-docs']);
});

for (const bad of ['a\tb', 'Microsoft\u202eTeams', '<b>x</b>', '=HYPERLINK("x")', '-1+cmd()', 'A &copy; B', 'x'.repeat(201)]) {
  test(`a name that is not plain text is refused: ${JSON.stringify(bad.slice(0, 20))}`, async () => {
    const { names, report } = await run({ ...good(), 'apps-community': csv([[id(34), bad]], 'GitHub') });
    assert.equal(names.apps[id(34)], undefined);
    assert.equal(report.length, 1);
    assert.throws(() => validateNames({ ...emptyNames(), apps: { [id(1)]: bad } }));
  });
}

test('page code in a Microsoft docs name is turned into text', async () => {
  const { names } = await run({ ...good(), 'passkeys-docs': passkeyPage([[id(20), 'A &amp; B\\_C \\| D']]) });
  assert.equal(names.passkeys[id(20)], 'A & B_C | D');
});

test('a community name that another ID already has is left out', async () => {
  const { names, report } = await run({ ...good(), 'apps-community': csv([[id(35), 'app b'], [id(34), 'App D']], 'GitHub') });
  assert.equal(names.apps[id(35)], undefined);
  assert.equal(names.apps[id(34)], 'App D');
  assert.deepEqual(report, []);
});

test('IDs are published in lowercase, a byte order mark is ignored and the input is not changed', async () => {
  const before = emptyNames();
  const { names } = await run({ ...good(), 'apps-community': '\uFEFF' + csv([[id(34).toUpperCase(), 'App D']], 'GitHub') }, before);
  assert.equal(names.apps[id(34)], 'App D');
  assert.deepEqual(before, emptyNames());
});

test('a difference that is solved is forgotten, and reported again if it comes back', async () => {
  const other = { ...good(), 'roles-docs': good()['roles-docs'].replace('[Role 1]', '[Role one]') };
  const first = await run(good());
  const second = await run(other, first.names, first.state);
  const third = await run(good(), second.names, second.state);
  assert.deepEqual(third.state.differences, {});
  assert.equal((await run(other, third.names, third.state)).report.length, 1);
});

test('a new derived type, an empty type and a link to a large type are all seen, and the link is not followed', () => {
  const xml = schema('<Property Name="empty" Type="graph.emptyType" /><NavigationProperty Name="owner" Type="graph.user" /><NavigationProperty Name="authenticationStrength" Type="graph.strength" />').replace(
    '</Schema>',
    '<ComplexType Name="emptyType" /><EntityType Name="user"><Property Name="mail" Type="Edm.String" /></EntityType><EntityType Name="strength"><Property Name="combos" Type="Edm.String" /></EntityType></Schema>',
  );
  const added = readSchema(xml).filter((item) => !readSchema(schema()).includes(item));
  assert.deepEqual(added, ['authenticationStrength.combos', 'empty', 'owner']);
  assert.ok(readSchema(schema()).includes('session is a derivedControl'));
});

test('half a schema is refused', async () => {
  const members = Array.from({ length: 20 }, (_, i) => `<Member Name="m${i}" />`).join('');
  const large = schema().replace('<Member Name="block" Value="0" />', members);
  const first = await run({ ...good(), 'conditional-access': large });
  const second = await run(good(), first.names, first.state);
  assert.deepEqual(second.state.conditionalAccess, first.state.conditionalAccess);
  assert.match(second.report[0], /could not be used/);
  assert.match(second.report[0], /make `conditionalAccess` an empty list/);
  const reset = await run(good(), second.names, { ...second.state, conditionalAccess: [] });
  assert.deepEqual(reset.report, []);
  assert.deepEqual(reset.state.conditionalAccess, readSchema(schema()));
  const fewer = await run({ ...good(), 'roles-docs': rolesPage([[id(1), 'Role 1']]) }, first.names, first.state);
  assert.match(fewer.report[0], /lower `roles-docs` under `counts`/);
});

test('a long report is split into parts that GitHub accepts, and nothing is lost', () => {
  const messages = [...Array.from({ length: 700 }, (_, i) => `message ${i} ${'x'.repeat(300)}`), 'y'.repeat(150_000), 'last'];
  const parts = splitReport(messages);
  assert.ok(parts.every((part) => part.length < 65_536));
  assert.equal(parts.join('').replace(/\s/g, ''), messages.join('').replace(/\s/g, ''));
  assert.deepEqual(splitReport(['a', 'b']), ['a\n\nb']);
  assert.deepEqual(splitReport([]), []);
});

for (const [what, row] of [
  ['a quote that is not closed', `"${id(34)}","App D,"","GitHub"`],
  ['text after a closing quote', `"${id(34)}","App" D,"","GitHub"`],
  ['a cell too few', `"${id(34)}","App D"`],
]) {
  test(`a CSV with a damaged row is refused: ${what}`, async () => {
    const { names, state } = await run({ ...good(), 'apps-community': `${csv([[id(35), 'App E']], 'GitHub')}\r\n${row}` });
    assert.equal(names.apps[id(34)], undefined);
    assert.equal(names.apps[id(35)], undefined);
    assert.deepEqual(state.failing, ['apps-community']);
  });
}

test('every source has an https address', () => {
  assert.equal(SOURCES.length, 5);
  for (const s of SOURCES) assert.match(s.url, /^https:\/\//);
});
