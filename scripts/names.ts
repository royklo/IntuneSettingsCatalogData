/** The rules behind data/names.json: a source may only add a name, never change or remove one. */

const KINDS = ['roles', 'apps', 'passkeys', 'guestUserTypes', 'deviceClasses'] as const;
type Kind = (typeof KINDS)[number];
type NameMap = Record<string, string>;
export type Names = { schemaVersion: 1 } & Record<Kind, NameMap>;

/** What was seen and reported before, so nothing is reported twice. */
export interface State {
  /** Entries per source at the last good run. */
  counts: Record<string, number>;
  /** Sources that are refused now, and were reported. */
  failing: string[];
  /** Per ID the other name that was reported. */
  differences: NameMap;
  conditionalAccess: string[];
}

type Entry = [id: string, name: string];
export interface Source {
  id: string;
  title: string;
  url: string;
}
interface NameSource extends Source {
  kind: Kind;
  /** Leave out a name that another ID already has. */
  uniqueNames?: boolean;
  parse: (text: string) => Entry[];
}

const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Below this share of the last good run a source counts as broken. */
const MIN_SHARE = 0.8;
/** So many fewer is always normal: one row less in a list of four is not a broken source. */
const MIN_LOSS = 2;
/** Control and invisible characters, HTML, Markdown links and spreadsheet formulas. */
const NOT_PLAIN = /[\p{Cc}\p{Cf}<>`\\]|&#?\w+;|\]\(|^[=+@-]/u;
const isPlain = (name: string) => name.length <= 200 && !NOT_PLAIN.test(name);

export const emptyNames = (): Names => ({ schemaVersion: 1, roles: {}, apps: {}, passkeys: {}, guestUserTypes: {}, deviceClasses: {} });

// ─── Reading the sources ───

const ENTITIES: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const plainCell = (cell: string) => cell.replace(/&(?:amp|quot|#39|nbsp);/g, (code) => ENTITIES[code]).replace(/\\([!-/:-@[-`{-~])/g, '$1').trim();

/** The rows below a Markdown table header, as cells. */
function tableRows(text: string, header: RegExp): string[][] {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/^>\s?/, '').trim());
  const start = lines.findIndex((line) => header.test(line));
  if (start < 0) throw new Error('the table was not found');
  const rows: string[][] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.includes('|')) break;
    rows.push(line.replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(plainCell));
  }
  return rows;
}

function csvRows(text: string): Record<string, string>[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  // ponytail: no line breaks inside a cell; none of the sources has them, and a cut row is refused.
  const valid = /^(?:"(?:[^"]|"")*"|[^",]*)(?:,(?:"(?:[^"]|"")*"|[^",]*))*$/;
  const cells = (line: string) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1] ?? m[2]).replaceAll('""', '"'));
  const header = cells(lines[0] ?? '');
  return lines.slice(1).map((line) => {
    const row = cells(line);
    if (!valid.test(line) || row.length !== header.length) throw new Error('it has a damaged row');
    return Object.fromEntries(header.map((column, i) => [column, row[i] ?? '']));
  });
}

const COMMUNITY = 'https://raw.githubusercontent.com/merill/microsoft-info/main';
const DOCS = 'https://raw.githubusercontent.com/MicrosoftDocs';

/** Within a kind the first source that has an ID decides; the later ones only fill gaps. */
export const SOURCES: NameSource[] = [
  {
    id: 'roles-docs',
    title: 'Entra roles (Microsoft docs)',
    kind: 'roles',
    url: `${DOCS}/entra-docs/main/docs/identity/role-based-access-control/permissions-reference.md`,
    parse: (text) => tableRows(text, /^\|\s*Role\s*\|\s*Description\s*\|\s*Template ID\s*\|$/).map((row) => [row[row.length - 1], row[0].replace(/^\[(.*)\]\(.*\)$/, '$1')]),
  },
  {
    id: 'passkeys-docs',
    title: 'Passkey models (Microsoft docs)',
    kind: 'passkeys',
    url: `${DOCS}/entra-docs/main/docs/identity/authentication/concept-fido2-hardware-vendor.md`,
    parse: (text) => tableRows(text, /^\|?\s*Description\s*\|\s*AAGUID\s*\|/).map((row) => [row[1], row[0]]),
  },
  {
    id: 'apps-graph',
    title: 'Microsoft apps in Microsoft Graph (merill/microsoft-info)',
    kind: 'apps',
    url: `${COMMUNITY}/_info/MicrosoftApps.csv`,
    // The rows marked EntraDocs are a Microsoft list of harmless GUIDs: licences, permissions and samples, mostly not apps.
    // Microsoft has a few apps without a name; those stay an ID.
    parse: (text) => csvRows(text).filter((row) => row.Source === 'Graph' && row.AppDisplayName.trim()).map((row) => [row.AppId, row.AppDisplayName]),
  },
  {
    id: 'apps-docs',
    title: 'First-party apps (Microsoft docs)',
    kind: 'apps',
    url: `${DOCS}/SupportArticles-docs/main/support/entra/entra-id/governance/verify-first-party-apps-sign-in.md`,
    parse: (text) => tableRows(text, /^\|\s*Application Name\s*\|\s*Application IDs\s*\|$/).map((row) => [row[1], row[0]]),
  },
  {
    id: 'apps-community',
    title: 'Microsoft apps added by the community (merill/microsoft-info)',
    kind: 'apps',
    // It has "Exchange Online" for six other apps. Two apps with the same name would look equal in a comparison.
    uniqueNames: true,
    url: `${COMMUNITY}/customdata/OtherMicrosoftApps.csv`,
    parse: (text) => csvRows(text).map((row) => [row.AppId, row.AppDisplayName]),
  },
];

export const SCHEMA_SOURCE: Source = {
  id: 'conditional-access',
  title: 'Conditional Access in the Microsoft Graph schema',
  url: 'https://graph.microsoft.com/beta/$metadata',
};

// ─── Checks ───

function checkCount(found: number, last: number | undefined): void {
  if (found === 0) throw new Error('nothing was found in it');
  if (last !== undefined && found < last * MIN_SHARE && last - found > MIN_LOSS) throw new Error(`it has ${found} entries, last time ${last}`);
}

/** The entries of a source by ID. One bad entry means the source has changed, so none of it is trusted. */
function checkEntries(entries: Entry[], last: number | undefined): Map<string, string> {
  const result = new Map<string, string>();
  for (const [rawId, rawName] of entries) {
    const id = (rawId ?? '').trim().toLowerCase();
    const name = (rawName ?? '').trim();
    if (!GUID.test(id)) throw new Error(`${quote(id)} is not a valid ID`);
    if (!name) throw new Error(`${id} has no name`);
    if (!isPlain(name)) throw new Error(`the name of ${id} is not plain text`);
    if ((result.get(id) ?? name) !== name) throw new Error(`${id} has two names: ${quote(result.get(id)!)} and ${quote(name)}`);
    result.set(id, name);
  }
  checkCount(result.size, last);
  return result;
}

/** Guards the published file against a typing mistake in a manual change. */
export function validateNames(names: Names): void {
  if (names?.schemaVersion !== 1) throw new Error('names.json does not have schemaVersion 1');
  for (const kind of KINDS) {
    if (Object.prototype.toString.call(names[kind]) !== '[object Object]') throw new Error(`names.json has no usable "${kind}"`);
    for (const [id, name] of Object.entries(names[kind])) {
      if (!GUID.test(id) || typeof name !== 'string' || !name.trim() || !isPlain(name)) throw new Error(`names.json has a wrong entry in "${kind}": ${id}`);
    }
  }
}

// ─── Conditional Access schema ───

/** Links to other objects that are part of the policy. Another link, to a user for example, would lead through all of Graph. */
const FOLLOWED_LINKS = ['authenticationStrength', 'combinationConfigurations'];

/** All that a Conditional Access policy can have: the path of every property, 'path is a type' for each variant and 'enum = value'. */
export function readSchema(xml: string): string[] {
  // ponytail: regex instead of an XML parser. The file is generated and flat; a new layout finds nothing and is refused.
  const types = new Map<string, { base?: string; body: string }>();
  const enums = new Map<string, string[]>();
  const attribute = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
  const local = (type: string) => type.replace(/^Collection\((.*)\)$/, '$1').replace(/^microsoft\.graph\./, '').replace(/^graph\./, '');

  const main = xml.match(/<Schema Namespace="microsoft\.graph"[\s\S]*?<\/Schema>/)?.[0] ?? '';
  for (const [, , tag, body = ''] of main.matchAll(/<(EntityType|ComplexType)((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/\1>)/g)) {
    const base = attribute(tag, 'BaseType');
    types.set(attribute(tag, 'Name')!, { base: base && local(base), body });
  }
  for (const [, tag, body] of main.matchAll(/<EnumType(\s[^>]*)>([\s\S]*?)<\/EnumType>/g)) {
    enums.set(attribute(tag, 'Name')!, [...body.matchAll(/<Member(\s[^>]*)>/g)].map((m) => attribute(m[1], 'Name')!));
  }

  const root = 'conditionalAccessPolicy';
  if (!types.has(root)) throw new Error(`${root} was not found`);
  const found = new Set<string>();
  const bases = (name: string): string[] => (types.has(name) ? [name, ...bases(types.get(name)!.base ?? '')] : []);
  const withDerived = (name: string): string[] => [name, ...[...types].filter(([, { base }]) => base === name).flatMap(([other]) => withDerived(other))];
  const visit = (family: string[], path: string, parents: string[]) => {
    for (const variant of family.slice(1)) found.add(`${path} is a ${variant}`);
    const properties = [...new Set(family.flatMap(bases))].flatMap((name) => [...types.get(name)!.body.matchAll(/<(Navigation)?Property(\s[^>]*)>/g)]);
    // A type without properties of its own is still something new to know about.
    if (!properties.length) found.add(path);
    for (const [, link, tag] of properties) {
      const name = attribute(tag, 'Name')!;
      const type = local(attribute(tag, 'Type')!);
      const next = path ? `${path}.${name}` : name;
      for (const value of enums.get(type) ?? []) found.add(`${type} = ${value}`);
      if (types.has(type) && !parents.includes(type) && (!link || FOLLOWED_LINKS.includes(name))) visit(withDerived(type), next, [...parents, type]);
      else found.add(next);
    }
  };
  // The types derived from the policy itself are results of the What If tool, not policies.
  visit([root], '', [root]);
  return [...found].sort();
}

// ─── The update ───

/** Text from outside, safe to show in a GitHub issue: no mentions, links or layout. */
const quote = (text: string) => `\`${text.replace(/[\r\n]+/g, ' ').replaceAll('`', "'").slice(0, 200)}\``;
const sorted = (map: NameMap): NameMap => Object.fromEntries(Object.entries(map).sort(([a], [b]) => (a < b ? -1 : 1)));

/** `load` returns the text of a source, or throws. Nothing passed in is changed. */
export async function updateNames(currentNames: Names, currentState: Partial<State>, load: (source: Source) => Promise<string>) {
  const names = structuredClone(currentNames);
  const state: State = { counts: {}, failing: [], differences: {}, conditionalAccess: [], ...structuredClone(currentState) };
  const report: string[] = [];
  const added: string[] = [];

  const attempt = async <T>(source: Source, read: (text: string) => T): Promise<T | undefined> => {
    try {
      const result = read(await load(source));
      state.failing = state.failing.filter((id) => id !== source.id);
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`${source.title}: not used, ${reason}`);
      if (!state.failing.includes(source.id)) {
        state.failing = [...state.failing, source.id].sort();
        const reset = source === SCHEMA_SOURCE ? 'make `conditionalAccess` an empty list' : `lower \`${source.id}\` under \`counts\``;
        report.push(
          `**${source.title} could not be used:** ${reason}.\nThe last good data stays in place. It is tried again every day, and you do not get this message again for the same problem. If it does not go away, check [the source](${source.url}). If the source really became smaller, ${reset} in \`scripts/names-state.json\`.`,
        );
      }
      return undefined;
    }
  };

  const blocked = new Set<Kind>();
  const decided = new Set<string>();
  for (const source of SOURCES) {
    // Without the better source, a lower one could publish a lesser name that then stays.
    if (blocked.has(source.kind)) continue;
    const entries = await attempt(source, (text) => checkEntries(source.parse(text), state.counts[source.id]));
    if (!entries) {
      blocked.add(source.kind);
      continue;
    }
    state.counts[source.id] = entries.size;
    const usedNames = () => new Set(Object.values(names[source.kind]).map((name) => name.toLowerCase()));
    for (const [id, name] of entries) {
      if (decided.has(id)) continue;
      decided.add(id);
      const published = KINDS.map((kind) => names[kind][id]).find(Boolean);
      if (!published && source.uniqueNames && usedNames().has(name.toLowerCase())) {
        console.log(`Left out ${name} (${id}): another ID has this name`);
      } else if (!published) {
        names[source.kind][id] = name;
        added.push(`${source.kind}: ${name} (${id})`);
      } else if (published === name) {
        delete state.differences[id];
      } else if (state.differences[id] !== name) {
        state.differences[id] = name;
        report.push(
          `**Another name for \`${id}\`:** published is ${quote(published)}, ${source.title} says ${quote(name)}.\nThe published name stays. To take the new one, change it in \`data/names.json\`; otherwise you do not have to do anything.`,
        );
      }
    }
  }

  const schema = await attempt(SCHEMA_SOURCE, (text) => {
    const found = readSchema(text);
    checkCount(found.length, state.conditionalAccess.length || undefined);
    return found;
  });
  if (schema) {
    const before = new Set(state.conditionalAccess);
    const now = new Set(schema);
    const list = (title: string, items: string[]) => (items.length ? `\n${title}:\n${items.map((item) => `- \`${item}\``).join('\n')}` : '');
    const changes = list('New', schema.filter((item) => !before.has(item))) + list('Removed', state.conditionalAccess.filter((item) => !now.has(item)));
    if (before.size && changes) {
      report.push(`**Microsoft changed what a Conditional Access policy can contain.**${changes}\nThese are technical names. Check whether InforcerCommunity needs a readable name for them.`);
    }
    state.conditionalAccess = schema;
  }

  for (const kind of KINDS) names[kind] = sorted(names[kind]);
  state.counts = sorted(state.counts as never) as never;
  state.differences = sorted(state.differences);
  return { names, state, report, added };
}

/** The report in parts that fit in a GitHub issue or comment, which holds at most 65536 characters. */
export function splitReport(report: string[]): string[] {
  const parts: string[] = [];
  for (const message of report.flatMap((text) => text.match(/[\s\S]{1,60000}/g) ?? [])) {
    const last = parts.length - 1;
    if (last >= 0 && parts[last].length + message.length <= 60_000) parts[last] += `\n\n${message}`;
    else parts.push(message);
  }
  return parts;
}

export const serialize = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
