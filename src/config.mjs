// @ts-check
/** The configuration: defaults, validation with messages a person can act on, and templates. */

import fs from 'node:fs';

export const CONFIG_PATH = '.github/ticket-relay.json';

export const DEFAULTS = {
  jira: {
    readyLabel: 'ai-ready',
    readyStatuses: [],
    doneStatuses: [],
    repositoryField: '',
    accountField: 'Assignee',
    members: ['Watchers', 'Assignee'],
  },
  git: { branch: 'feature/{feature.key}-{feature.title}', base: '' },
  slack: {
    prefix: '@ai',
    private: true,
    commands: 'members',
    pollSeconds: 10,
    taskChannel: '{feature.key}-{task.key}-{task.title}',
    featureChannel: '{feature.key}-{feature.title}',
  },
  agent: {
    provider: 'claude',
    cloudTask: '',
    cloudPlugin: false,
    approvals: 'ask',
    taskCommand: 'Read the ticket below, look at the code, propose a short plan and wait for approval before you change anything.',
    featureCommand: 'Every ticket of the feature below is done. Check that the work fits together across its repositories, say what you found, then wait.',
    allow: [],
    args: { claude: [], codex: [] },
    env: [],
  },
  accounts: { mode: 'personal' },
  session: { maxHours: null, idleMinutes: null, waitHours: 0 },
  people: {},
  allowPublicRepository: false,
};

const FEATURE = ['feature.key', 'feature.title'];
const TASK = [...FEATURE, 'task.key', 'task.title', 'repository'];
export const PROVIDERS = ['claude', 'codex', 'claude-cloud', 'claude-app'];
/** These use the login of the machine's user: every person has their own user, and runners with a label of their own. */
export const OWN_LOGIN = ['claude-app'];
const CHOICES = {
  'slack.commands': ['members', 'owner'],
  'agent.provider': PROVIDERS,
  'agent.approvals': ['ask', 'never'],
  'accounts.mode': ['personal', 'shared', 'machine'],
};
const TEMPLATES = {
  'git.branch': FEATURE,
  'slack.featureChannel': FEATURE,
  'slack.taskChannel': TASK,
  'agent.taskCommand': [...TASK, 'skill'],
  'agent.featureCommand': [...FEATURE, 'skill'],
};
const MINIMUM = { 'slack.pollSeconds': 1, 'session.maxHours': 0.001, 'session.idleMinutes': 0.001, 'session.waitHours': 0 };
const REQUIRED = ['jira.readyLabel', 'jira.accountField', 'git.branch', 'slack.prefix', 'slack.taskChannel', 'slack.featureChannel', 'agent.taskCommand'];

const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const kind = (value) => (Array.isArray(value) ? 'a list' : value === null ? 'null' : isMap(value) ? 'an object' : 'a ' + typeof value);

/** @param {string} [file] A missing file means every default. */
export function loadConfig(file = CONFIG_PATH) {
  if (!fs.existsSync(file)) return parseConfig('{}', file);
  return parseConfig(fs.readFileSync(file, 'utf8'), file);
}

/** @param {string} text @param {string} [file] @returns {typeof DEFAULTS} */
export function parseConfig(text, file = CONFIG_PATH) {
  let own;
  try {
    own = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(file + ': not valid JSON (comments and trailing commas are not allowed). ' + /** @type {Error} */ (error).message);
  }
  const problems = [];
  if (!isMap(own)) problems.push('the file must hold one object, {...}');
  const { $schema, ...values } = isMap(own) ? own : {};
  const config = merge(DEFAULTS, values, '', problems);
  if (problems.length === 0) check(config, problems);
  if (problems.length > 0) throw new Error(problems.map((problem) => file + ': ' + problem).join('\n'));
  return config;
}

function merge(base, own, path, problems) {
  const merged = structuredClone(base);
  for (const [key, value] of Object.entries(own)) {
    const name = path + key;
    if (path === 'people.' || path.startsWith('people.')) {
      merged[key] = value;
    } else if (!Object.hasOwn(base, key)) {
      const near = nearest(key, Object.keys(base));
      problems.push('unknown key "' + name + '".' + (near ? ' Did you mean "' + path + near + '"?' : ' Known here: ' + Object.keys(base).join(', ') + '.'));
    } else if (isMap(base[key])) {
      if (isMap(value)) merged[key] = merge(base[key], value, name + '.', problems);
      else problems.push(name + ' must be an object, not ' + kind(value) + '.');
    } else if (base[key] === null) {
      if (value === null || typeof value === 'number') merged[key] = value;
      else problems.push(name + ' must be a number, or null for the default.');
    } else if (Array.isArray(base[key])) {
      if (Array.isArray(value) && value.every((item) => typeof item === 'string')) merged[key] = value;
      else problems.push(name + ' must be a list of texts.');
    } else if (typeof value !== typeof base[key]) {
      problems.push(name + ' must be a ' + typeof base[key] + ', not ' + kind(value) + '.');
    } else merged[key] = value;
  }
  return merged;
}

const at = (config, path) => path.split('.').reduce((value, key) => value[key], config);

function check(config, problems) {
  for (const [path, allowed] of Object.entries(CHOICES)) {
    if (!allowed.includes(at(config, path))) problems.push(path + ' is "' + at(config, path) + '". Use ' + allowed.map((x) => '"' + x + '"').join(' or ') + '.');
  }
  for (const [path, names] of Object.entries(TEMPLATES)) {
    for (const [, name] of at(config, path).matchAll(/\{([\w.]+)\}/g)) {
      if (!names.includes(name)) problems.push(path + ' uses {' + name + '}. Known names: ' + names.join(', ') + '.');
    }
  }
  for (const [path, least] of Object.entries(MINIMUM)) {
    const value = at(config, path);
    if (value !== null && value < least) problems.push(path + ' is ' + value + '. The smallest value is ' + least + '.');
  }
  for (const path of REQUIRED) if (!at(config, path).trim()) problems.push(path + ' must not be empty.');
  for (const [name, person] of Object.entries(config.people)) {
    if (!isMap(person)) problems.push('people."' + name + '" must be an object such as { "email": "…" }.');
    else {
      const extra = Object.keys(person).find((key) => !['email', 'provider', 'cloudTask'].includes(key));
      if (extra) problems.push('people."' + name + '" has an unknown key "' + extra + '". Known here: email, provider, cloudTask.');
      if (person.provider && !CHOICES['agent.provider'].includes(person.provider)) problems.push('people."' + name + '".provider must be ' + PROVIDERS.map((x) => '"' + x + '"').join(' or ') + '.');
    }
  }
}

/** The closest known key, when it is close enough to be a typing mistake. */
function nearest(word, known) {
  const distance = (a, b) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length];
  };
  const [best] = known.map((key) => [distance(word.toLowerCase(), key.toLowerCase()), key]).sort((a, b) => Number(a[0]) - Number(b[0]));
  return best && Number(best[0]) <= 3 ? best[1] : null;
}

/** Without accents. */
export const plain = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '');

/** "Pause a campaign!" is pause-a-campaign. */
export const slug = (text, limit = 40) =>
  plain(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, limit).replace(/^-|-$/g, '');

/** Fill {feature.key} and friends; the names were checked when the file was read. */
export function fill(template, { feature, task, repository, skill }) {
  const values = {
    'feature.key': feature?.key, 'feature.title': feature && slug(feature.summary),
    'task.key': task?.key, 'task.title': task && slug(task.summary), repository, skill,
  };
  return template.replace(/\{([\w.]+)\}/g, (_, name) => values[name] ?? '');
}
